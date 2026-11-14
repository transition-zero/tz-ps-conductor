import type { ExtendedFloat } from "@tz-ps-composer/sdk/generated/model/extendedFloat";
import Papa from "papaparse";
import { guardFormula, unguardFormula } from "#/lib/formula-guard";

export interface CsvRow {
	/** The row's 1-based number in the file, blank rows counted. */
	row: number;
	cells: string[];
}

export interface CsvTable {
	rows: CsvRow[];
	delimiter: string;
	/** The widest row's count, blank cells at its end not counted. */
	columns: number;
}

export type CsvRead = CsvTable | { problem: string };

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

function holdsValue(rows: readonly string[][], delimiter: string): boolean {
	return rows.some((cells) =>
		cells.some((cell) => readValue(cell, delimiter) !== undefined),
	);
}

// Papaparse guesses `,` for a file whose every cell holds a decimal comma, such as
// `2030-01-01T00:00;1,5`, or whose labels hold commas, such as `Jan, week 1;5`, so a
// file whose every row splits into the same number of cells, two or more, on `;` is
// read as `;` only when one of them reads as a value there. A text-only file stays
// on `,`, since a semicolon inside a label is as likely as a comma. A detected tab
// or pipe is kept.
function isEvenOnSemicolon(text: string): boolean {
	const { data, errors } = Papa.parse<string[]>(text, {
		delimiter: ";",
		skipEmptyLines: "greedy",
	});
	const count = data[0]?.length ?? 0;
	return (
		count >= 2 &&
		errors.length === 0 &&
		data.every((cells) => cells.length === count) &&
		holdsValue(data, ";")
	);
}

/**
 * Detects `,`, `;`, tab or `|` from the rows that are not blank, since blank rows
 * defeat papaparse's guess. Blank rows at the end are dropped; blank rows between
 * others are kept, so a caller can refuse them by number.
 */
export function parseCsv(text: string): CsvRead {
	const guess = Papa.parse<string[]>(text, {
		skipEmptyLines: "greedy",
		preview: 20,
	}).meta.delimiter;
	const delimiter = guess === "," && isEvenOnSemicolon(text) ? ";" : guess;
	const parsed = Papa.parse<string[]>(text, {
		delimiter,
		skipEmptyLines: false,
	});
	const broken = parsed.errors.find((error) => error.type !== "Delimiter");
	if (broken !== undefined) {
		return { problem: parseProblem(broken) };
	}
	const rows = parsed.data.map((cells, index) => ({ row: index + 1, cells }));
	while (rows.length > 0 && isBlank(rows[rows.length - 1]?.cells ?? [])) {
		rows.pop();
	}
	const columns = rows.reduce(
		(widest, { cells }) => Math.max(widest, width(cells)),
		0,
	);
	return { rows, delimiter, columns };
}

function parseProblem({ code, row }: Papa.ParseError): string {
	const number = (row ?? 0) + 1;
	switch (code) {
		case "MissingQuotes":
			return `Row ${number}: a quoted value is not closed.`;
		case "InvalidQuotes":
			return `Row ${number}: a quoted value has text after its closing quote.`;
		case "TooFewFields":
			return `Row ${number} has too few columns.`;
		case "TooManyFields":
			return `Row ${number} has too many columns.`;
		default:
			return `Row ${number} could not be read.`;
	}
}

function isLabelsHeader(first: string, second: string | undefined): boolean {
	return (
		TIMESTEP_HEADER.test(first) ||
		(second !== undefined && !isDateLike(first) && isDateLike(second))
	);
}

export function readLabels(table: CsvTable, column: number): LabelsRead {
	const cells = table.rows.map(({ row, cells }) => ({
		row,
		label: unguardFormula((cells[column] ?? "").trim()),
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
		if (label.includes("\u0000")) {
			return { problem: `Row ${row} holds a character that cannot be stored.` };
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
	const text = unguardFormula(cell.trim());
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

/**
 * A first row whose cell is not a value is the column's header. With `blanks`
 * "skip", a row whose cell is blank gives no value rather than being refused.
 */
export function readValueColumn(
	rows: readonly CsvRow[],
	column: number,
	delimiter: string,
	blanks: "refuse" | "skip" = "refuse",
): ValueColumnRead {
	const first = rows[0]?.cells[column] ?? "";
	const header =
		first.trim() !== "" && readValue(first, delimiter) === undefined
			? readSeriesHeader(first)
			: undefined;
	const body = (header === undefined ? rows : rows.slice(1)).filter(
		({ cells }) => blanks === "refuse" || (cells[column] ?? "").trim() !== "",
	);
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
		fields: ["timestep", guardFormula(header)],
		data: labels.map((label, index) => [
			guardFormula(label),
			values === undefined ? "" : String(values[index] ?? ""),
		]),
	});
}

// Without `columns` it is the template; a column left undefined is written empty.
export function writeWideCsv(
	headers: readonly string[],
	labels: readonly string[],
	columns?: readonly (readonly ExtendedFloat[] | undefined)[],
): string {
	return Papa.unparse({
		fields: ["timestep", ...headers.map(guardFormula)],
		data: labels.map((label, index) => [
			guardFormula(label),
			...headers.map((_, column) => {
				const value = columns?.[column]?.[index];
				return value === undefined ? "" : String(value);
			}),
		]),
	});
}
