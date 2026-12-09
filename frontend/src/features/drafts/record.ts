import { constraintNameInUse } from "@/features/constraints/constraint-draft";
import {
	type CreateEntry,
	currentName,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findEntry,
	sameValue,
} from "@/features/drafts/draft";
import {
	type AxisFingerprint,
	type BaseNames,
	byComponent,
	changedSeries,
	isAxisFingerprint,
	isBaseNames,
	isSeriesChanges,
	isSeriesRemovals,
	isSeriesValues,
	type SeriesAddress,
	type SeriesCells,
	type SeriesChanges,
	type SeriesDraft,
	type SeriesRemovals,
	type SeriesValues,
	seriesAt,
} from "@/features/drafts/series-draft";
import { own } from "@/lib/own";

// One network's draft: the component entries, and the series edits keyed by each
// component's entry key, so a series follows its component through a rename. The
// format is the old app's, so a draft it saved carries over; the old app dropped
// `constraints`, which it did not know.
export interface DraftRecord {
	baseVersion: string;
	entries: readonly DraftEntry[];
	// The custom constraints' changes, on `baseVersion`, as entries of type
	// `custom_constraints`: an update or delete keyed by the saved name, a create by its id.
	// Absent while there are none.
	constraints?: readonly DraftEntry[];
	series: SeriesChanges;
	values?: SeriesValues;
	// The series the draft removes; absent while there are none. The old app dropped it.
	seriesRemoved?: SeriesRemovals;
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
			return (
				isObject(value.body) &&
				(value.id === undefined || typeof value.id === "string")
			);
		case "update":
			return isObject(value.patch) && isObject(value.before);
		case "delete":
			return (
				typeof value.cascade === "boolean" &&
				Array.isArray(value.referrers) &&
				value.referrers.every(isKey) &&
				(value.restoredWith === undefined ||
					(Array.isArray(value.restoredWith) &&
						value.restoredWith.every(isKey)))
			);
		default:
			return false;
	}
}

function isDraft(value: unknown): value is Draft {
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
		(value.constraints === undefined ||
			(Array.isArray(value.constraints) && value.constraints.every(isEntry))) &&
		isSeriesChanges(value.series) &&
		(value.values === undefined || isSeriesValues(value.values)) &&
		(value.seriesRemoved === undefined ||
			isSeriesRemovals(value.seriesRemoved)) &&
		(value.seriesBaseVersion === undefined ||
			typeof value.seriesBaseVersion === "string") &&
		(value.seriesBaseAxis === undefined ||
			isAxisFingerprint(value.seriesBaseAxis)) &&
		(value.seriesBaseNames === undefined || isBaseNames(value.seriesBaseNames))
	);
}

/**
 * The record with an id on every create, as the old app wrote creates without one. Each
 * is named by its place in the record, so every read of the same record agrees, and the
 * next write stores it.
 */
export function withCreateIds(record: DraftRecord): DraftRecord {
	const named = (entries: readonly DraftEntry[], part: string) => {
		if (!entries.some((each) => each.op === "create" && each.id === undefined))
			return entries;
		const held = new Set(
			entries.flatMap((each) =>
				each.op === "create" && each.id !== undefined ? [each.id] : [],
			),
		);
		return entries.map((each, at) => {
			if (each.op !== "create" || each.id !== undefined) return each;
			let id = `${part}-create-${at}`;
			for (let again = 1; held.has(id); again += 1)
				id = `${part}-create-${at}-${again}`;
			held.add(id);
			return { ...each, id };
		});
	};
	const entries = named(record.entries, "component");
	const constraints =
		record.constraints && named(record.constraints, "constraint");
	return entries === record.entries && constraints === record.constraints
		? record
		: {
				...record,
				entries,
				...(constraints === undefined ? {} : { constraints }),
			};
}

// Each part's draft stays its own base; a series part on another base than the
// components is kept, flagged by `seriesBaseVersion`. The constraints rest on the
// components' base whenever both hold changes.
export function recordOf(
	component: Draft | undefined,
	series: SeriesDraft | undefined,
	constraints: Draft | undefined,
): DraftRecord | undefined {
	const entries = component?.entries ?? [];
	const constrained = constraints?.entries ?? [];
	const seriesBase =
		series !== undefined && changedSeries(series).length > 0
			? series.baseVersion
			: undefined;
	const baseVersion =
		component !== undefined && entries.length > 0
			? component.baseVersion
			: constraints !== undefined && constrained.length > 0
				? constraints.baseVersion
				: seriesBase;
	if (baseVersion === undefined) {
		return undefined;
	}
	return {
		baseVersion,
		entries,
		...(constrained.length > 0 ? { constraints: constrained } : {}),
		series: seriesBase === undefined ? {} : (series?.changes ?? {}),
		...(seriesBase !== undefined && series?.values !== undefined
			? { values: series.values }
			: {}),
		...(seriesBase !== undefined &&
		series?.removed !== undefined &&
		Object.keys(series.removed).length > 0
			? { seriesRemoved: series.removed }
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
const constraintViews = new WeakMap<readonly DraftEntry[], Draft>();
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

export function constraintPart(
	record: DraftRecord | undefined,
): Draft | undefined {
	const entries = record?.constraints;
	if (record === undefined || entries === undefined || entries.length === 0) {
		return undefined;
	}
	const view = constraintViews.get(entries);
	if (view?.baseVersion === record.baseVersion) {
		return view;
	}
	const fresh = { baseVersion: record.baseVersion, entries };
	constraintViews.set(entries, fresh);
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
		view.removed === record.seriesRemoved &&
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
		...(record.seriesRemoved === undefined
			? {}
			: { removed: record.seriesRemoved }),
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
export function rememberComponentPart(
	record: DraftRecord | undefined,
	component: Draft | undefined,
): void {
	if (
		record !== undefined &&
		component !== undefined &&
		component.entries === record.entries &&
		component.baseVersion === record.baseVersion
	) {
		componentViews.set(component.entries, component);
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
		// Built by `fromEntries`: assigning a component named `__proto__` sets the prototype.
		const next = Object.fromEntries(
			Object.entries(attributes).flatMap(([attribute, components]) => {
				const moved = Object.entries(components).flatMap(([key, value]) => {
					const to = names.has(key) ? names.get(key) : key;
					return to === undefined ? [] : [[to, value] as const];
				});
				return moved.length === 0
					? []
					: [[attribute, Object.fromEntries(moved)] as const];
			}),
		);
		result = { ...result, [type]: next };
		if (Object.keys(next).length === 0) {
			delete result[type];
		}
	}
	return result;
}

// Each renamed create's old name to its new one, by type.
export type Renames = ReadonlyMap<string, ReadonlyMap<string, string>>;

// By `id` when both carry one, and otherwise by `fallback`.
const sameCreate = (a: CreateEntry, b: CreateEntry, fallback: boolean) =>
	a.type === b.type &&
	(a.id !== undefined && b.id !== undefined ? a.id === b.id : fallback);

const stillThere = (kept: readonly CreateEntry[], old: CreateEntry) =>
	kept.some((entry) => sameCreate(entry, old, true) && entry.name === old.name);

// A create without an `id` is told from another by its `body` object, which a rename
// keeps. Only the record the draft was built from holds that object; a stored copy holds
// another.
export function renamesOf(
	before: { entries: readonly DraftEntry[] } | undefined,
	after: { entries: readonly DraftEntry[] } | undefined,
): Renames {
	const renames = new Map<string, Map<string, string>>();
	const kept = creates(after?.entries ?? []);
	for (const old of creates(before?.entries ?? [])) {
		const renamed = kept.find((entry) =>
			sameCreate(entry, old, entry.body === old.body),
		);
		if (renamed === undefined || stillThere(kept, old)) {
			continue;
		}
		const names = renames.get(old.type) ?? new Map<string, string>();
		names.set(old.name, renamed.name);
		renames.set(old.type, names);
	}
	return renames;
}

// A created component's series move with its rename and leave with its create.
export function followCreates(
	before: DraftRecord | undefined,
	after: DraftRecord | undefined,
	renames: Renames,
): DraftRecord | undefined {
	if (before === undefined || after === undefined) {
		return after;
	}
	const kept = creates(after.entries);
	const moves = new Map<string, Map<string, string | undefined>>();
	for (const old of creates(before.entries)) {
		if (stillThere(kept, old)) {
			continue;
		}
		const renamed = renames.get(old.type)?.get(old.name);
		const to =
			kept.find((entry) => sameCreate(entry, old, false)) ??
			kept.find(
				(entry) =>
					entry.type === old.type &&
					entry.name === renamed &&
					(entry.id === undefined || old.id === undefined),
			);
		const names = moves.get(old.type) ?? new Map();
		names.set(old.name, to?.name);
		moves.set(old.type, names);
	}
	if (moves.size === 0) {
		return after;
	}
	const series = rekeyed(after.series, moves);
	const values = after.values && rekeyed(after.values, moves);
	const removed = after.seriesRemoved && rekeyed(after.seriesRemoved, moves);
	if (
		series === after.series &&
		values === after.values &&
		removed === after.seriesRemoved
	) {
		return after;
	}
	if (
		after.entries.length === 0 &&
		after.constraints === undefined &&
		changedSeries({
			baseVersion: after.baseVersion,
			changes: series,
			...(values === undefined ? {} : { values }),
			...(removed === undefined ? {} : { removed }),
		}).length === 0
	) {
		return undefined;
	}
	const { seriesRemoved: _, ...rest } = after;
	return {
		...rest,
		series,
		...(values === undefined ? {} : { values }),
		...(removed === undefined || Object.keys(removed).length === 0
			? {}
			: { seriesRemoved: removed }),
	};
}

type ByComponent<T> = Record<string, Record<string, Record<string, T>>>;

// Undefined for a component the draft deletes.
function savedName(component: Draft, key: EntryKey): string | undefined {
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
	component: Draft,
): ByComponent<T> {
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

// A series left on its base under the name a save gave its component keeps the name
// it has at that base, where Re-apply reads it.
function afterSentRenames(series: SeriesDraft, sent: Draft): SeriesDraft {
	const names: BaseNames = {};
	const held: ByComponent<unknown>[] = [
		series.changes,
		series.values ?? {},
		series.removed ?? {},
	];
	for (const byType of held) {
		for (const [type, attributes] of Object.entries(byType)) {
			for (const key of Object.values(attributes).flatMap(Object.keys)) {
				const to = savedName(sent, { type, name: key });
				const was = own(own(series.baseNames, type), key) ?? key;
				if (to !== undefined && to !== was) {
					names[type] = { ...names[type], [to]: was };
				}
			}
		}
	}
	const changes = afterBatch(series.changes, sent);
	const values = series.values && afterBatch(series.values, sent);
	const removed = series.removed && afterBatch(series.removed, sent);
	return {
		baseVersion: series.baseVersion,
		...(series.baseAxis === undefined ? {} : { baseAxis: series.baseAxis }),
		changes,
		...(values === undefined ? {} : { values }),
		...(removed === undefined ? {} : { removed }),
		...(Object.keys(names).length === 0 ? {} : { baseNames: names }),
	};
}

function unsentCells(cells: SeriesCells, sent: SeriesCells = {}): SeriesCells {
	return Object.fromEntries(
		Object.entries(cells).filter(([index, text]) => sent[index] !== text),
	);
}

export function sameArray(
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

// Each field an entry sets, as the version it writes holds it once saved.
const fieldsOf = (entry: DraftEntry): Record<string, unknown> =>
	entry.op === "create"
		? { ...entry.body, name: entry.name }
		: entry.op === "update"
			? entry.patch
			: {};

// A blank description is the API's empty one, whatever the draft recorded for it.
const settledValue = (field: string, value: unknown) =>
	field === "description" &&
	(value === null ||
		value === undefined ||
		(typeof value === "string" && value.trim() === ""))
		? ""
		: (value ?? null);

// The same change in both lists: an add by its create id, any other by its saved name.
const sameChange = (a: DraftEntry, b: DraftEntry) =>
	a.op === "create" || b.op === "create"
		? a.op === "create" &&
			b.op === "create" &&
			a.id !== undefined &&
			b.id === a.id
		: a.name === b.name && a.type === b.type;

/**
 * The constraint changes the draft holds that the save of `sent` did not land, each as
 * a change of the constraint the save wrote, under the name it wrote: the fields an
 * entry another tab changed while the save was in flight set otherwise, a field it no
 * longer sets going back to its saved value; an edit it took back whole, undone; an add
 * it took back, deleted; a delete, under the saved constraint's new name. A take-back
 * holds only while the draft keeps another change: one that empties the draft deletes
 * the record, as a Discard does. A delete another tab took back stays sent, as the
 * draft holds nothing to restore it from. Without `takeBacks`, as for a draft begun
 * after the one sent, nothing missing is taken back.
 */
function constraintsLeft(
	current: readonly DraftEntry[] | undefined,
	sent: readonly DraftEntry[] | undefined,
	takeBacks: boolean,
): DraftEntry[] {
	const landed = sent ?? [];
	const held = current ?? [];
	const exactly = new Set(landed.map((entry) => JSON.stringify(entry)));
	// An add taken back and another added under its name: one edit of the saved add.
	const replacing = new Map<DraftEntry, DraftEntry>();
	if (takeBacks)
		for (const was of landed) {
			if (was.op !== "create" || held.some((entry) => sameChange(was, entry)))
				continue;
			const next = held.find(
				(entry) =>
					entry.op === "create" &&
					constraintNameInUse(entry.name, [was.name]) !== undefined &&
					!landed.some((each) => sameChange(each, entry)),
			);
			if (next !== undefined) replacing.set(was, next);
		}
	const replaced = new Set(replacing.values());
	const left = held.flatMap((entry): DraftEntry[] => {
		if (exactly.has(JSON.stringify(entry)) || replaced.has(entry)) return [];
		const was = landed.find((each) => sameChange(each, entry));
		if (was === undefined || was.op === "delete") return [entry];
		const writtenAs = was.op === "create" ? was.name : currentName(was);
		if (entry.op === "delete") return [{ ...entry, name: writtenAs }];
		return differences(entry, was, writtenAs, takeBacks);
	});
	const undone = landed.flatMap((was): DraftEntry[] => {
		if (!takeBacks || held.some((entry) => sameChange(was, entry))) return [];
		const next = replacing.get(was);
		if (next !== undefined) return differences(next, was, was.name);
		if (was.op === "create")
			return [
				{
					op: "delete",
					type: was.type,
					name: was.name,
					cascade: false,
					referrers: [],
				},
			];
		if (was.op !== "update") return [];
		return [
			{
				op: "update",
				type: was.type,
				name: currentName(was),
				patch: { ...was.before },
				before: { ...was.patch },
			},
		];
	});
	return [...undone, ...left];
}

// The fields `entry` sets otherwise than `was` landed them, as an update of the
// constraint the save wrote as `writtenAs`.
function differences(
	entry: DraftEntry,
	was: DraftEntry,
	writtenAs: string,
	takeBacks = true,
): DraftEntry[] {
	const mine = fieldsOf(entry);
	const theirs = fieldsOf(was);
	// A revert takes a field out of both `patch` and `before`, so the saved value is
	// read from the sent update when the entry no longer holds it.
	const saved = (field: string) =>
		entry.op === "update" && Object.hasOwn(entry.before, field)
			? entry.before[field]
			: was.op === "update" && Object.hasOwn(was.before, field)
				? was.before[field]
				: field === "name"
					? entry.name
					: null;
	const patch: Record<string, unknown> = {};
	const before: Record<string, unknown> = {};
	// A draft of another life takes back nothing the save wrote: its own fields only.
	for (const field of new Set([
		...Object.keys(mine),
		...(takeBacks ? Object.keys(theirs) : []),
	])) {
		const value = settledValue(
			field,
			Object.hasOwn(mine, field) ? mine[field] : saved(field),
		);
		const after = settledValue(
			field,
			Object.hasOwn(theirs, field) ? theirs[field] : saved(field),
		);
		if (sameValue(after, value)) continue;
		patch[field] = value;
		before[field] = after;
	}
	return Object.keys(patch).length === 0
		? []
		: [{ op: "update", type: entry.type, name: writtenAs, patch, before }];
}

// What the draft holds that the save of `saved` did not send: an entry, a series cell
// or a whole series another tab changed while the save was in flight. Compared by
// value, since a record another tab wrote is read back as new objects. A sent cell is
// kept while the whole series under it is, since without it Re-apply would send the
// array's value there instead. Kept entries stay under the names they were saved
// under, on the old base; the series kept for a component the save renamed move to
// its new name.
export function withoutSaved(
	current: DraftRecord | undefined,
	saved: DraftRecord,
	takeBacks = true,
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
	const kept = new Set(entries);
	const sentEdits: Draft = {
		baseVersion: current.baseVersion,
		entries: current.entries.filter(
			(entry) => entry.op !== "create" && !kept.has(entry),
		),
	};
	const series = seriesPart(current);
	const keptCells: [SeriesAddress, SeriesCells][] = [];
	const keptValues: [SeriesAddress, Float64Array][] = [];
	const keptRemovals: [SeriesAddress, true][] = [];
	// A marker holds nothing to compare but its base.
	const removalsSent =
		series?.baseVersion === (saved.seriesBaseVersion ?? saved.baseVersion)
			? saved.seriesRemoved
			: undefined;
	for (const item of changedSeries(series)) {
		if (item.removed) {
			if (seriesAt(removalsSent, item) === undefined)
				keptRemovals.push([item, true]);
			continue;
		}
		const keepsValues = !sameArray(item.values, seriesAt(saved.values, item));
		const cells = keepsValues
			? item.cells
			: unsentCells(item.cells, seriesAt(saved.series, item));
		if (Object.keys(cells).length > 0) {
			keptCells.push([item, cells]);
		}
		if (keepsValues && item.values !== undefined) {
			keptValues.push([item, item.values]);
		}
	}
	const changes: SeriesChanges = byComponent(keptCells);
	const values: SeriesValues = byComponent(keptValues);
	const removed: SeriesRemovals = byComponent(keptRemovals);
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
					...(Object.keys(removed).length > 0 ? { removed } : {}),
					...(series.baseNames === undefined
						? {}
						: { baseNames: series.baseNames }),
				},
				sentEdits,
			),
		{
			baseVersion: current.baseVersion,
			entries: constraintsLeft(
				current.constraints,
				saved.constraints,
				takeBacks,
			),
		},
	);
}

// Each part of the draft that rests on `from` moved onto `to`.
export function movedOnto(
	record: DraftRecord,
	from: string,
	to: string,
): DraftRecord {
	const { seriesBaseVersion, ...rest } = record;
	const move = (version: string) => (version === from ? to : version);
	const baseVersion = move(record.baseVersion);
	const seriesBase = move(seriesBaseVersion ?? record.baseVersion);
	if (
		baseVersion === record.baseVersion &&
		seriesBase === (seriesBaseVersion ?? record.baseVersion)
	)
		return record;
	return {
		...rest,
		baseVersion,
		...(seriesBase === baseVersion ? {} : { seriesBaseVersion: seriesBase }),
	};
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
