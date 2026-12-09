import type {
	ComponentBody,
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	displayedPort,
	familyMember,
	gridFields,
	isSet,
	isStatisticName,
	legacyKey,
	legacyPort,
	parseValue,
	stepsOf,
	type TypeSeries,
	takesNonFinite,
} from "@/features/components/utils";
import { isExpressionField } from "@/features/constraints/constraint-fields";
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

export type Ignored = "unknown" | "output" | "statistic" | "unmapped" | "unit";

const SPACED_DIMENSIONS = /^(\S+) (\[[^\]=]+=[^\]]*\])$/;

const UNIT_HEADER = /^(.*\S)\s*\[([^\]]*)\]$/;

// A header names an attribute, then a port family's member, then a display name the
// grid shows or a port's member would have, then a field's or port's legacy display
// name, then any of those as `name [unit]` in the field's unit.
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
	const byField = (key: string): Match | undefined => {
		const own = description.fields.find((each) => each.name === key);
		if (own !== undefined) return asField(own);
		const member = familyMember(description, key);
		if (member === undefined) return undefined;
		return member.input ? asField(member.field) : { ignored: "output" };
	};
	const byKey = (key: string): Match | undefined => {
		if (key === "name" || key === "Name") return { role: "name" };
		if (key === "component_type") return { role: "type" };
		if (key === "unmapped") return { ignored: "unmapped" };
		if (isStatisticName(key)) return { ignored: "statistic" };
		return byField(key);
	};
	const byLegacy = (text: string): Match | undefined => {
		const key = legacyKey(text);
		const found = key === undefined ? undefined : byField(key);
		if (found !== undefined) return found;
		for (const family of description.port_families) {
			const port = legacyPort(family, text);
			const member =
				port === undefined ? undefined : byField(`${family.name}${port}`);
			if (member !== undefined) return member;
		}
		return undefined;
	};
	const byPortDisplay = (text: string): Match | undefined => {
		for (const family of description.port_families) {
			const base = description.fields.find((each) => each.name === family.base);
			const port = base === undefined ? undefined : displayedPort(base, text);
			const member =
				port === undefined ? undefined : byField(`${family.name}${port}`);
			if (member !== undefined) return member;
		}
		return undefined;
	};
	const byText = (text: string) => {
		const shown = displayed.get(text);
		return (
			byKey(text) ??
			(shown === undefined
				? (byPortDisplay(text) ?? byLegacy(text))
				: asField(shown))
		);
	};
	// An old export wrote a dimensioned member as `key [dimension=label]`.
	const byDimensioned = (text: string): Match | undefined => {
		const [, key, dimensions] = SPACED_DIMENSIONS.exec(text) ?? [];
		return key === undefined ? undefined : byKey(`${key}${dimensions}`);
	};
	const match = (header: string): Match => {
		const text = unguardFormula(header);
		const found = byText(text) ?? byDimensioned(text);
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
		statistic: [],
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

/**
 * What an import's references need read: the fields its columns write, and the
 * component types its typed references can name, lower-cased. Those are the values of
 * the file's cells for the field that names the type, and of the rows' own. Both are
 * empty for a file whose columns cannot be mapped.
 */
export function columnReads(
	file: ComponentFile,
	{
		description,
		rows,
		series,
	}: Pick<ImportTarget, "description" | "rows" | "series">,
): { fields: FieldDescription[]; types: ReadonlySet<string> } {
	const mapped = mapColumns(
		description,
		file.headers,
		rows.map((row) => row.body),
		series,
	);
	if ("problem" in mapped) return { fields: [], types: new Set() };
	const columns = [...mapped.columns];
	const fields = columns.flatMap(([, column]) =>
		column.role === "field" ? [column.field] : [],
	);
	const written = new Set(fields.map((each) => each.name));
	const siblings = new Set(
		description.fields.flatMap((each) => {
			const sibling = each.references?.type_from_field;
			return !each.is_output &&
				each.references?.strength != null &&
				sibling != null &&
				(written.has(each.name) || written.has(sibling))
				? [sibling]
				: [];
		}),
	);
	const types = new Set<string>();
	const take = (value: unknown) => {
		if (typeof value !== "string") return;
		const named = unguardFormula(value.trim()).trim().toLowerCase();
		if (named !== "") types.add(named);
	};
	for (const sibling of siblings) {
		const header = columns.find(
			([, column]) => column.role === "field" && column.field.name === sibling,
		)?.[0];
		const at = header === undefined ? undefined : file.columns.get(header);
		if (at !== undefined) {
			for (const { cells } of file.rows) take(cells[at]);
		}
		for (const row of rows) take(row.body[sibling]);
	}
	return { fields, types };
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
	// More than one live row holds the name's key, so the row could update either.
	| { kind: "ambiguous" }
	| { kind: "cell"; header: string; error: CellError }
	// The type's own rule refuses the cell; the row's `refusals` says why.
	| { kind: "invalid"; header: string; field: string }
	| { kind: "required"; field: string }
	// `types` are the component types the value may name.
	| { kind: "reference"; header: string; field: string; types: string[] }
	| { kind: "held" }
	| { kind: "trimmed" };

export const reasonId = (reason: Reason) => JSON.stringify(reason);

export type RowState = "added" | "changed" | "unchanged" | "left";

export interface PlannedRow {
	// The file's record number, counted from 1.
	row: number;
	// The file's name for the row, or under Rename the free name it is added as. An
	// update keeps the name `target` holds, which may differ from this in case.
	name: string;
	fileName: string;
	// The file's name is one the table or the draft holds, under any choice.
	clash: boolean;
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
	// By attribute, why the type's own rule refused the row's cell.
	refusals: Readonly<Record<string, string>>;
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

// By component type, the names a reference may take: the components as the draft
// leaves them, and the standard types the framework ships. A reference to a type in
// neither map is not checked.
export interface ImportReferences {
	components: ReadonlyMap<string, ReadonlySet<string>>;
	standard: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface ImportTarget {
	description: ComponentTypeDescription;
	// The type's rows with the draft laid over them.
	rows: readonly DraftRow[];
	series: TypeSeries;
	references: ImportReferences;
	// Every name the draft holds for the type, under any entry, which a new row may not
	// take.
	held: ReadonlySet<string>;
	// The type's name rule. A file's name cell is trimmed by `of`, its formula guard
	// taken off, then made the name the row is written under by `stored`. Two names
	// clash where `key` gives the same for both. `refused` says whether the type takes
	// no row of that name, whatever else holds it.
	names: {
		of: (text: string) => string;
		stored: (name: string) => string;
		key: (name: string) => string;
		refused: (name: string) => boolean;
	};
	// Why the type refuses a field's text that the shared parse takes.
	fieldProblem?: (field: string, text: string) => string | undefined;
}

const TRUE = new Set(["true", "1", "yes"]);
const FALSE = new Set(["false", "0", "no"]);

// What a grid export writes for a series or a curve. A series label counts as a series
// cell left as it is, its count `?` where the grid did not know it; a curve label reads
// back as no change.
const SERIES_LABEL = /^series · \S+$/i;

const CURVE_LABEL = /^curve · \d+ points?$/i;

type Cell = "skip" | "series" | { value: unknown } | { error: CellError };

// An expression blank once its guard is off is no expression; other text is taken as
// the cell holds it.
function readCell(
	field: FieldDescription,
	raw: string,
	delimiter: string,
	expression: boolean,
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
		default: {
			const value = unguardFormula(raw);
			return expression && value.trim() === "" ? "skip" : { value };
		}
	}
}

interface Allowed {
	names: ReadonlySet<string>[];
	// Whether a component the file creates may be named, as the reference reaches this
	// type.
	ownType: boolean;
	types: string[];
	required: boolean;
}

// A reference met only by a component the file itself creates.
interface Lean {
	name: string;
	reason: Reason;
	required: boolean;
}

// A reference whose type another field names has no fixed set here; planImport checks
// it against the type that field holds.
function allowedFor(
	description: ComponentTypeDescription,
	references: ImportReferences,
	field: FieldDescription,
): Allowed | undefined {
	const reference = field.references;
	if (
		reference?.kind !== "component" ||
		reference.strength === null ||
		reference.type_from_field != null
	) {
		return undefined;
	}
	const types = reference.component_types;
	const names = [
		...types.map((each) => references.components.get(each)),
		...(reference.also_catalogue
			? types.map((each) => references.standard.get(each))
			: []),
	];
	if (types.length === 0 || names.includes(undefined)) return undefined;
	return {
		names: names.filter((each) => each !== undefined),
		ownType: types.includes(description.component_type),
		types,
		required: reference.strength === "required",
	};
}

// A reference to a name the file creates holds only while that row is still added,
// and leaving one row out can strand another that named it.
function dropStrandedLeans(planned: PlannedRow[], leans: Lean[][]) {
	let stranded = true;
	while (stranded) {
		stranded = false;
		const created = new Set(
			planned.filter((row) => row.state === "added").map((row) => row.name),
		);
		for (const [index, row] of planned.entries()) {
			const own = leans[index] ?? [];
			const lost = own.filter((lean) => !created.has(lean.name));
			if (row.state === "left" || lost.length === 0) continue;
			leans[index] = own.filter((lean) => created.has(lean.name));
			for (const lean of lost) {
				(lean.required ? row.reasons : row.warnings).push(lean.reason);
			}
			if (lost.some((lean) => lean.required)) {
				planned[index] = { ...row, state: "left", values: {} };
				stranded = true;
			}
		}
	}
}

// The name a row stands under in the draft: its saved name, or the name a create was
// added under. An added constraint's key is its create's id, which is no name.
const givenName = (row: DraftRow) =>
	row.saved?.name ?? (row.key === row.id ? undefined : row.key);

/**
 * The names a rename must not land on, indexed by the highest `<base> N` taken so that
 * `free` agrees with `nextFreeName` without rescanning every name.
 */
class TakenNames {
	// BigInt, as a Number past 2^53 rounds back onto a name already taken.
	private readonly highest = new Map<string, bigint>();

	// `keys` are the names taken, each as `key` gives it.
	constructor(
		keys: Iterable<string>,
		private readonly key: (name: string) => string,
	) {
		for (const each of keys) this.addKey(each);
	}

	private raise(base: string, number: bigint) {
		if (number > (this.highest.get(base) ?? 0n)) this.highest.set(base, number);
	}

	private addKey(key: string) {
		this.raise(key, 1n);
		const suffixed = /^([\s\S]*) (\d+)$/.exec(key);
		if (suffixed !== null)
			this.raise(suffixed[1] ?? "", BigInt(suffixed[2] ?? 0));
	}

	/** Takes and returns the name `nextFreeName` gives for `base`. */
	free(base: string): string {
		const name = `${base} ${(this.highest.get(this.key(base)) ?? 0n) + 1n}`;
		this.addKey(this.key(name));
		return name;
	}
}

/**
 * Each file row against the type's rows as the draft leaves them: what it adds or
 * changes, or why it is left out. An empty cell keeps what the row holds. A reference
 * may name a component the file adds. Under `rename`, a row naming a live row, or a
 * name the draft renames away, is added under the next free name, and a reference keeps
 * naming what it names in the file.
 */
export function planImport(
	file: ComponentFile,
	{
		description,
		rows,
		series,
		references,
		held,
		names: rule,
		fieldProblem,
	}: ImportTarget,
	rename = false,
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
	const typed = description.fields.filter(
		(each) => !each.is_output && each.references?.type_from_field != null,
	);
	const headerOfField = new Map(
		fields.map(({ header, field }) => [field.name, header]),
	);
	// Type names match trimmed and lowercased, as the server matches them.
	const byLowerType = new Map(
		[...references.components.keys()].map((type) => [
			type.trim().toLowerCase(),
			type,
		]),
	);
	const typeNamed = (text: string) =>
		byLowerType.get(text.trim().toLowerCase());
	const { key } = rule;
	const heldKeys = new Set([...held].map(key));
	const live = new Map<string, DraftRow>();
	const ambiguous = new Set<string>();
	const deleted = new Set<string>();
	const givenUp = new Set<string>();
	for (const row of rows) {
		if (row.status === "deleted") {
			deleted.add(key(row.body.name));
			continue;
		}
		if (live.has(key(row.body.name))) ambiguous.add(key(row.body.name));
		live.set(key(row.body.name), row);
		const given = givenName(row);
		if (given !== undefined && given !== row.body.name) givenUp.add(key(given));
	}
	const nameAt = at(nameHeader);
	const typeAt = typeHeader === undefined ? -1 : at(typeHeader);
	const raws = file.rows.map((row) => row.cells[nameAt] ?? "");
	const names = raws.map((raw) => rule.stored(unguardFormula(rule.of(raw))));
	const counts = new Map<string, number>();
	for (const name of names)
		counts.set(key(name), (counts.get(key(name)) ?? 0) + 1);
	const taken = new TakenNames(
		[
			...heldKeys,
			...rows.flatMap((row) =>
				[row.body.name, givenName(row)].flatMap((each) =>
					each === undefined ? [] : [key(each)],
				),
			),
			...names.map(key),
		],
		key,
	);
	const landed = file.rows.map((fileRow, index) => {
		const fileName = names[index] ?? "";
		let name = fileName;
		const raw = raws[index] ?? "";
		const reasons: Reason[] = [];
		const warnings: Reason[] =
			rule.of(raw) !== raw && name !== "" ? [{ kind: "trimmed" }] : [];
		if (name === "") reasons.push({ kind: "no-name" });
		else if (rule.refused(name)) reasons.push({ kind: "bad-name" });
		else if ((counts.get(key(name)) ?? 0) > 1) reasons.push({ kind: "twice" });
		const named = unguardFormula((fileRow.cells[typeAt] ?? "").trim());
		if (named !== "" && named !== description.component_type) {
			reasons.push({ kind: "other-type" });
		}
		let target = reasons.length > 0 ? undefined : live.get(key(name));
		const clash =
			!deleted.has(key(name)) &&
			(live.has(key(name)) ||
				givenUp.has(key(name)) ||
				heldKeys.has(key(name)));
		// A name held only by another entry, such as a deletion, is refused, not renamed.
		if (
			rename &&
			clash &&
			reasons.length === 0 &&
			(target !== undefined || givenUp.has(key(name)))
		) {
			name = taken.free(name);
			target = undefined;
		}
		if (target !== undefined && ambiguous.has(key(name))) {
			reasons.push({ kind: "ambiguous" });
			target = undefined;
		}
		const free = target === undefined && reasons.length === 0;
		if (reasons.length === 0 && deleted.has(key(name))) {
			reasons.push({ kind: "deleted" });
		} else if (free && givenUp.has(key(name))) {
			reasons.push({ kind: "renamed" });
		} else if (free && heldKeys.has(key(name))) {
			reasons.push({ kind: "held" });
		}
		return { fileRow, name, fileName, clash, target, reasons, warnings };
	});
	const created = new Set(
		landed
			.filter(
				({ target, reasons }) => reasons.length === 0 && target === undefined,
			)
			.map(({ name }) => name),
	);
	const leans: Lean[][] = [];
	const planned = landed.map(
		({
			fileRow,
			name,
			fileName,
			clash,
			target,
			reasons,
			warnings,
		}): PlannedRow => {
			const values: Record<string, unknown> = {};
			const read: Record<string, unknown> = {};
			const seriesKept: string[] = [];
			const refusals: Record<string, string> = {};
			const row = fileRow.row;
			const own: Lean[] = [];
			leans.push(own);
			if (reasons.length > 0) {
				return {
					row,
					name,
					fileName,
					clash,
					state: "left",
					target,
					values,
					read,
					reasons,
					warnings,
					seriesKept,
					refusals,
				};
			}
			const refused = new Set<string>();
			for (const { header, field: each, index } of fields) {
				const cell = readCell(
					each,
					fileRow.cells[index] ?? "",
					file.delimiter,
					isExpressionField(description.url_token, each.name),
				);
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
				const current = target?.body[each.name];
				const unchanged =
					target !== undefined && isSet(target.body, each.name)
						? sameValue(value, current)
						: sameValue(value, each.default) &&
							(target !== undefined || each.required !== true);
				const problem =
					!unchanged && typeof value === "string"
						? fieldProblem?.(each.name, value)
						: undefined;
				if (problem !== undefined) {
					reasons.push({ kind: "invalid", header, field: each.name });
					refusals[each.name] = problem;
					refused.add(each.name);
					continue;
				}
				read[each.name] = value;
				if (unchanged) continue;
				values[each.name] = value;
				const allowed =
					typeof value === "string"
						? allowedFor(description, references, each)
						: undefined;
				if (
					allowed === undefined ||
					allowed.names.some((known) => known.has(value as string))
				) {
					continue;
				}
				const reason: Reason = {
					kind: "reference",
					header,
					field: each.name,
					types: allowed.types,
				};
				if (allowed.ownType && created.has(value as string)) {
					own.push({
						name: value as string,
						reason,
						required: allowed.required,
					});
				} else if (allowed.required) {
					reasons.push(reason);
					refused.add(each.name);
				} else {
					warnings.push(reason);
				}
			}
			for (const each of typed) {
				const sibling = each.references?.type_from_field;
				if (sibling == null || each.references?.strength == null) continue;
				const retyped = values[sibling] !== undefined;
				const value =
					values[each.name] ??
					(retyped ? (read[each.name] ?? target?.body[each.name]) : undefined);
				if (typeof value !== "string" || value === "") continue;
				const named = read[sibling] ?? target?.body[sibling];
				if (typeof named !== "string" || named.trim() === "") continue;
				const type = typeNamed(named);
				const known =
					type === undefined ? undefined : references.components.get(type);
				if (known?.has(value)) continue;
				if (
					type !== undefined &&
					each.references?.also_catalogue &&
					references.standard.get(type)?.has(value)
				) {
					continue;
				}
				const reason: Reason = {
					kind: "reference",
					header: headerOfField.get(each.name) ?? each.name,
					field: each.name,
					types: [type ?? named.trim()],
				};
				const strong = each.references?.strength === "required";
				if (type === description.component_type && created.has(value)) {
					own.push({ name: value, reason, required: strong });
				} else if (strong) {
					reasons.push(reason);
					refused.add(each.name);
				} else {
					warnings.push(reason);
				}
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
				fileName,
				clash,
				state,
				target,
				values: state === "left" ? {} : values,
				read,
				reasons,
				warnings,
				seriesKept,
				refusals,
			};
		},
	);
	dropStrandedLeans(planned, leans);
	const inFile = new Set(names.map(key));
	return {
		rows: planned,
		fields: fields.map(({ field }) => field),
		nameHeader,
		columns: file.headers.length,
		ignored: mapped.ignored,
		missing: [...live.keys()].filter((name) => !inFile.has(name)).length,
	};
}
