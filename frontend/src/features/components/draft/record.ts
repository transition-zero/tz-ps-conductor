import {
	type AxisFingerprint,
	type BaseNames,
	type ChangedSeries,
	changedSeries,
	isAxisFingerprint,
	isBaseNames,
	isSeriesChanges,
	isSeriesValues,
	type SeriesCells,
	type SeriesChanges,
	type SeriesDraft,
	type SeriesValues,
} from "#/features/series/series-draft";
import {
	type CreateEntry,
	currentName,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findEntry,
} from "./draft";

// One network's draft: the component entries, and the series edits keyed by each
// component's entry key, so a series follows its component through a rename.
export interface DraftRecord {
	baseVersion: string;
	entries: readonly DraftEntry[];
	series: SeriesChanges;
	values?: SeriesValues;
	// Set only while the series part rests on another version than the components.
	seriesBaseVersion?: string;
	seriesBaseAxis?: AxisFingerprint;
	seriesBaseNames?: BaseNames;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKey(value: unknown): value is Record<string, unknown> & EntryKey {
	return (
		isObject(value) &&
		typeof value.type === "string" &&
		typeof value.name === "string"
	);
}

function isEntry(value: unknown): value is DraftEntry {
	if (!isKey(value)) {
		return false;
	}
	switch (value.op) {
		case "create":
			return isObject(value.body);
		case "update":
			return isObject(value.patch) && isObject(value.before);
		case "delete":
			return (
				typeof value.cascade === "boolean" &&
				Array.isArray(value.referrers) &&
				value.referrers.every(isKey)
			);
		default:
			return false;
	}
}

export function isDraft(value: unknown): value is Draft {
	return (
		isObject(value) &&
		typeof value.baseVersion === "string" &&
		Array.isArray(value.entries) &&
		value.entries.every(isEntry)
	);
}

export function isDraftRecord(value: unknown): value is DraftRecord {
	return (
		isDraft(value) &&
		isObject(value) &&
		isSeriesChanges(value.series) &&
		(value.values === undefined || isSeriesValues(value.values)) &&
		(value.seriesBaseVersion === undefined ||
			typeof value.seriesBaseVersion === "string") &&
		(value.seriesBaseAxis === undefined ||
			isAxisFingerprint(value.seriesBaseAxis)) &&
		(value.seriesBaseNames === undefined || isBaseNames(value.seriesBaseNames))
	);
}

// Each part's draft stays its own base; a series part on another base than the
// components is kept, flagged by `seriesBaseVersion`.
export function recordOf(
	component: Draft | undefined,
	series: SeriesDraft | undefined,
): DraftRecord | undefined {
	const entries = component?.entries ?? [];
	const seriesBase =
		series !== undefined && changedSeries(series).length > 0
			? series.baseVersion
			: undefined;
	const baseVersion =
		component !== undefined && entries.length > 0
			? component.baseVersion
			: seriesBase;
	if (baseVersion === undefined) {
		return undefined;
	}
	return {
		baseVersion,
		entries,
		series: seriesBase === undefined ? {} : (series?.changes ?? {}),
		...(seriesBase !== undefined && series?.values !== undefined
			? { values: series.values }
			: {}),
		...(seriesBase !== undefined && seriesBase !== baseVersion
			? { seriesBaseVersion: seriesBase }
			: {}),
		...(seriesBase !== undefined && series?.baseAxis !== undefined
			? { seriesBaseAxis: series.baseAxis }
			: {}),
		...(seriesBase !== undefined && series?.baseNames !== undefined
			? { seriesBaseNames: series.baseNames }
			: {}),
	};
}

// The same object for as long as the part is unchanged, so an Undo history can tell
// its own write from another.
const componentViews = new WeakMap<readonly DraftEntry[], Draft>();
const seriesViews = new WeakMap<SeriesChanges, SeriesDraft>();

export function componentPart(
	record: DraftRecord | undefined,
): Draft | undefined {
	if (record === undefined || record.entries.length === 0) {
		return undefined;
	}
	const view = componentViews.get(record.entries);
	if (view?.baseVersion === record.baseVersion) {
		return view;
	}
	const fresh = { baseVersion: record.baseVersion, entries: record.entries };
	componentViews.set(record.entries, fresh);
	return fresh;
}

export function seriesPart(
	record: DraftRecord | undefined,
): SeriesDraft | undefined {
	if (record === undefined) {
		return undefined;
	}
	const baseVersion = record.seriesBaseVersion ?? record.baseVersion;
	const view = seriesViews.get(record.series);
	if (
		view?.baseVersion === baseVersion &&
		view.baseAxis === record.seriesBaseAxis &&
		view.values === record.values &&
		view.baseNames === record.seriesBaseNames
	) {
		return view;
	}
	const fresh: SeriesDraft = {
		baseVersion,
		...(record.seriesBaseAxis === undefined
			? {}
			: { baseAxis: record.seriesBaseAxis }),
		changes: record.series,
		...(record.values === undefined ? {} : { values: record.values }),
		...(record.seriesBaseNames === undefined
			? {}
			: { baseNames: record.seriesBaseNames }),
	};
	if (changedSeries(fresh).length === 0) {
		return undefined;
	}
	seriesViews.set(record.series, fresh);
	return fresh;
}

// Keeps the object a caller wrote as the part read back.
export function rememberParts(
	record: DraftRecord | undefined,
	component: Draft | undefined,
	series: SeriesDraft | undefined,
): void {
	if (record === undefined) {
		return;
	}
	if (
		component !== undefined &&
		component.entries === record.entries &&
		component.baseVersion === record.baseVersion
	) {
		componentViews.set(component.entries, component);
	}
	if (
		series !== undefined &&
		series.changes === record.series &&
		series.baseAxis === record.seriesBaseAxis &&
		series.values === record.values &&
		series.baseNames === record.seriesBaseNames &&
		series.baseVersion === (record.seriesBaseVersion ?? record.baseVersion)
	) {
		seriesViews.set(series.changes, series);
	}
}

const creates = (entries: readonly DraftEntry[]) =>
	entries.filter((entry): entry is CreateEntry => entry.op === "create");

function rekeyed<T>(
	byType: Record<string, Record<string, Record<string, T>>>,
	moves: ReadonlyMap<string, ReadonlyMap<string, string | undefined>>,
): Record<string, Record<string, Record<string, T>>> {
	let result = byType;
	for (const [type, names] of moves) {
		const attributes = byType[type];
		if (attributes === undefined) {
			continue;
		}
		const next: Record<string, Record<string, T>> = {};
		for (const [attribute, components] of Object.entries(attributes)) {
			const moved: Record<string, T> = {};
			for (const [key, value] of Object.entries(components)) {
				const to = names.has(key) ? names.get(key) : key;
				if (to !== undefined) {
					moved[to] = value;
				}
			}
			if (Object.keys(moved).length > 0) {
				next[attribute] = moved;
			}
		}
		result = { ...result, [type]: next };
		if (Object.keys(next).length === 0) {
			delete result[type];
		}
	}
	return result;
}

// A created component's series move with a rename in the draft and leave with its
// create. A rename keeps the create's `body` object (`renameComponent`), which is how
// the renamed entry is told from another create.
export function followCreates(
	before: DraftRecord | undefined,
	after: DraftRecord | undefined,
): DraftRecord | undefined {
	if (before === undefined || after === undefined) {
		return after;
	}
	const kept = creates(after.entries);
	const moves = new Map<string, Map<string, string | undefined>>();
	for (const old of creates(before.entries)) {
		if (
			kept.some((entry) => entry.type === old.type && entry.name === old.name)
		) {
			continue;
		}
		const renamed = kept.find(
			(entry) => entry.type === old.type && entry.body === old.body,
		);
		const names = moves.get(old.type) ?? new Map();
		names.set(old.name, renamed?.name);
		moves.set(old.type, names);
	}
	if (moves.size === 0) {
		return after;
	}
	const series = rekeyed(after.series, moves);
	const values = after.values && rekeyed(after.values, moves);
	if (series === after.series && values === after.values) {
		return after;
	}
	if (
		after.entries.length === 0 &&
		Object.keys(series).length === 0 &&
		Object.keys(values ?? {}).length === 0
	) {
		return undefined;
	}
	return { ...after, series, ...(values === undefined ? {} : { values }) };
}

type ByComponent<T> = Record<string, Record<string, Record<string, T>>>;

// Undefined for a component the draft deletes.
export function savedName(component: Draft, key: EntryKey): string | undefined {
	if (deletedBy(component, key) !== undefined) {
		return undefined;
	}
	const entry = findEntry(component, key);
	return entry === undefined ? key.name : currentName(entry);
}

// What each series is named once the component draft is saved. A deleted component's
// series are left out.
export function afterBatch<T>(
	byType: ByComponent<T>,
	component: Draft | undefined,
): ByComponent<T> {
	if (component === undefined) {
		return byType;
	}
	const moves = new Map<string, Map<string, string | undefined>>();
	for (const [type, attributes] of Object.entries(byType)) {
		for (const key of new Set(
			Object.values(attributes).flatMap((components) =>
				Object.keys(components),
			),
		)) {
			const name = savedName(component, { type, name: key });
			if (name !== key) {
				const names = moves.get(type) ?? new Map();
				names.set(key, name);
				moves.set(type, names);
			}
		}
	}
	return moves.size === 0 ? byType : rekeyed(byType, moves);
}

export function seriesAfterBatch(
	series: SeriesDraft,
	component: Draft | undefined,
): SeriesDraft {
	const changes = afterBatch(series.changes, component);
	const values = series.values && afterBatch(series.values, component);
	return changes === series.changes && values === series.values
		? series
		: {
				baseVersion: series.baseVersion,
				...(series.baseAxis === undefined ? {} : { baseAxis: series.baseAxis }),
				changes,
				...(values === undefined ? {} : { values }),
			};
}

// A series left on its base under the name a save gave its component keeps the name
// it has at that base, where Re-apply reads it.
function afterSentRenames(series: SeriesDraft, sent: Draft): SeriesDraft {
	const names: BaseNames = {};
	const held: ByComponent<unknown>[] = [series.changes, series.values ?? {}];
	for (const byType of held) {
		for (const [type, attributes] of Object.entries(byType)) {
			for (const key of Object.values(attributes).flatMap(Object.keys)) {
				const to = savedName(sent, { type, name: key });
				const was = series.baseNames?.[type]?.[key] ?? key;
				if (to !== undefined && to !== was) {
					names[type] = { ...names[type], [to]: was };
				}
			}
		}
	}
	const { baseNames: _, ...moved } = seriesAfterBatch(series, sent);
	return Object.keys(names).length === 0
		? moved
		: { ...moved, baseNames: names };
}

function unsentCells(cells: SeriesCells, sent: SeriesCells = {}): SeriesCells {
	return Object.fromEntries(
		Object.entries(cells).filter(([index, text]) => sent[index] !== text),
	);
}

function sameArray(
	a: Float64Array | undefined,
	b: Float64Array | undefined,
): boolean {
	return (
		a === b ||
		(a !== undefined &&
			b !== undefined &&
			a.length === b.length &&
			a.every((value, index) => Object.is(value, b[index])))
	);
}

function put<T>(byType: ByComponent<T>, at: ChangedSeries, value: T) {
	const attributes = byType[at.type] ?? {};
	attributes[at.attribute] = {
		...attributes[at.attribute],
		[at.component]: value,
	};
	byType[at.type] = attributes;
}

// What the draft holds that the save of `saved` did not send: an entry, a series cell
// or a whole series another tab changed while the save was in flight, still on the
// base it was drafted on. Compared by value, since a record another tab wrote is read
// back as new objects. A sent cell is kept while the whole series under it is, since
// without it Re-apply would send the array's value there instead. What is kept of a
// component the save renamed moves to its new name, since the old one is gone.
export function withoutSaved(
	current: DraftRecord | undefined,
	saved: DraftRecord,
): DraftRecord | undefined {
	if (current === undefined || current === saved) {
		return undefined;
	}
	const sentEntries = new Set(
		saved.entries.map((entry) => JSON.stringify(entry)),
	);
	const entries = current.entries.filter(
		(entry) => !sentEntries.has(JSON.stringify(entry)),
	);
	const sentUpdates: Draft = {
		baseVersion: current.baseVersion,
		entries: current.entries.filter(
			(entry) => entry.op === "update" && !entries.includes(entry),
		),
	};
	const series = seriesPart(current);
	const changes: SeriesChanges = {};
	const values: SeriesValues = {};
	for (const item of changedSeries(series)) {
		const at = (byType: ByComponent<unknown> | undefined) =>
			byType?.[item.type]?.[item.attribute]?.[item.component];
		const keepsValues = !sameArray(
			item.values,
			at(saved.values) as Float64Array | undefined,
		);
		const cells = keepsValues
			? item.cells
			: unsentCells(item.cells, at(saved.series) as SeriesCells | undefined);
		if (Object.keys(cells).length > 0) {
			put(changes, item, cells);
		}
		if (keepsValues && item.values !== undefined) {
			put(values, item, item.values);
		}
	}
	return recordOf(
		{ baseVersion: current.baseVersion, entries },
		series &&
			afterSentRenames(
				{
					baseVersion: series.baseVersion,
					...(series.baseAxis === undefined
						? {}
						: { baseAxis: series.baseAxis }),
					changes,
					...(Object.keys(values).length > 0 ? { values } : {}),
					...(series.baseNames === undefined
						? {}
						: { baseNames: series.baseNames }),
				},
				sentUpdates,
			),
	);
}

// Whether both parts of the draft rest on `version`.
export function restsOn(record: DraftRecord, version: string): boolean {
	return (
		record.baseVersion === version &&
		(record.seriesBaseVersion ?? version) === version
	);
}

const counted = new WeakMap<object, number>();

function countOf(cells: object): number {
	const known = counted.get(cells);
	if (known !== undefined) {
		return known;
	}
	const count = ArrayBuffer.isView(cells)
		? (cells as Float64Array).length
		: Object.keys(cells).length;
	counted.set(cells, count);
	return count;
}

// Text cells and whole-series values alike. Counted per series and remembered, since
// an edit copies only the series it changes.
export function valueCount(record: DraftRecord | undefined): number {
	let count = 0;
	const held: Record<string, Record<string, Record<string, object>>>[] = [
		record?.series ?? {},
		record?.values ?? {},
	];
	for (const byType of held) {
		for (const attributes of Object.values(byType)) {
			for (const components of Object.values(attributes)) {
				for (const series of Object.values(components)) {
					count += countOf(series);
				}
			}
		}
	}
	return count;
}
