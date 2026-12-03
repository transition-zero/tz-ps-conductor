import { t } from "@lingui/core/macro";
import Papa from "papaparse";
import { i18n } from "@/i18n";
import { unguardFormula } from "@/lib/formula-guard";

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
	const number = i18n.number((row ?? 0) + 1);
	switch (code) {
		case "MissingQuotes":
			return t(i18n)`Row ${number}: a quoted value is not closed.`;
		case "InvalidQuotes":
			return t(
				i18n,
			)`Row ${number}: a quoted value has text after its closing quote.`;
		default:
			return t(i18n)`Row ${number} could not be read.`;
	}
}

function isLabelsHeader(first: string, second: string | undefined): boolean {
	return (
		TIMESTEP_HEADER.test(first) ||
		(second !== undefined && !isDateLike(first) && isDateLike(second))
	);
}

/**
 * Whether a column's first row is a header rather than a label, by the rule
 * `readLabels` skips it by, whether or not the labels under it are kept.
 */
export function hasLabelsHeader(table: CsvTable, column: number): boolean {
	const [first, second] = table.rows.map(({ cells }) =>
		unguardFormula((cells[column] ?? "").trim()),
	);
	return first !== undefined && isLabelsHeader(first, second);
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
		return { problem: t(i18n)`The file holds no labels.` };
	}
	const seen = new Map<string, number>();
	for (const { row, label } of body) {
		if (label === "") {
			return { problem: t(i18n)`Row ${i18n.number(row)} has no label.` };
		}
		if (label.includes("\u0000")) {
			return {
				problem: t(
					i18n,
				)`Row ${i18n.number(row)} holds a character that cannot be stored.`,
			};
		}
		const earlier = seen.get(label);
		if (earlier !== undefined) {
			const [now, before] = [i18n.number(row), i18n.number(earlier)];
			return {
				problem: t(i18n)`Row ${now} repeats ${label} from row ${before}.`,
			};
		}
		seen.set(label, row);
	}
	return { labels: body.map(({ label }) => label), header };
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

const DECIMAL_COMMA = /^[+-]?(\d+,?\d*|,\d+)(e[+-]?\d+)?$/i;

const INFINITY = /^\+?inf(inity)?$/i;

const NEGATIVE_INFINITY = /^-inf(inity)?$/i;

// NaN and the infinities in any case, `inf` as pandas writes it; a number past a
// double's range is refused rather than sent as an infinity nobody wrote. A decimal
// comma is read only from a file delimited by `;`, where it cannot split a cell.
export function readValue(
	cell: string,
	delimiter = ",",
): number | "NaN" | "Infinity" | "-Infinity" | undefined {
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

function width(cells: readonly string[]): number {
	let filled = cells.length;
	while (filled > 0 && (cells[filled - 1] ?? "").trim() === "") {
		filled -= 1;
	}
	return filled;
}
