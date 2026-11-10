import type { ExtendedFloat } from "@tz-ps-composer/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "@tz-ps-composer/sdk/generated/model/fieldDescription";
import { readValue } from "./csv";

// url token -> attribute -> component -> timestep index -> the text typed into it.
// A value's text as `String` writes it; a cell that does not read as a value keeps
// the text typed, so it can be shown and fixed.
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

export interface BadCell {
	component: string;
	index: number;
	text: string;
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
		const value = readValue(text);
		columns[component] = {
			...columns[component],
			[index]: value === undefined ? text.trim() : String(value),
		};
	}
	attributes[attribute] = columns;
	changes[type] = attributes;
	return { baseVersion: draft?.baseVersion ?? baseVersion, changes };
}

export function withoutSeries(
	draft: SeriesDraft | undefined,
	type: string,
	attribute: string,
	component: string,
): SeriesDraft | undefined {
	if (draft === undefined) {
		return undefined;
	}
	const changes = structuredClone(draft.changes);
	const attributes = changes[type];
	if (attributes?.[attribute] !== undefined) {
		delete attributes[attribute][component];
		if (Object.keys(attributes[attribute]).length === 0) {
			delete attributes[attribute];
		}
		if (Object.keys(attributes).length === 0) {
			delete changes[type];
		}
	}
	return { ...draft, changes };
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

// attribute -> component -> timesteps, for each series of `type` the draft holds.
export function draftedSeries(
	draft: SeriesDraft | undefined,
	type: string,
	timesteps: number,
): Record<string, Record<string, number>> {
	const drafted: Record<string, Record<string, number>> = {};
	for (const series of changedSeries(draft)) {
		if (series.type === type) {
			const components = drafted[series.attribute] ?? {};
			components[series.component] = timesteps;
			drafted[series.attribute] = components;
		}
	}
	return drafted;
}

export function badCells(
	columns: Readonly<Record<string, SeriesCells>> | undefined,
): BadCell[] {
	return Object.entries(columns ?? {}).flatMap(([component, cells]) =>
		Object.entries(cells)
			.filter(([, text]) => readValue(text) === undefined)
			.map(([index, text]) => ({ component, index: Number(index), text })),
	);
}

export function invalidCells(draft: SeriesDraft | undefined): number {
	return changedSeries(draft).reduce(
		(count, { cells }) =>
			count +
			Object.values(cells).filter((text) => readValue(text) === undefined)
				.length,
		0,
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
	for (const [key, text] of Object.entries(cells)) {
		const index = Number(key);
		// A cell kept from a longer time axis has no timestep now.
		if (Number.isInteger(index) && index >= 0 && index < length) {
			values[index] = readValue(text);
		}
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
