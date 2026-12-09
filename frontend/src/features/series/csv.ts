import { t } from "@lingui/core/macro";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import Papa from "papaparse";
import { guardFormula } from "@/components/data-grid/formula-guard";
import { i18n } from "@/i18n";
import { type CsvRow, readValue } from "@/lib/csv";
import { unguardFormula } from "@/lib/formula-guard";
import { andList } from "./list";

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

const UNIT_SUFFIX = /^(.*?)\s*\[([^\]]*)\]$/;

const NAMED = 5;

export function readSeriesHeader(cell: string): SeriesHeaderRead {
	const text = unguardFormula(cell.trim());
	const [, name, unit] = UNIT_SUFFIX.exec(text) ?? [];
	return name === undefined || unit === undefined
		? { text, name: text, unit: undefined }
		: { text, name, unit: unit.trim() };
}

export function noNumberIn(rows: readonly number[], column?: string): string {
	const named = rows.slice(0, NAMED);
	const row = i18n.number(rows[0] ?? 0);
	const list = andList(named.map((number) => i18n.number(number)));
	const more = i18n.number(rows.length - named.length);
	if (column === undefined) {
		if (rows.length === 1) {
			return t(i18n)`Row ${row} holds no number.`;
		}
		return rows.length > named.length
			? t(i18n)`Rows ${list}, and ${more} more, hold no number.`
			: t(i18n)`Rows ${list} hold no number.`;
	}
	if (rows.length === 1) {
		return t(i18n)`Row ${row} holds no number in ${column}.`;
	}
	return rows.length > named.length
		? t(i18n)`Rows ${list}, and ${more} more, hold no number in ${column}.`
		: t(i18n)`Rows ${list} hold no number in ${column}.`;
}

/**
 * A first row whose cell is not a value is the column's header. With `blanks`
 * "skip", a row whose cell is blank gives no value rather than being refused, and the
 * header is looked for below any such rows.
 */
export function readValueColumn(
	rows: readonly CsvRow[],
	column: number,
	delimiter: string,
	blanks: "refuse" | "skip" = "refuse",
): ValueColumnRead {
	const read =
		blanks === "refuse"
			? rows
			: rows.filter(({ cells }) => (cells[column] ?? "").trim() !== "");
	const first = read[0]?.cells[column] ?? "";
	const header =
		first.trim() !== "" && readValue(first, delimiter) === undefined
			? readSeriesHeader(first)
			: undefined;
	const body = header === undefined ? read : read.slice(1);
	if (body.length === 0) {
		return { problem: t(i18n)`The file holds no values.` };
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
		return { problem: noNumberIn(refused) };
	}
	return { values, rows: body.map(({ row }) => row), header };
}

export function seriesHeader(attribute: string, unit: string | null): string {
	return unit === null ? attribute : `${attribute} [${unit}]`;
}

// Papaparse quotes only a field holding its own delimiter, and a reader guessing the
// delimiter takes unquoted pipes, semicolons or tabs found in every row for it.
const quotes = (value: unknown) =>
	typeof value === "string" && /[|;\t]/.test(value);

/**
 * Without `values` it is the template: every label, each value left empty.
 */
export function writeSeriesCsv(
	header: string,
	labels: readonly string[],
	values?: readonly ExtendedFloat[],
): string {
	return Papa.unparse(
		{
			fields: ["timestep", guardFormula(header)],
			data: labels.map((label, index) => [
				guardFormula(label),
				values === undefined ? "" : String(values[index] ?? ""),
			]),
		},
		{ quotes },
	);
}

/**
 * Without `columns` it is the template; a column left undefined is written empty.
 */
export function writeWideCsv(
	headers: readonly string[],
	labels: readonly string[],
	columns?: readonly (readonly ExtendedFloat[] | undefined)[],
): string {
	return Papa.unparse(
		{
			fields: ["timestep", ...headers.map(guardFormula)],
			data: labels.map((label, index) => [
				guardFormula(label),
				...headers.map((_, column) => {
					const value = columns?.[column]?.[index];
					return value === undefined ? "" : String(value);
				}),
			]),
		},
		{ quotes },
	);
}
