import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { readValue } from "./csv";

// url token -> attribute -> component -> timestep index -> the text typed into it.
// A value's text as `String` writes it; a cell that does not read as a value keeps
// the text typed, so it can be shown and fixed.
export type SeriesCells = Record<string, string>;
export type SeriesChanges = Record<
	string,
	Record<string, Record<string, SeriesCells>>
>;

// url token -> attribute -> component -> a whole series, under the text cells. Never
// cloned: an edit to the cells leaves it shared with every Undo snapshot.
export type SeriesValues = Record<
	string,
	Record<string, Record<string, Float64Array>>
>;

// url token -> the draft's key -> the component's name at the draft's base, for a
// component a save renamed while the series stayed on that base.
export type BaseNames = Record<string, Record<string, string>>;

// Cells are kept by index, so where the base version cannot be read, they replay only
// onto an axis with the same fingerprint. Absent on a draft stored before it was kept.
export interface AxisFingerprint {
	count: number;
	first: string;
	last: string;
}

export const axisFingerprint = (
	labels: readonly string[],
): AxisFingerprint => ({
	count: labels.length,
	first: labels[0] ?? "",
	last: labels.at(-1) ?? "",
});

export const sameAxis = (a: AxisFingerprint, b: AxisFingerprint) =>
	a.count === b.count && a.first === b.first && a.last === b.last;

export interface SeriesBase {
	version: string;
	axis: AxisFingerprint;
}

export interface SeriesDraft {
	baseVersion: string;
	baseAxis?: AxisFingerprint;
	changes: SeriesChanges;
	values?: SeriesValues;
	baseNames?: BaseNames;
}

const startedOn = (base: SeriesBase): SeriesDraft => ({
	baseVersion: base.version,
	baseAxis: base.axis,
	changes: {},
});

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
	values?: Float64Array;
}

export interface BadCell {
	component: string;
	index: number;
	text: string;
}

const NO_CELLS: SeriesCells = {};

// Copies only the series the edits change; every other series stays the same object.
export function withEdits(
	draft: SeriesDraft | undefined,
	base: SeriesBase,
	type: string,
	attribute: string,
	edits: readonly CellEdit[],
): SeriesDraft {
	const started = draft ?? startedOn(base);
	const changes = started.changes;
	const columns = { ...changes[type]?.[attribute] };
	const copied = new Set<string>();
	for (const { component, index, text } of edits) {
		if (!copied.has(component)) {
			copied.add(component);
			columns[component] = { ...(columns[component] ?? NO_CELLS) };
		}
		const value = readValue(text);
		(columns[component] as SeriesCells)[index] =
			value === undefined ? text.trim() : String(value);
	}
	return {
		...started,
		changes: {
			...changes,
			[type]: { ...changes[type], [attribute]: columns },
		},
	};
}

function without<T>(
	byType: Record<string, Record<string, Record<string, T>>>,
	type: string,
	attribute: string,
	component: string,
): Record<string, Record<string, Record<string, T>>> {
	const columns = byType[type]?.[attribute];
	if (columns === undefined || !(component in columns)) {
		return byType;
	}
	const { [component]: _, ...kept } = columns;
	const { [attribute]: __, ...attributes } = byType[type] ?? {};
	const { [type]: ___, ...types } = byType;
	if (Object.keys(kept).length > 0) {
		attributes[attribute] = kept;
	}
	if (Object.keys(attributes).length > 0) {
		types[type] = attributes;
	}
	return types;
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
	const values =
		draft.values && without(draft.values, type, attribute, component);
	return {
		...draft,
		changes: without(draft.changes, type, attribute, component),
		...(values === undefined ? {} : { values }),
	};
}

// A whole series replaces the series' text cells.
export function withValues(
	draft: SeriesDraft | undefined,
	base: SeriesBase,
	{ type, attribute, component }: Omit<ChangedSeries, "cells" | "values">,
	values: readonly ExtendedFloat[],
): SeriesDraft {
	const kept =
		withoutSeries(draft, type, attribute, component) ?? startedOn(base);
	const held = kept.values ?? {};
	return {
		...kept,
		values: {
			...held,
			[type]: {
				...held[type],
				[attribute]: {
					...held[type]?.[attribute],
					[component]: Float64Array.from(values, Number),
				},
			},
		},
	};
}

export const extendedFloat = (value: number): ExtendedFloat =>
	Number.isFinite(value)
		? value
		: Number.isNaN(value)
			? "NaN"
			: value > 0
				? "Infinity"
				: "-Infinity";

export function changedSeries(draft: SeriesDraft | undefined): ChangedSeries[] {
	const found = new Map<string, ChangedSeries>();
	for (const [type, attributes] of Object.entries(draft?.changes ?? {})) {
		for (const [attribute, components] of Object.entries(attributes)) {
			for (const [component, cells] of Object.entries(components)) {
				if (Object.keys(cells).length > 0) {
					found.set(JSON.stringify([type, attribute, component]), {
						type,
						attribute,
						component,
						cells,
					});
				}
			}
		}
	}
	for (const [type, attributes] of Object.entries(draft?.values ?? {})) {
		for (const [attribute, components] of Object.entries(attributes)) {
			for (const [component, values] of Object.entries(components)) {
				const id = JSON.stringify([type, attribute, component]);
				found.set(id, {
					...(found.get(id) ?? { type, attribute, component, cells: {} }),
					values,
				});
			}
		}
	}
	return [...found.values()];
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

const isRecord = (item: unknown): item is Record<string, unknown> =>
	typeof item === "object" && item !== null && !Array.isArray(item);

function nested(
	item: unknown,
	depth: number,
	leaf: (value: unknown) => boolean,
): boolean {
	return depth === 0
		? leaf(item)
		: isRecord(item) &&
				Object.values(item).every((inner) => nested(inner, depth - 1, leaf));
}

export const isSeriesChanges = (value: unknown): value is SeriesChanges =>
	nested(value, 4, (cell) => typeof cell === "string");

export const isAxisFingerprint = (value: unknown): value is AxisFingerprint =>
	isRecord(value) &&
	typeof value.count === "number" &&
	typeof value.first === "string" &&
	typeof value.last === "string";

export const isBaseNames = (value: unknown): value is BaseNames =>
	nested(value, 2, (name) => typeof name === "string");

export const isSeriesValues = (value: unknown): value is SeriesValues =>
	nested(
		value,
		3,
		// A Float64Array read back from IndexedDB can come from another realm.
		(series) =>
			Object.prototype.toString.call(series) === "[object Float64Array]",
	);

export function isSeriesDraft(value: unknown): value is SeriesDraft {
	return (
		isRecord(value) &&
		typeof value.baseVersion === "string" &&
		(value.baseAxis === undefined || isAxisFingerprint(value.baseAxis)) &&
		isSeriesChanges(value.changes) &&
		(value.values === undefined || isSeriesValues(value.values)) &&
		(value.baseNames === undefined || isBaseNames(value.baseNames))
	);
}
