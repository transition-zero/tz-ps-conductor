import { parseCsv } from "#/features/series/csv";
import { plural } from "#/lib/format-number";

export type FileFormat = "csv" | "json";

export interface FileRow {
	/** The CSV row, or the JSON item or line, counted from 1. */
	row: number;
	/** `row`, or for a name of a columnar object, `row.n` for its nth name. */
	label: string;
	/** A CSV cell as text, or a JSON value as parsed; a key the row lacks has no entry. */
	cells: ReadonlyMap<string, unknown>;
	/** For a columnar object's row: how many names it lists, and the keys it lists a value for each. */
	columnar?: { names: number; perName: ReadonlySet<string> };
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
			label: String(row),
			cells: new Map(
				[...columns].map(([header, index]) => [header, cells[index] ?? ""]),
			),
		})),
	};
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export type Columnar = Readonly<Record<string, unknown>> & {
	name: readonly unknown[];
};

/**
 * A record per name: a list gives each name the value at its place, and any other
 * value is shared. A list for each name of a series is therefore a list of lists.
 */
export function expandColumnar(
	columns: Columnar,
): Record<string, unknown>[] | { problem: string } {
	const { name: names } = columns;
	if (names.length === 0) {
		return { problem: "name lists no names." };
	}
	for (const [key, value] of Object.entries(columns)) {
		if (Array.isArray(value) && value.length !== names.length) {
			return {
				problem: `${key} lists ${plural(value.length, "value")} for ${plural(names.length, "name")}.`,
			};
		}
	}
	return names.map((_, index) =>
		Object.fromEntries(
			Object.entries(columns).map(([key, value]) => [
				key,
				Array.isArray(value) ? value[index] : value,
			]),
		),
	);
}

interface Items {
	items: { row: number; value: unknown }[];
	lines: boolean;
}

function parsedItems(text: string): Items | { problem: string } {
	const opening = text.trimStart().charAt(0);
	if (opening === "[" || opening === "{") {
		try {
			const parsed: unknown = JSON.parse(text);
			const values = Array.isArray(parsed) ? parsed : [parsed];
			return {
				items: values.map((value, index) => ({ row: index + 1, value })),
				lines: false,
			};
		} catch {
			if (opening === "[") {
				return { problem: "The file is not valid JSON." };
			}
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
			const hint =
				opening === "{" && index === 0
					? " If the file is one object over several lines, check the whole object."
					: "";
			return { problem: `Line ${index + 1} is not valid JSON.${hint}` };
		}
	}
	return { items, lines: true };
}

function readJson(text: string): ComponentFileRead {
	const parsed = parsedItems(text);
	if ("problem" in parsed) {
		return parsed;
	}
	const { items, lines } = parsed;
	if (items.length === 0) {
		return NO_COMPONENTS;
	}
	const headers = new Set<string>();
	const rows: FileRow[] = [];
	for (const { row, value } of items) {
		const item = `${lines ? "Line" : "Item"} ${row}`;
		if (!isObject(value)) {
			return { problem: `${item} is not an object.` };
		}
		for (const key of Object.keys(value)) {
			headers.add(key);
		}
		if (!Array.isArray(value.name)) {
			rows.push({
				row,
				label: String(row),
				cells: new Map(Object.entries(value)),
			});
			continue;
		}
		const records = expandColumnar(value as Columnar);
		if ("problem" in records) {
			return { problem: `${item}: ${records.problem}` };
		}
		const perName = new Set(
			Object.keys(value).filter(
				(key) => key !== "name" && Array.isArray(value[key]),
			),
		);
		for (const [index, record] of records.entries()) {
			rows.push({
				row,
				label: `${row}.${index + 1}`,
				cells: new Map(Object.entries(record)),
				columnar: { names: records.length, perName },
			});
		}
	}
	return { format: "json", headers: [...headers], rows };
}

/**
 * JSON is an array of objects when it opens with `[`, one object when it opens with
 * `{` and parses whole, and otherwise an object per line. An object whose `name` is a
 * list is columnar, and gives a row per name.
 */
export function readComponents(
	text: string,
	format: FileFormat,
): ComponentFileRead {
	const content = withoutBom(text);
	return format === "csv" ? readCsv(content) : readJson(content);
}
