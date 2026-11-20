// url token -> attribute -> component -> timestep index -> the text typed into it.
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

export interface AxisFingerprint {
	count: number;
	first: string;
	last: string;
}

export interface SeriesDraft {
	baseVersion: string;
	baseAxis?: AxisFingerprint;
	changes: SeriesChanges;
	values?: SeriesValues;
	baseNames?: BaseNames;
}

export interface ChangedSeries {
	type: string;
	attribute: string;
	component: string;
	cells: SeriesCells;
	values?: Float64Array;
}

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
