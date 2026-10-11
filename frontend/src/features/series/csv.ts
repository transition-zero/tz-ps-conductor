import Papa from "papaparse";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";

export interface CsvRow {
	/** The row's 1-based number in the file, blank rows counted. */
	row: number;
	cells: string[];
}

export type CsvRead =
	| { rows: CsvRow[]; delimiter: string }
	| { problem: string };

export type LabelsRead =
	| { labels: string[]; header: string | undefined }
	| { problem: string };

const DATE_LIKE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?/;

const TIMESTEP_HEADER = /^timesteps?$/i;

export function isDateLike(value: string): boolean {
	return DATE_LIKE.test(value.trim());
}

function isBlank(cells: readonly string[]): boolean {
	return cells.every((cell) => cell.trim() === "");
}

/**
 * Detects `,`, `;`, tab or `|` from the rows that are not blank, since blank rows
 * defeat papaparse's guess. Blank rows at the end are dropped; blank rows between
 * others are kept, so a caller can refuse them by number.
 */
export function parseCsv(text: string): CsvRead {
	const { delimiter } = Papa.parse<string[]>(text, {
		skipEmptyLines: "greedy",
		preview: 20,
	}).meta;
	const parsed = Papa.parse<string[]>(text, {
		delimiter,
		skipEmptyLines: false,
	});
	const broken = parsed.errors.find((error) => error.type !== "Delimiter");
	if (broken !== undefined) {
		return { problem: `Row ${(broken.row ?? 0) + 1}: ${broken.message}.` };
	}
	const rows = parsed.data.map((cells, index) => ({ row: index + 1, cells }));
	while (rows.length > 0 && isBlank(rows[rows.length - 1]?.cells ?? [])) {
		rows.pop();
	}
	return { rows, delimiter };
}

function isLabelsHeader(first: string, second: string | undefined): boolean {
	return (
		TIMESTEP_HEADER.test(first) ||
		(second !== undefined && !isDateLike(first) && isDateLike(second))
	);
}

export function readLabels(text: string): LabelsRead {
	const read = parseCsv(text);
	if ("problem" in read) {
		return read;
	}
	const wide = read.rows.find(
		({ cells }) => cells.filter((cell) => cell.trim() !== "").length > 1,
	);
	if (wide !== undefined) {
		return {
			problem: `Row ${wide.row} has ${wide.cells.length} columns; the file must have one.`,
		};
	}
	const cells = read.rows.map(({ row, cells }) => ({
		row,
		label: (cells[0] ?? "").trim(),
	}));
	const first = cells[0]?.label;
	const header =
		first !== undefined && isLabelsHeader(first, cells[1]?.label)
			? first
			: undefined;
	const body = header === undefined ? cells : cells.slice(1);
	if (body.length === 0) {
		return { problem: "The file holds no labels." };
	}
	const seen = new Map<string, number>();
	for (const { row, label } of body) {
		if (label === "") {
			return { problem: `Row ${row} has no label.` };
		}
		const earlier = seen.get(label);
		if (earlier !== undefined) {
			return { problem: `Row ${row} repeats ${label} from row ${earlier}.` };
		}
		seen.set(label, row);
	}
	return { labels: body.map(({ label }) => label), header };
}

export interface SeriesHeaderRead {
	text: string;
	name: string;
	unit: string | undefined;
}

export interface ValueColumn {
	values: ExtendedFloat[];
	/** The file row of each value, for pointing at it in a message. */
	rows: number[];
	header: SeriesHeaderRead | undefined;
}

export type ValueColumnRead = ValueColumn | { problem: string };

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

const DECIMAL_COMMA = /^[+-]?(\d+,?\d*|,\d+)(e[+-]?\d+)?$/i;

const INFINITY = /^\+?inf(inity)?$/i;

const NEGATIVE_INFINITY = /^-inf(inity)?$/i;

const UNIT_SUFFIX = /^(.*?)\s*\[([^\]]*)\]$/;

const NAMED = 5;

// NaN and the infinities in any case, `inf` as pandas writes it; a number past a
// double's range is refused rather than sent as an infinity nobody wrote. A decimal
// comma is read only from a file delimited by `;`, where it cannot split a cell.
export function readValue(
	cell: string,
	delimiter = ",",
): ExtendedFloat | undefined {
	const text = cell.trim();
	const number = NUMBER.test(text)
		? text
		: delimiter === ";" && DECIMAL_COMMA.test(text)
			? text.replace(",", ".")
			: undefined;
	if (number !== undefined) {
		const value = Number(number);
		return Number.isFinite(value) ? value : undefined;
	}
	if (/^nan$/i.test(text)) {
		return "NaN";
	}
	if (INFINITY.test(text)) {
		return "Infinity";
	}
	return NEGATIVE_INFINITY.test(text) ? "-Infinity" : undefined;
}

export function readSeriesHeader(cell: string): SeriesHeaderRead {
	const text = cell.trim();
	const [, name, unit] = UNIT_SUFFIX.exec(text) ?? [];
	return name === undefined || unit === undefined
		? { text, name: text, unit: undefined }
		: { text, name, unit: unit.trim() };
}

function rowsWord(rows: readonly number[]): string {
	const named = rows.slice(0, NAMED);
	const more = rows.length - named.length;
	if (rows.length === 1) {
		return `Row ${rows[0]} holds no number.`;
	}
	const list = `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
	return more > 0
		? `Rows ${list} hold no number, and ${more} more.`
		: `Rows ${list} hold no number.`;
}

/** A first row whose cell is not a value is the column's header. */
export function readValueColumn(
	rows: readonly CsvRow[],
	column: number,
	delimiter: string,
): ValueColumnRead {
	const first = rows[0]?.cells[column] ?? "";
	const header =
		first.trim() !== "" && readValue(first, delimiter) === undefined
			? readSeriesHeader(first)
			: undefined;
	const body = header === undefined ? rows : rows.slice(1);
	if (body.length === 0) {
		return { problem: "The file holds no values." };
	}
	const values: ExtendedFloat[] = [];
	const refused: number[] = [];
	for (const { row, cells } of body) {
		const value = readValue(cells[column] ?? "", delimiter);
		if (value === undefined) {
			refused.push(row);
		} else {
			values.push(value);
		}
	}
	if (refused.length > 0) {
		return { problem: rowsWord(refused) };
	}
	return { values, rows: body.map(({ row }) => row), header };
}

function width(cells: readonly string[]): number {
	let filled = cells.length;
	while (filled > 0 && (cells[filled - 1] ?? "").trim() === "") {
		filled -= 1;
	}
	return filled;
}

export function readOneColumn(text: string): ValueColumnRead {
	const read = parseCsv(text);
	if ("problem" in read) {
		return read;
	}
	const wide = read.rows.find(({ cells }) => width(cells) > 1);
	if (wide !== undefined) {
		return {
			problem: `Row ${wide.row} has ${width(wide.cells)} columns. Upload one column of values; uploads of a timestep and a value column come next.`,
		};
	}
	return readValueColumn(read.rows, 0, read.delimiter);
}

export function seriesHeader(attribute: string, unit: string | null): string {
	return unit === null ? attribute : `${attribute} [${unit}]`;
}

// Without `values` it is the template: every label, each value left empty.
export function writeSeriesCsv(
	header: string,
	labels: readonly string[],
	values?: readonly ExtendedFloat[],
): string {
	return Papa.unparse({
		fields: ["timestep", header],
		data: labels.map((label, index) => [
			label,
			values === undefined ? "" : String(values[index] ?? ""),
		]),
	});
}
