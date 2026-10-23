import { readValue } from "#/features/series/csv";
import { formatCount, plural } from "#/lib/format-number";
import { unguardFormula } from "#/lib/formula-guard";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { type DraftRow, sameValue } from "../draft/draft";
import { isSeriesCapable, type TypeSeries } from "../grid/grid-fields";
import {
	nameProblem,
	namesInUse,
	nextFreeName,
	type Parsed,
	parseValue,
	takesNonFinite,
} from "../grid/values";
import { singular } from "../type-label";
import { type Column, listed, mapColumns } from "./map-columns";
import type { ComponentFile, FileRow } from "./read-components";

export type ExistingChoice = "update" | "skip" | "rename";

export type RowState = "new" | "changed" | "unchanged" | "skipped" | "refused";

/** Null clears the field. A curve is an object of breakpoints to values. */
export type ImportValue =
	| string
	| number
	| boolean
	| null
	| Readonly<Record<string, number>>;

export interface PlannedRow {
	row: number;
	label: string;
	/** The name the row lands under, which differs from `fileName` only under Rename. */
	name: string;
	fileName: string;
	state: RowState;
	/** The saved component or draft create the row lands on; undefined for a new one. */
	target: DraftRow | undefined;
	/** Only what the row changes, by attribute; empty unless new or changed. */
	values: Readonly<Record<string, ImportValue>>;
	/** Each whole series the row writes, by attribute; they go to the series draft. */
	series: Readonly<Record<string, readonly ExtendedFloat[]>>;
	problems: string[];
	warnings: string[];
}

export interface ImportPlan {
	rows: PlannedRow[];
	warnings: string[];
}

/**
 * By component type, the names a reference may take: its components as the draft
 * leaves them, and the standard types the framework ships for it. A reference to a
 * type in neither map is not checked.
 */
export interface ReferenceNames {
	components: ReadonlyMap<string, ReadonlySet<string>>;
	standard: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface ImportTarget {
	description: ComponentTypeDescription;
	/** The type's rows with the draft laid over them, as `overlayRows` gives them. */
	rows: readonly DraftRow[];
	series: TypeSeries;
	/** How many timesteps the network has, which a series array must match. */
	timesteps: number;
	references: ReferenceNames;
	/** Why no series array can go into the series draft; each is then left out with it. */
	seriesRefusal?: string;
}

const TRUE = new Set(["true", "1", "yes"]);

const FALSE = new Set(["false", "0", "no"]);

const EXPORT_LABEL = /^(series · \S+|curve · \d+ points?)$/;

const NON_FINITE = ["Infinity", "-Infinity", "NaN"];

const FLAT_SERIES =
	"A flat list gives each name one value. Write a series as a list for each name: [[…], […]].";

// The x coordinates a curve's keys may be written as, as the server reads them.
const BREAKPOINT = /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$/;

type Cell = { skip: true } | Parsed | { series: ExtendedFloat[] };

const SKIP: Cell = { skip: true };

function numberError(field: FieldDescription): { error: string } {
	return {
		error: takesNonFinite(field)
			? "Enter a number, Infinity, -Infinity or NaN."
			: "Enter a number.",
	};
}

function readCsvCell(
	field: FieldDescription,
	cell: string,
	text: string,
	delimiter: string,
): Parsed {
	switch (field.value_type) {
		case "bool": {
			const lower = text.toLowerCase();
			return TRUE.has(lower)
				? { value: true }
				: FALSE.has(lower)
					? { value: false }
					: { error: "Enter true or false." };
		}
		case "float": {
			const value = readValue(text, delimiter);
			if (typeof value === "number") {
				return { value };
			}
			if (value !== undefined) {
				return takesNonFinite(field) ? { value } : numberError(field);
			}
			return parseValue(field, text);
		}
		case "int":
			return parseValue(field, text);
		default:
			return { value: unguardFormula(cell) };
	}
}

function checkJsonValue(field: FieldDescription, value: unknown): Parsed {
	switch (field.value_type) {
		case "bool":
			return typeof value === "boolean"
				? { value }
				: { error: "Enter true or false." };
		case "int":
			return Number.isInteger(value)
				? { value }
				: { error: "Enter a whole number." };
		case "float":
			return (typeof value === "number" && Number.isFinite(value)) ||
				(typeof value === "string" &&
					takesNonFinite(field) &&
					NON_FINITE.includes(value))
				? { value }
				: numberError(field);
		default:
			return typeof value === "string" ? { value } : { error: "Enter text." };
	}
}

const isSetValue = (value: unknown) => value !== undefined && value !== null;

const isSeriesValue = (value: unknown) =>
	(typeof value === "number" && Number.isFinite(value)) ||
	(typeof value === "string" && NON_FINITE.includes(value));

function readSeriesArray(
	field: FieldDescription,
	raw: readonly unknown[],
	timesteps: number,
): Cell {
	if (!isSeriesCapable(field)) {
		return { error: "This field takes no series." };
	}
	if (raw.length !== timesteps) {
		return {
			error: `The series has ${plural(raw.length, "value")}; the network has ${plural(timesteps, "timestep")}.`,
		};
	}
	const bad = raw.findIndex((value) => !isSeriesValue(value));
	return bad === -1
		? { series: raw as ExtendedFloat[] }
		: {
				error: `Value ${formatCount(bad + 1)} of the series is not a number.`,
			};
}

function readCurve(field: FieldDescription, raw: object): Cell {
	if (field.curve === null) {
		return { error: "This field takes no curve." };
	}
	const points = Object.entries(raw);
	if (points.length < 2) {
		return { error: "A curve needs at least two points." };
	}
	const xs = new Set<number>();
	for (const [x, y] of points) {
		if (!BREAKPOINT.test(x)) {
			return { error: `The curve's point ${x} is not a number.` };
		}
		if (xs.has(Number(x))) {
			return { error: `The curve gives the point ${x} twice.` };
		}
		xs.add(Number(x));
		if (typeof y !== "number" || !Number.isFinite(y)) {
			return { error: `The curve's value at ${x} is not a number.` };
		}
	}
	const ys = points.map(([, y]) => y as number);
	if (field.curve.one_sign && ys.some((y) => y > 0) && ys.some((y) => y < 0)) {
		return { error: "The curve's values cross zero." };
	}
	return { value: raw as Record<string, number> };
}

// The server writes a curve's x as a float, so `"1"` comes back as `"1.0"`.
function sameCurve(raw: unknown, current: unknown): boolean {
	const points = (value: unknown) =>
		typeof value === "object" && value !== null && !Array.isArray(value)
			? new Map(Object.entries(value).map(([x, y]) => [Number(x), y]))
			: undefined;
	const read = points(raw);
	const held = points(current);
	return (
		read !== undefined &&
		held !== undefined &&
		read.size === held.size &&
		[...read].every(([x, y]) => held.get(x) === y)
	);
}

function readCell(
	file: ComponentFile,
	field: FieldDescription,
	raw: unknown,
	current: unknown,
	timesteps: number,
): Cell {
	if (file.format === "csv") {
		const cell = String(raw);
		const text = unguardFormula(cell.trim());
		if (text === "" || EXPORT_LABEL.test(text)) {
			return SKIP;
		}
		if (field.curve !== null && text.startsWith("{")) {
			return { error: "A curve is read only from a JSON file." };
		}
		if (isSeriesCapable(field) && text.startsWith("[")) {
			return { error: "A series is read only from a JSON file." };
		}
		return readCsvCell(field, cell, text, file.delimiter);
	}
	if (sameValue(raw, current) || (raw === null && !isSetValue(current))) {
		return SKIP;
	}
	if (raw === null) {
		return { value: null };
	}
	if (Array.isArray(raw)) {
		return readSeriesArray(field, raw, timesteps);
	}
	if (sameCurve(raw, current)) {
		return SKIP;
	}
	return typeof raw === "object"
		? readCurve(field, raw)
		: checkJsonValue(field, raw);
}

function nameOf(raw: unknown): { name: string; warning?: string } {
	if (typeof raw !== "string") {
		return { name: raw === undefined || raw === null ? "" : String(raw) };
	}
	const name = unguardFormula(raw.trim());
	return raw.trim() === raw || name === ""
		? { name }
		: { name, warning: `The name "${raw}" is saved as "${name}".` };
}

const NAMED = 5;

function rowsWord(rows: readonly string[]): string {
	const named = rows.slice(0, NAMED);
	const more = rows.length - named.length;
	return `Rows ${listed(more > 0 ? [...named, `${more} more`] : named)}`;
}

interface Lookups {
	live: Map<string, DraftRow>;
	deleted: Map<string, DraftRow>;
	givenUp: Map<string, DraftRow>;
}

function lookups(rows: readonly DraftRow[]): Lookups {
	const live = new Map<string, DraftRow>();
	const deleted = new Map<string, DraftRow>();
	const givenUp = new Map<string, DraftRow>();
	for (const row of rows) {
		if (row.status === "deleted") {
			deleted.set(row.body.name, row);
			continue;
		}
		live.set(row.body.name, row);
		if (row.key !== row.body.name) {
			givenUp.set(row.key, row);
		}
	}
	return { live, deleted, givenUp };
}

interface Landing {
	name: string;
	target: DraftRow | undefined;
	skipped: boolean;
	problem?: string;
}

function land(
	name: string,
	{ live, deleted, givenUp }: Lookups,
	choice: ExistingChoice,
	taken: Set<string>,
): Landing {
	if (deleted.has(name)) {
		return {
			name,
			target: undefined,
			skipped: false,
			problem: `${name} is deleted in your draft.`,
		};
	}
	const existing = live.get(name);
	const renamed = givenUp.get(name);
	if (existing === undefined && renamed === undefined) {
		return { name, target: undefined, skipped: false };
	}
	if (choice === "skip") {
		return { name, target: existing, skipped: true };
	}
	if (choice === "rename") {
		const free = nextFreeName(name, taken);
		taken.add(free);
		return { name: free, target: undefined, skipped: false };
	}
	return existing !== undefined
		? { name, target: existing, skipped: false }
		: {
				name,
				target: undefined,
				skipped: false,
				problem: `Your draft renames ${name} to ${renamed?.body.name}.`,
			};
}

interface Allowed {
	names: ReadonlySet<string>[];
	/** Whether a component the file creates may be named, as the reference reaches this type. */
	ownType: boolean;
	label: string;
	required: boolean;
}

/** A reference met only by a component the file itself creates. */
interface Lean {
	name: string;
	message: string;
	required: boolean;
}

interface PlanContext {
	file: ComponentFile;
	description: ComponentTypeDescription;
	series: TypeSeries;
	timesteps: number;
	references: ReferenceNames;
	seriesRefusal: string | undefined;
	allowed: Map<string, Allowed | undefined>;
	fields: [string, FieldDescription][];
	required: FieldDescription[];
	typeHeader: string | undefined;
}

function allowedFor(
	{ description, references, allowed }: PlanContext,
	field: FieldDescription,
): Allowed | undefined {
	if (allowed.has(field.name)) {
		return allowed.get(field.name);
	}
	const reference = field.references;
	const strength = reference?.strength ?? null;
	const types =
		reference?.kind === "component" ? reference.component_types : [];
	const names = types.map((type) => references.components.get(type));
	const standard = reference?.also_catalogue
		? types.map((type) => references.standard.get(type))
		: [];
	const known = [...names, ...standard];
	const found =
		strength === null || types.length === 0 || known.includes(undefined)
			? undefined
			: {
					names: known.filter((set) => set !== undefined),
					ownType: types.includes(description.component_type),
					label: types.map(singular).join(" or "),
					required: strength === "required",
				};
	allowed.set(field.name, found);
	return found;
}

interface PlannedValues {
	values: Record<string, ImportValue>;
	series: Record<string, ExtendedFloat[]>;
	leans: Lean[];
}

function planValues(
	context: PlanContext,
	{ cells, columnar }: FileRow,
	target: DraftRow | undefined,
	created: ReadonlySet<string>,
	problems: string[],
	warnings: string[],
): PlannedValues {
	const {
		file,
		series: held,
		timesteps,
		fields,
		required,
		seriesRefusal,
	} = context;
	const values: Record<string, ImportValue> = {};
	const series: Record<string, ExtendedFloat[]> = {};
	const leans: Lean[] = [];
	const refused = new Set<string>();
	for (const [header, field] of fields) {
		const raw = cells.get(header);
		if (raw === undefined) {
			continue;
		}
		if (
			columnar?.perName.has(header) &&
			columnar.names === timesteps &&
			isSeriesCapable(field) &&
			!Array.isArray(raw)
		) {
			problems.push(`${header}: ${FLAT_SERIES}`);
			refused.add(field.name);
			continue;
		}
		const current = target?.body[field.name];
		const cell = readCell(file, field, raw, current, timesteps);
		if ("skip" in cell) {
			continue;
		}
		if ("series" in cell) {
			if (seriesRefusal === undefined) {
				series[field.name] = cell.series;
			} else {
				warnings.push(`${header}: ${seriesRefusal}`);
			}
			continue;
		}
		if (
			!Array.isArray(raw) &&
			target !== undefined &&
			held[field.name]?.[target.key] !== undefined
		) {
			warnings.push(`${field.name} holds a series; left as it is.`);
			continue;
		}
		if ("error" in cell) {
			problems.push(`${header}: ${cell.error}`);
			refused.add(field.name);
			continue;
		}
		const value = cell.value as ImportValue;
		if (value === null && field.required === true) {
			problems.push(`${field.display_name} is required.`);
			refused.add(field.name);
			continue;
		}
		const unchanged = isSetValue(current)
			? sameValue(value, current)
			: value === null ||
				(sameValue(value, field.default) &&
					(target !== undefined || field.required !== true));
		if (unchanged) {
			continue;
		}
		values[field.name] = value;
		const allowed =
			typeof value === "string" && value !== ""
				? allowedFor(context, field)
				: undefined;
		if (
			allowed === undefined ||
			allowed.names.some((names) => names.has(value as string))
		) {
			continue;
		}
		const lean = {
			name: value as string,
			message: allowed.required
				? `${header}: No ${allowed.label} named ${value}.`
				: `${header}: No ${allowed.label} named ${value} — saving will warn, not refuse.`,
			required: allowed.required,
		};
		if (allowed.ownType && created.has(lean.name)) {
			leans.push(lean);
		} else if (lean.required) {
			problems.push(lean.message);
			refused.add(field.name);
		} else {
			warnings.push(lean.message);
		}
	}
	if (target === undefined) {
		for (const field of required) {
			if (
				values[field.name] === undefined &&
				series[field.name] === undefined &&
				!refused.has(field.name)
			) {
				problems.push(`${field.display_name} is required.`);
			}
		}
	}
	return { values, series, leans };
}

// A reference to a name the file creates holds only while that row is still new, and
// refusing one row can strand another that named it.
function dropStrandedLeans(planned: PlannedRow[], leans: Lean[][]) {
	let stranded = true;
	while (stranded) {
		stranded = false;
		const created = new Set(
			planned.filter((row) => row.state === "new").map((row) => row.name),
		);
		for (const [index, row] of planned.entries()) {
			const rowLeans = leans[index] ?? [];
			const lost = rowLeans.filter((lean) => !created.has(lean.name));
			if (row.state === "refused" || lost.length === 0) {
				continue;
			}
			leans[index] = rowLeans.filter((lean) => created.has(lean.name));
			for (const lean of lost) {
				(lean.required ? row.problems : row.warnings).push(lean.message);
			}
			if (lost.some((lean) => lean.required)) {
				planned[index] = { ...row, state: "refused", values: {}, series: {} };
				stranded = true;
			}
		}
	}
}

function typeProblem(
	{ description, typeHeader }: PlanContext,
	{ cells }: FileRow,
): string | undefined {
	const raw = typeHeader === undefined ? undefined : cells.get(typeHeader);
	const named =
		raw === undefined || raw === null ? "" : unguardFormula(String(raw).trim());
	return named === "" || named === description.component_type
		? undefined
		: `component_type is ${named}, not ${description.component_type}.`;
}

/**
 * Plans each file row against the type's rows as the draft leaves them: what it
 * creates or changes, or why it is refused. A reference may name a component the
 * file creates.
 */
export function planImport(
	file: ComponentFile,
	{
		description,
		rows,
		series,
		timesteps,
		references,
		seriesRefusal,
	}: ImportTarget,
	choice: ExistingChoice,
): ImportPlan | { problem: string } {
	const mapped = mapColumns(description, file.headers, {
		rows: rows.map(({ body }) => body),
		series,
	});
	if ("problem" in mapped) {
		return mapped;
	}
	const roles = [...mapped.columns];
	const header = (role: Column["role"]) =>
		roles.find(([, column]) => column.role === role)?.[0];
	const nameHeader = header("name") ?? "name";
	const context: PlanContext = {
		file,
		description,
		series,
		timesteps,
		references,
		seriesRefusal,
		allowed: new Map(),
		fields: roles.flatMap(([text, column]) =>
			column.role === "field" ? [[text, column.field]] : [],
		),
		required: description.fields.filter(
			(field) => field.required === true && !field.is_output,
		),
		typeHeader: header("type"),
	};
	const names = file.rows.map((row) => nameOf(row.cells.get(nameHeader)));
	const rowsByName = new Map<string, string[]>();
	for (const [index, { name }] of names.entries()) {
		const sharing = rowsByName.get(name) ?? [];
		sharing.push(file.rows[index]?.label ?? "");
		rowsByName.set(name, sharing);
	}
	const shared = new Map(
		[...rowsByName]
			.filter(([, sharing]) => sharing.length > 1)
			.map(([name, sharing]) => [
				name,
				`${rowsWord(sharing)} share the name ${name}.`,
			]),
	);
	const found = lookups(rows);
	const taken = namesInUse(rows);
	for (const name of rowsByName.keys()) {
		taken.add(name);
	}
	const landed = file.rows.map((fileRow, index) => {
		const { name: fileName, warning } = names[index] ?? { name: "" };
		const problems: string[] = [];
		const warnings = warning === undefined ? [] : [warning];
		const invalid = nameProblem(fileName, fileName, new Set());
		const sharing = shared.get(fileName);
		if (invalid !== undefined) {
			problems.push(invalid);
		} else if (sharing !== undefined) {
			problems.push(sharing);
		}
		const typed = typeProblem(context, fileRow);
		if (typed !== undefined) {
			problems.push(typed);
		}
		const landing: Landing =
			problems.length > 0
				? { name: fileName, target: undefined, skipped: false }
				: land(fileName, found, choice, taken);
		if (landing.problem !== undefined) {
			problems.push(landing.problem);
		}
		return { fileRow, fileName, landing, problems, warnings };
	});
	const created = new Set(
		landed
			.filter(
				({ landing, problems }) =>
					problems.length === 0 &&
					!landing.skipped &&
					landing.target === undefined,
			)
			.map(({ landing }) => landing.name),
	);
	const leans: Lean[][] = [];
	const planned = landed.map(
		({ fileRow, fileName, landing, problems, warnings }): PlannedRow => {
			const {
				values,
				series,
				leans: rowLeans,
			} = landing.skipped || problems.length > 0
				? { values: {}, series: {}, leans: [] }
				: planValues(
						context,
						fileRow,
						landing.target,
						created,
						problems,
						warnings,
					);
			leans.push(rowLeans);
			const state: RowState =
				problems.length > 0
					? "refused"
					: landing.skipped
						? "skipped"
						: landing.target === undefined
							? "new"
							: Object.keys(values).length + Object.keys(series).length > 0
								? "changed"
								: "unchanged";
			return {
				row: fileRow.row,
				label: fileRow.label,
				name: landing.name,
				fileName,
				state,
				target: landing.target,
				values: state === "refused" ? {} : values,
				series: state === "refused" ? {} : series,
				problems,
				warnings,
			};
		},
	);
	dropStrandedLeans(planned, leans);
	return { rows: planned, warnings: mapped.warnings };
}
