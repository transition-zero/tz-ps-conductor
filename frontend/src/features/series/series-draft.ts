import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { readValue } from "./csv";

// url token -> attribute -> component -> timestep index -> the text typed into it.
// The text, not a value, so a cell that does not read as one is kept and shown.
export type SeriesCells = Record<string, string>;
export type SeriesChanges = Record<
	string,
	Record<string, Record<string, SeriesCells>>
>;

export interface SeriesDraft {
	baseVersion: string;
	changes: SeriesChanges;
}

export interface CellEdit {
	component: string;
	index: number;
	text: string;
}

export interface ChangedSeries {
	type: string;
	attribute: string;
	component: string;
	cells: SeriesCells;
}

export function withEdits(
	draft: SeriesDraft | undefined,
	baseVersion: string,
	type: string,
	attribute: string,
	edits: readonly CellEdit[],
): SeriesDraft {
	const changes = structuredClone(draft?.changes ?? {});
	const attributes = changes[type] ?? {};
	const columns = attributes[attribute] ?? {};
	for (const { component, index, text } of edits) {
		columns[component] = { ...columns[component], [index]: text.trim() };
	}
	attributes[attribute] = columns;
	changes[type] = attributes;
	return { baseVersion: draft?.baseVersion ?? baseVersion, changes };
}

export function changedSeries(draft: SeriesDraft | undefined): ChangedSeries[] {
	return Object.entries(draft?.changes ?? {}).flatMap(([type, attributes]) =>
		Object.entries(attributes).flatMap(([attribute, components]) =>
			Object.entries(components)
				.filter(([, cells]) => Object.keys(cells).length > 0)
				.map(([component, cells]) => ({ type, attribute, component, cells })),
		),
	);
}

function isExtendedFloat(value: unknown): value is ExtendedFloat {
	return (
		typeof value === "number" ||
		value === "NaN" ||
		value === "Infinity" ||
		value === "-Infinity"
	);
}

// What a component's attribute holds at every timestep while it has no series.
export function fallbackOf(
	field: FieldDescription,
	value: unknown,
): ExtendedFloat | undefined {
	if (value !== undefined && value !== null) {
		return isExtendedFloat(value) ? value : undefined;
	}
	return isExtendedFloat(field.default) ? field.default : undefined;
}

// The series as it will be saved; undefined where a timestep has no value.
export function editedSeries(
	held: readonly ExtendedFloat[] | undefined,
	length: number,
	fallback: ExtendedFloat | undefined,
	cells: SeriesCells,
): (ExtendedFloat | undefined)[] {
	const values = Array.from(
		{ length },
		(_, index) => held?.[index] ?? fallback,
	);
	for (const [index, text] of Object.entries(cells)) {
		values[Number(index)] = readValue(text);
	}
	return values;
}

export function isSeriesDraft(value: unknown): value is SeriesDraft {
	const isRecord = (item: unknown): item is Record<string, unknown> =>
		typeof item === "object" && item !== null && !Array.isArray(item);
	const nested = (item: unknown, depth: number): boolean =>
		depth === 0
			? typeof item === "string"
			: isRecord(item) &&
				Object.values(item).every((inner) => nested(inner, depth - 1));
	return (
		isRecord(value) &&
		typeof value.baseVersion === "string" &&
		nested(value.changes, 4)
	);
}
