import { readValue } from "#/features/series/csv";
import { unguardFormula } from "#/lib/formula-guard";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { type DraftRow, sameValue } from "../draft/draft";
import type { TypeSeries } from "../grid/grid-fields";
import {
	nameProblem,
	namesInUse,
	nextFreeName,
	type Parsed,
	parseValue,
	takesNonFinite,
} from "../grid/values";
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
	/** The name the row lands under, which differs from `fileName` only under Rename. */
	name: string;
	fileName: string;
	state: RowState;
	/** The saved component or draft create the row lands on; undefined for a new one. */
	target: DraftRow | undefined;
	/** Only what the row changes, by attribute; empty unless new or changed. */
	values: Readonly<Record<string, ImportValue>>;
	problems: string[];
	warnings: string[];
}

export interface ImportPlan {
	rows: PlannedRow[];
	warnings: string[];
}

export interface ImportTarget {
	description: ComponentTypeDescription;
	/** The type's rows with the draft laid over them, as `overlayRows` gives them. */
	rows: readonly DraftRow[];
	series: TypeSeries;
}

const TRUE = new Set(["true", "1", "yes"]);

const FALSE = new Set(["false", "0", "no"]);

const EXPORT_LABEL = /^(series · \S+|curve · \d+ points?)$/;

const NOT_READ = "a curve or series is not read from a file.";

const NON_FINITE = ["Infinity", "-Infinity", "NaN"];

type Cell = { skip: true } | Parsed;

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
			return { value: text };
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

function readCell(
	file: ComponentFile,
	field: FieldDescription,
	raw: unknown,
	current: unknown,
): Cell {
	if (file.format === "csv") {
		const text = unguardFormula(String(raw).trim());
		return text === "" || EXPORT_LABEL.test(text)
			? SKIP
			: readCsvCell(field, text, file.delimiter);
	}
	if (sameValue(raw, current) || (raw === null && !isSetValue(current))) {
		return SKIP;
	}
	if (raw === null) {
		return { value: null };
	}
	return typeof raw === "object"
		? { error: NOT_READ }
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

function rowsWord(rows: readonly number[]): string {
	const named = rows.slice(0, NAMED).map(String);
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

interface PlanContext {
	file: ComponentFile;
	description: ComponentTypeDescription;
	series: TypeSeries;
	fields: [string, FieldDescription][];
	required: FieldDescription[];
	typeHeader: string | undefined;
}

function planValues(
	{ file, series, fields, required }: PlanContext,
	{ cells }: FileRow,
	target: DraftRow | undefined,
	problems: string[],
	warnings: string[],
): Record<string, ImportValue> {
	const values: Record<string, ImportValue> = {};
	const refused = new Set<string>();
	for (const [header, field] of fields) {
		const raw = cells.get(header);
		if (raw === undefined) {
			continue;
		}
		const current = target?.body[field.name];
		const cell = readCell(file, field, raw, current);
		if ("skip" in cell) {
			continue;
		}
		if (
			target !== undefined &&
			series[field.name]?.[target.key] !== undefined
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
		if (!unchanged) {
			values[field.name] = value;
		}
	}
	if (target === undefined) {
		for (const field of required) {
			if (values[field.name] === undefined && !refused.has(field.name)) {
				problems.push(`${field.display_name} is required.`);
			}
		}
	}
	return values;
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
 * creates or changes, or why it is refused. Nothing is checked against other types.
 */
export function planImport(
	file: ComponentFile,
	{ description, rows, series }: ImportTarget,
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
		fields: roles.flatMap(([text, column]) =>
			column.role === "field" ? [[text, column.field]] : [],
		),
		required: description.fields.filter(
			(field) => field.required === true && !field.is_output,
		),
		typeHeader: header("type"),
	};
	const names = file.rows.map((row) => nameOf(row.cells.get(nameHeader)));
	const rowsByName = new Map<string, number[]>();
	for (const [index, { name }] of names.entries()) {
		const sharing = rowsByName.get(name) ?? [];
		sharing.push(file.rows[index]?.row ?? 0);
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
	const planned = file.rows.map((fileRow, index): PlannedRow => {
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
		const landing =
			problems.length > 0
				? { name: fileName, target: undefined, skipped: false }
				: land(fileName, found, choice, taken);
		if (landing.problem !== undefined) {
			problems.push(landing.problem);
		}
		const values =
			landing.skipped || problems.length > 0
				? {}
				: planValues(context, fileRow, landing.target, problems, warnings);
		const state: RowState =
			problems.length > 0
				? "refused"
				: landing.skipped
					? "skipped"
					: landing.target === undefined
						? "new"
						: Object.keys(values).length > 0
							? "changed"
							: "unchanged";
		return {
			row: fileRow.row,
			name: landing.name,
			fileName,
			state,
			target: landing.target,
			values: state === "refused" ? {} : values,
			problems,
			warnings,
		};
	});
	return { rows: planned, warnings: mapped.warnings };
}
