import { parseCsv } from "#/features/series/csv";

export type FileFormat = "csv" | "json";

export interface FileRow {
	/** The CSV row, or the JSON item or line, counted from 1. */
	row: number;
	/** A CSV cell as text, or a JSON value as parsed; a key the row lacks has no entry. */
	cells: ReadonlyMap<string, unknown>;
}

export type ComponentFile = {
	headers: string[];
	rows: FileRow[];
} & ({ format: "csv"; delimiter: string } | { format: "json" });

export type ComponentFileRead = ComponentFile | { problem: string };

const NO_COMPONENTS = { problem: "The file holds no components." };

const withoutBom = (text: string) =>
	text.startsWith("\uFEFF") ? text.slice(1) : text;

function readCsv(text: string): ComponentFileRead {
	const table = parseCsv(text);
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
		format: "csv",
		delimiter: table.delimiter,
		headers: [...columns.keys()],
		rows: rows.map(({ row, cells }) => ({
			row,
			cells: new Map(
				[...columns].map(([header, index]) => [header, cells[index] ?? ""]),
			),
		})),
	};
}

const isArray = (text: string) => text.trimStart().startsWith("[");

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function parsedItems(
	text: string,
): { row: number; value: unknown }[] | { problem: string } {
	if (isArray(text)) {
		try {
			const items: unknown[] = JSON.parse(text);
			return items.map((value, index) => ({ row: index + 1, value }));
		} catch {
			return { problem: "The file is not valid JSON." };
		}
	}
	const items: { row: number; value: unknown }[] = [];
	for (const [index, line] of text.split(/\r?\n/).entries()) {
		if (line.trim() === "") {
			continue;
		}
		try {
			items.push({ row: index + 1, value: JSON.parse(line) });
		} catch {
			return { problem: `Line ${index + 1} is not valid JSON.` };
		}
	}
	return items;
}

function readJson(text: string): ComponentFileRead {
	const lines = !isArray(text);
	const items = parsedItems(text);
	if ("problem" in items) {
		return items;
	}
	if (items.length === 0) {
		return NO_COMPONENTS;
	}
	const headers = new Set<string>();
	const rows: FileRow[] = [];
	for (const { row, value } of items) {
		if (!isObject(value)) {
			return {
				problem: `${lines ? "Line" : "Item"} ${row} is not an object.`,
			};
		}
		const cells = new Map(Object.entries(value));
		for (const key of cells.keys()) {
			headers.add(key);
		}
		rows.push({ row, cells });
	}
	return { format: "json", headers: [...headers], rows };
}

/** JSON is an array of objects when it opens with `[`, else one object per line. */
export function readComponents(
	text: string,
	format: FileFormat,
): ComponentFileRead {
	const content = withoutBom(text);
	return format === "csv" ? readCsv(content) : readJson(content);
}
