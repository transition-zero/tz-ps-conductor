import Papa from "papaparse";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";

export interface CsvRow {
	/** The row's 1-based number in the file, blank rows counted. */
	row: number;
	cells: string[];
}

export type CsvRead = { rows: CsvRow[] } | { problem: string };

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
	return { rows };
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
