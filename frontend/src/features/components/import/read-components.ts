import { parseCsv } from "#/features/series/csv";

export interface FileRow {
	/** The CSV row, counted from 1. */
	row: number;
	label: string;
	cells: ReadonlyMap<string, string>;
}

export interface ComponentFile {
	headers: string[];
	rows: FileRow[];
	delimiter: string;
}

export type ComponentFileRead = ComponentFile | { problem: string };

const NO_COMPONENTS = { problem: "The file holds no components." };

const withoutBom = (text: string) =>
	text.startsWith("\uFEFF") ? text.slice(1) : text;

export function readComponents(text: string): ComponentFileRead {
	const table = parseCsv(withoutBom(text));
	if ("problem" in table) {
		return table;
	}
	const [first, ...body] = table.rows;
	const rows = body.filter(({ cells }) =>
		cells.some((cell) => cell.trim() !== ""),
	);
	if (first === undefined || rows.length === 0) {
		return NO_COMPONENTS;
	}
	const headers = first.cells.map((cell) => cell.trim());
	const columns = new Map<string, number>();
	const width = Math.max(
		headers.length,
		...rows.map(({ cells }) => cells.length),
	);
	for (let index = 0; index < width; index++) {
		const header = headers[index] ?? "";
		if (header === "") {
			if (rows.some(({ cells }) => (cells[index] ?? "").trim() !== "")) {
				return { problem: `Column ${index + 1} has values but no header.` };
			}
			continue;
		}
		const earlier = columns.get(header);
		if (earlier !== undefined) {
			return {
				problem: `Columns ${earlier + 1} and ${index + 1} are both headed ${header}.`,
			};
		}
		columns.set(header, index);
	}
	return {
		delimiter: table.delimiter,
		headers: [...columns.keys()],
		rows: rows.map(({ row, cells }) => ({
			row,
			label: String(row),
			cells: new Map(
				[...columns].map(([header, index]) => [header, cells[index] ?? ""]),
			),
		})),
	};
}
