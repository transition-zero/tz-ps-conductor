import type {
	ComponentBody,
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	familyMember,
	gridFields,
	isSet,
	parseValue,
	stepsOf,
	type TypeSeries,
	takesNonFinite,
} from "@/features/components/utils";
import { type DraftRow, sameValue } from "@/features/drafts/draft";
import { parseCsv, readValue } from "@/lib/csv";
import { unguardFormula } from "@/lib/formula-guard";

export interface ComponentFile {
	headers: string[];
	// header -> the column it heads
	columns: ReadonlyMap<string, number>;
	rows: { row: number; cells: readonly string[] }[];
	delimiter: string;
}

// A problem with the whole file, shown in place of a plan.
export type FileProblem =
	| { kind: "csv"; message: string }
	| { kind: "empty" }
	| { kind: "unheaded"; column: number }
	| { kind: "repeated"; header: string }
	| { kind: "no-name" }
	| { kind: "claimed"; first: string; second: string; target: string }
	| { kind: "too-many"; rows: number }
	| { kind: "too-wide"; columns: number };

export const MAX_ROWS = 5000;

export const MAX_COLUMNS = 1000;

export function readComponentFile(
	text: string,
): ComponentFile | { problem: FileProblem } {
	const table = parseCsv(text.startsWith("\uFEFF") ? text.slice(1) : text);
	if ("problem" in table) {
		return { problem: { kind: "csv", message: table.problem } };
	}
	const filled = table.rows.filter(({ cells }) =>
		cells.some((cell) => cell.trim() !== ""),
	);
	const [first, ...rows] = filled;
	if (first === undefined || rows.length === 0) {
		return { problem: { kind: "empty" } };
	}
	if (rows.length > MAX_ROWS) {
		return { problem: { kind: "too-many", rows: rows.length } };
	}
	const width = table.columns;
	if (width > MAX_COLUMNS) {
		return { problem: { kind: "too-wide", columns: width } };
	}
	const headers = first.cells.map((cell) => cell.trim());
	const columns = new Map<string, number>();
	for (let index = 0; index < width; index++) {
		const header = headers[index] ?? "";
		if (header === "") {
			if (rows.some(({ cells }) => (cells[index] ?? "").trim() !== "")) {
				return { problem: { kind: "unheaded", column: index + 1 } };
			}
			continue;
		}
		if (columns.has(header)) {
			return { problem: { kind: "repeated", header } };
		}
		columns.set(header, index);
	}
	return {
		delimiter: table.delimiter,
		headers: [...columns.keys()],
		columns,
		rows,
	};
}

type Column =
	| { role: "name" }
	| { role: "type" }
	| { role: "field"; field: FieldDescription };

export type Ignored = "unknown" | "output" | "unmapped" | "unit";

const UNIT_HEADER = /^(.*\S)\s*\[([^\]]*)\]$/;

// A header names an attribute, then a port family's member, then a display name the
// grid shows, then any of those as `name [unit]` in the field's unit.
function mapColumns(
	description: ComponentTypeDescription,
	headers: readonly string[],
	bodies: readonly ComponentBody[],
	series: TypeSeries,
):
	| { columns: Map<string, Column>; ignored: Record<Ignored, string[]> }
	| { problem: FileProblem } {
	const displayed = new Map<string, FieldDescription>();
	for (const each of [
		...gridFields(description, bodies, series),
		...description.fields.filter((one) => one.is_output),
	]) {
		if (!displayed.has(each.display_name))
			displayed.set(each.display_name, each);
	}
	type Match = Column | { ignored: Ignored };
	const asField = (each: FieldDescription): Match =>
		each.is_output ? { ignored: "output" } : { role: "field", field: each };
	const byKey = (key: string): Match | undefined => {
		if (key === "name" || key === "Name") return { role: "name" };
		if (key === "component_type") return { role: "type" };
		if (key === "unmapped") return { ignored: "unmapped" };
		const own = description.fields.find((each) => each.name === key);
		if (own !== undefined) return asField(own);
		const member = familyMember(description, key);
		if (member === undefined) return undefined;
		return member.input ? asField(member.field) : { ignored: "output" };
	};
	const byText = (text: string) => {
		const shown = displayed.get(text);
		return byKey(text) ?? (shown === undefined ? undefined : asField(shown));
	};
	const match = (header: string): Match => {
		const text = unguardFormula(header);
		const found = byText(text);
		if (found !== undefined) return found;
		const [, name, spaced] = UNIT_HEADER.exec(text) ?? [];
		const unit = spaced?.trim();
		const named = name === undefined ? undefined : byText(name);
		if (named === undefined) return { ignored: "unknown" };
		return "role" in named &&
			named.role === "field" &&
			unit !== (named.field.unit ?? "")
			? { ignored: "unit" }
			: named;
	};
	const columns = new Map<string, Column>();
	const ignored: Record<Ignored, string[]> = {
		unknown: [],
		output: [],
		unmapped: [],
		unit: [],
	};
	const claimed = new Map<string, string>();
	for (const header of headers) {
		const found = match(header);
		if ("ignored" in found) {
			ignored[found.ignored].push(header);
			continue;
		}
		const target =
			found.role === "field"
				? found.field.name
				: found.role === "type"
					? "component_type"
					: "name";
		const first = claimed.get(target);
		if (first !== undefined) {
			return { problem: { kind: "claimed", first, second: header, target } };
		}
		claimed.set(target, header);
		columns.set(header, found);
	}
	if (![...columns.values()].some(({ role }) => role === "name")) {
		return { problem: { kind: "no-name" } };
	}
	return { columns, ignored };
}

export type CellError = "number" | "whole" | "bool" | "series" | "curve";

// Why a row is left out, or warned about. `header` is the file's column.
export type Reason =
	| { kind: "twice" }
	| { kind: "no-name" }
	| { kind: "bad-name" }
	| { kind: "other-type" }
	| { kind: "deleted" }
	| { kind: "renamed" }
	| { kind: "cell"; header: string; error: CellError }
	| { kind: "required"; field: string }
	| { kind: "held" }
	| { kind: "trimmed" };

export const reasonId = (reason: Reason) => JSON.stringify(reason);

export type RowState = "added" | "changed" | "unchanged" | "left";

export interface PlannedRow {
	// The file's record number, counted from 1.
	row: number;
	name: string;
	state: RowState;
	// The row the file names, as the draft leaves it; undefined for a new one.
	target: DraftRow | undefined;
	// What the row writes, by attribute.
	values: Readonly<Record<string, unknown>>;
	// Every value the file gives the row, for the preview.
	read: Readonly<Record<string, unknown>>;
	reasons: Reason[];
	warnings: Reason[];
	// The attributes whose cells the row skips because they hold a series, or an export's
	// label for one.
	seriesKept: string[];
}

export interface ImportPlan {
	rows: PlannedRow[];
	// The fields the file writes, in its column order.
	fields: FieldDescription[];
	nameHeader: string;
	columns: number;
	ignored: Record<Ignored, string[]>;
	// Live rows the file does not name.
	missing: number;
}

export interface ImportTarget {
	description: ComponentTypeDescription;
	// The type's rows with the draft laid over them.
	rows: readonly DraftRow[];
	series: TypeSeries;
	// Every name the draft holds for the type, under any entry, which a new row may not
	// take.
	held: ReadonlySet<string>;
}

const TRUE = new Set(["true", "1", "yes"]);
const FALSE = new Set(["false", "0", "no"]);

// What a grid export writes for a series or a curve. A series label counts as a series
// cell left as it is; a curve label reads back as no change.
const SERIES_LABEL = /^series · \S+$/i;

const CURVE_LABEL = /^curve · \d+ points?$/i;

type Cell = "skip" | "series" | { value: unknown } | { error: CellError };

function readCell(
	field: FieldDescription,
	raw: string,
	delimiter: string,
): Cell {
	const text = unguardFormula(raw.trim());
	if (text === "") return "skip";
	if (field.series_support !== "none" && SERIES_LABEL.test(text)) {
		return "series";
	}
	if (field.curve !== null && CURVE_LABEL.test(text)) return "skip";
	if (field.curve !== null && text.startsWith("{")) return { error: "curve" };
	if (field.series_support !== "none" && text.startsWith("[")) {
		return { error: "series" };
	}
	switch (field.value_type) {
		case "bool": {
			const lower = text.toLowerCase();
			if (TRUE.has(lower)) return { value: true };
			return FALSE.has(lower) ? { value: false } : { error: "bool" };
		}
		case "float": {
			const value = readValue(text, delimiter);
			if (typeof value === "number") return { value };
			if (value !== undefined) {
				return takesNonFinite(field) ? { value } : { error: "number" };
			}
			const parsed = parseValue(field, text);
			return "error" in parsed ? { error: "number" } : parsed;
		}
		case "int": {
			const parsed = parseValue(field, text);
			return "error" in parsed ? { error: "whole" } : parsed;
		}
		default:
			return { value: unguardFormula(raw) };
	}
}

/**
 * Each file row against the type's rows as the draft leaves them: what it adds or
 * changes, or why it is left out. An empty cell keeps what the row holds.
 */
export function planImport(
	file: ComponentFile,
	{ description, rows, series, held }: ImportTarget,
): ImportPlan | { problem: FileProblem } {
	const mapped = mapColumns(
		description,
		file.headers,
		rows.map((row) => row.body),
		series,
	);
	if ("problem" in mapped) return mapped;
	const entries = [...mapped.columns];
	const headerOf = (role: Column["role"]) =>
		entries.find(([, column]) => column.role === role)?.[0];
	const nameHeader = headerOf("name") ?? "name";
	const typeHeader = headerOf("type");
	const at = (header: string) => file.columns.get(header) ?? -1;
	const fields = entries.flatMap(([header, column]) =>
		column.role === "field"
			? [{ header, field: column.field, index: at(header) }]
			: [],
	);
	const required = description.fields.filter(
		(each) =>
			each.required === true &&
			!each.is_output &&
			each.series_support !== "required" &&
			each.name !== "name",
	);
	const live = new Map<string, DraftRow>();
	const deleted = new Set<string>();
	const givenUp = new Set<string>();
	for (const row of rows) {
		if (row.status === "deleted") {
			deleted.add(row.body.name);
			continue;
		}
		live.set(row.body.name, row);
		if (row.key !== row.body.name) givenUp.add(row.key);
	}
	const nameAt = at(nameHeader);
	const typeAt = typeHeader === undefined ? -1 : at(typeHeader);
	const raws = file.rows.map((row) => row.cells[nameAt] ?? "");
	const names = raws.map((raw) => unguardFormula(raw.trim()));
	const counts = new Map<string, number>();
	for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	const landed = file.rows.map((fileRow, index) => {
		const name = names[index] ?? "";
		const raw = raws[index] ?? "";
		const reasons: Reason[] = [];
		const warnings: Reason[] =
			raw.trim() !== raw && name !== "" ? [{ kind: "trimmed" }] : [];
		if (name === "") reasons.push({ kind: "no-name" });
		else if (name === "." || name === "..") reasons.push({ kind: "bad-name" });
		else if ((counts.get(name) ?? 0) > 1) reasons.push({ kind: "twice" });
		const named = unguardFormula((fileRow.cells[typeAt] ?? "").trim());
		if (named !== "" && named !== description.component_type) {
			reasons.push({ kind: "other-type" });
		}
		const target = reasons.length > 0 ? undefined : live.get(name);
		if (reasons.length === 0 && deleted.has(name)) {
			reasons.push({ kind: "deleted" });
		} else if (
			target === undefined &&
			reasons.length === 0 &&
			givenUp.has(name)
		) {
			reasons.push({ kind: "renamed" });
		} else if (target === undefined && reasons.length === 0 && held.has(name)) {
			reasons.push({ kind: "held" });
		}
		return { fileRow, name, target, reasons, warnings };
	});
	const planned = landed.map(
		({ fileRow, name, target, reasons, warnings }): PlannedRow => {
			const values: Record<string, unknown> = {};
			const read: Record<string, unknown> = {};
			const seriesKept: string[] = [];
			const row = fileRow.row;
			if (reasons.length > 0) {
				return {
					row,
					name,
					state: "left",
					target,
					values,
					read,
					reasons,
					warnings,
					seriesKept,
				};
			}
			const refused = new Set<string>();
			for (const { header, field: each, index } of fields) {
				const cell = readCell(each, fileRow.cells[index] ?? "", file.delimiter);
				if (cell === "skip") continue;
				if (cell === "series") {
					seriesKept.push(each.name);
					continue;
				}
				if (
					target !== undefined &&
					stepsOf(series, each.name, target.key) !== undefined
				) {
					seriesKept.push(each.name);
					continue;
				}
				if ("error" in cell) {
					reasons.push({ kind: "cell", header, error: cell.error });
					refused.add(each.name);
					continue;
				}
				const { value } = cell;
				read[each.name] = value;
				const current = target?.body[each.name];
				const unchanged =
					target !== undefined && isSet(target.body, each.name)
						? sameValue(value, current)
						: sameValue(value, each.default) &&
							(target !== undefined || each.required !== true);
				if (unchanged) continue;
				values[each.name] = value;
			}
			if (target === undefined) {
				for (const each of required) {
					if (read[each.name] === undefined && !refused.has(each.name)) {
						reasons.push({ kind: "required", field: each.name });
					}
				}
			}
			const state: RowState =
				reasons.length > 0
					? "left"
					: target === undefined
						? "added"
						: Object.keys(values).length > 0
							? "changed"
							: "unchanged";
			return {
				row,
				name,
				state,
				target,
				values: state === "left" ? {} : values,
				read,
				reasons,
				warnings,
				seriesKept,
			};
		},
	);
	const inFile = new Set(names);
	return {
		rows: planned,
		fields: fields.map(({ field }) => field),
		nameHeader,
		columns: file.headers.length,
		ignored: mapped.ignored,
		missing: [...live.keys()].filter((name) => !inFile.has(name)).length,
	};
}
