import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	currentName,
	type DeleteEntry,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findEntry,
	type RenameScope,
	revertName,
	sameValue,
	type UpdateEntry,
} from "@/features/drafts/draft";
import {
	componentPart,
	type DraftRecord,
	followCreates,
	recordOf,
	renamesOf,
	seriesPart,
} from "@/features/drafts/record";
import {
	type AxisFingerprint,
	type AxisMatch,
	byComponent,
	changedSeries,
	type SeriesAddress,
	type SeriesDraft,
} from "@/features/drafts/series-draft";

export const entryId = ({ type, name }: EntryKey) => `${type}/${name}`;

export interface AtVersion {
	target: string;
	axis: AxisFingerprint;
	// The touched types' components at the target, by url token.
	components: ReadonlyMap<string, readonly ComponentBody[]>;
	// Whether the time axis is the series part's base's, and, by `seriesId`, whether the
	// target holds another series than the base did. A series absent from `changed`
	// could not be compared.
	series?: {
		axis: AxisMatch;
		changed: ReadonlyMap<string, boolean>;
	};
}

export interface FieldConflict {
	field: string;
	before: unknown;
	mine: unknown;
	theirs: unknown;
}

// `entry` is the draft entry less the fields the target already holds at the draft's
// value. A field the target also changed keeps mine: the draft's value wins.
export interface RebaseItem {
	entry: DraftEntry;
	outcome: "carried" | "dropped" | "flagged";
	dropped?: "already-deleted" | "already-applied";
	conflicts: FieldConflict[];
	gone?: boolean;
	taken?: { name: string };
	// For a rename that can keep its old name: what taking it back must rewrite.
	scope?: RenameScope;
}

// `component` is the draft's key for it, as the series draft holds it.
export interface SeriesKey {
	type: string;
	attribute: string;
	component: string;
}

export const seriesId = ({ type, attribute, component }: SeriesKey) =>
	JSON.stringify(["series", type, attribute, component]);

export interface SeriesItem {
	key: SeriesKey;
	cells: number;
	whole: boolean;
	outcome: "carried" | "dropped" | "flagged";
	dropped?:
		| "axis-changed"
		| "axis-unverified"
		| "already-deleted"
		| "component-gone";
	changed?: "same" | "differs" | "unknown";
	// The create it rides on; dropping the create drops the series.
	create?: EntryKey;
}

export interface Rebase {
	target: string;
	axis: AxisFingerprint;
	items: RebaseItem[];
	series: SeriesItem[];
}

export type Choice = "drop" | "keep-name";

// By `entryId` of each item's entry.
export type Choices = ReadonlyMap<string, Choice>;

function carried(entry: DraftEntry): RebaseItem {
	return { entry, outcome: "carried", conflicts: [] };
}

function dropped(
	entry: DraftEntry,
	reason: "already-deleted" | "already-applied",
): RebaseItem {
	return { entry, outcome: "dropped", dropped: reason, conflicts: [] };
}

function planDelete(
	entry: DeleteEntry,
	saved: ReadonlyMap<string, ComponentBody>,
): RebaseItem {
	return saved.has(entry.name)
		? carried(entry)
		: dropped(entry, "already-deleted");
}

function planUpdate(
	entry: UpdateEntry,
	saved: ReadonlyMap<string, ComponentBody>,
): RebaseItem {
	const body = saved.get(entry.name);
	if (body === undefined) {
		return { entry, outcome: "flagged", conflicts: [], gone: true };
	}
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	const conflicts: FieldConflict[] = [];
	for (const [field, mine] of Object.entries(entry.patch)) {
		if (field === "name") {
			continue;
		}
		const theirs = body[field] ?? null;
		if (sameValue(theirs, entry.before[field])) {
			continue;
		}
		if (sameValue(theirs, mine)) {
			delete patch[field];
			delete before[field];
		} else {
			conflicts.push({ field, before: entry.before[field], mine, theirs });
		}
	}
	if (Object.keys(patch).length === 0) {
		return dropped(entry, "already-applied");
	}
	const next = { ...entry, patch, before };
	const name = currentName(next);
	const taken = name !== entry.name && saved.has(name) ? { name } : undefined;
	return conflicts.length === 0 && taken === undefined
		? carried(next)
		: {
				entry: next,
				outcome: "flagged",
				conflicts,
				...(taken === undefined ? {} : { taken }),
			};
}

// Whether the draft deletes a component. A component's own delete counts whether or
// not the target holds it. One a cascade takes counts only while the cascade's own
// delete lands and, where the target holds it, it still refers to the cascade's root,
// directly or through another component the cascade takes: the referrers the draft
// stored are those of its base.
export function seriesDeleted(
	record: DraftRecord,
	components: AtVersion["components"],
): (key: EntryKey) => boolean {
	const all: Draft = {
		baseVersion: record.baseVersion,
		entries: record.entries,
	};
	const held = new Map<string, ReadonlyMap<string, ComponentBody>>();
	const rowOf = ({ type, name }: EntryKey) => {
		let rows = held.get(type);
		if (rows === undefined) {
			rows = new Map((components.get(type) ?? []).map((b) => [b.name, b]));
			held.set(type, rows);
		}
		return rows.get(name);
	};
	const stillTaken = (entry: DeleteEntry): DeleteEntry => {
		if (!entry.cascade) return entry;
		const taken = new Set([entry.name]);
		const kept = new Set<EntryKey>();
		let grew = true;
		while (grew) {
			grew = false;
			for (const referrer of entry.referrers) {
				if (kept.has(referrer)) continue;
				const row = rowOf(referrer);
				if (row !== undefined && !refersTo(row, taken)) continue;
				kept.add(referrer);
				taken.add(referrer.name);
				grew = true;
			}
		}
		return { ...entry, referrers: [...kept] };
	};
	const landing: Draft = {
		baseVersion: record.baseVersion,
		entries: record.entries.flatMap((entry) =>
			entry.op === "delete" && rowOf(entry) !== undefined
				? [stillTaken(entry)]
				: [],
		),
	};
	return (key) => {
		const own = deletedBy(all, key);
		return (
			(own !== undefined && own.type === key.type && own.name === key.name) ||
			deletedBy(landing, key) !== undefined
		);
	};
}

function refersTo(row: ComponentBody, names: ReadonlySet<string>): boolean {
	return Object.entries(row).some(
		([field, value]) =>
			field !== "name" &&
			(Array.isArray(value) ? value : [value]).some(
				(each) => typeof each === "string" && names.has(each),
			),
	);
}

function planSeries(
	record: DraftRecord,
	atVersion: AtVersion,
	savedOf: (type: string) => ReadonlyMap<string, ComponentBody>,
): SeriesItem[] {
	const deleted = seriesDeleted(record, atVersion.components);
	const created = new Set(
		record.entries.flatMap((entry) =>
			entry.op === "create" ? [entryId(entry)] : [],
		),
	);
	return changedSeries(seriesPart(record)).map(
		({ type, attribute, component: name, cells, values }): SeriesItem => {
			const key = { type, attribute, component: name };
			const item = {
				key,
				cells: Object.keys(cells).length,
				whole: values !== undefined,
			};
			const entryKey = { type, name };
			if (deleted(entryKey)) {
				return { ...item, outcome: "dropped", dropped: "already-deleted" };
			}
			if (atVersion.series?.axis === "changed") {
				return { ...item, outcome: "dropped", dropped: "axis-changed" };
			}
			if (atVersion.series?.axis === "unverified") {
				return { ...item, outcome: "dropped", dropped: "axis-unverified" };
			}
			if (created.has(entryId(entryKey))) {
				return { ...item, outcome: "carried", create: entryKey };
			}
			if (!savedOf(type).has(name)) {
				return { ...item, outcome: "dropped", dropped: "component-gone" };
			}
			const changed = atVersion.series?.changed.get(seriesId(key));
			return changed === false
				? { ...item, outcome: "carried", changed: "same" }
				: {
						...item,
						outcome: "flagged",
						changed: changed === true ? "differs" : "unknown",
					};
		},
	);
}

export function planRebase(record: DraftRecord, atVersion: AtVersion): Rebase {
	const cache = new Map<string, ReadonlyMap<string, ComponentBody>>();
	const savedOf = (type: string) => {
		const cached = cache.get(type);
		if (cached !== undefined) return cached;
		const saved = new Map(
			(atVersion.components.get(type) ?? []).map((body) => [body.name, body]),
		);
		cache.set(type, saved);
		return saved;
	};
	const items = record.entries.map((entry): RebaseItem => {
		const saved = savedOf(entry.type);
		if (entry.op === "delete") {
			return planDelete(entry, saved);
		}
		if (entry.op === "create") {
			return saved.has(entry.name)
				? {
						entry,
						outcome: "flagged",
						conflicts: [],
						taken: { name: entry.name },
					}
				: carried(entry);
		}
		return planUpdate(entry, saved);
	});
	return {
		target: atVersion.target,
		axis: atVersion.axis,
		items,
		series: planSeries(record, atVersion, savedOf),
	};
}

// An item that cannot land on the target as it is.
export const needsChoice = (item: RebaseItem) =>
	item.gone === true || item.taken !== undefined;

// A rename onto a name the target holds can keep the old name, and its other fields.
export const canKeepName = (item: RebaseItem) =>
	item.taken !== undefined && item.entry.op === "update" && !item.gone;

function resolved(item: RebaseItem, choice: Choice | undefined): boolean {
	return (
		!needsChoice(item) ||
		choice === "drop" ||
		(choice === "keep-name" && canKeepName(item))
	);
}

export const leftOut = (item: RebaseItem, choice: Choice | undefined) =>
	item.outcome === "dropped" || choice === "drop" || !resolved(item, choice);

export function unresolved(rebase: Rebase, choices: Choices): number {
	return rebase.items.filter(
		(item) => !resolved(item, choices.get(entryId(item.entry))),
	).length;
}

export type SeriesLeftOut =
	| "axis-changed"
	| "axis-unverified"
	| "component-gone"
	| "create-dropped";

function seriesLeftOut(
	item: SeriesItem,
	choices: Choices,
): SeriesLeftOut | undefined {
	if (item.dropped === "axis-changed" || item.dropped === "axis-unverified") {
		return item.dropped;
	}
	if (item.dropped === "component-gone") {
		return "component-gone";
	}
	return item.create !== undefined &&
		choices.get(entryId(item.create)) === "drop"
		? "create-dropped"
		: undefined;
}

export function seriesLeftOutCounts(
	rebase: Rebase,
	choices: Choices,
): ReadonlyMap<SeriesLeftOut, number> {
	const counts = new Map<SeriesLeftOut, number>();
	for (const item of rebase.series) {
		const why = seriesLeftOut(item, choices);
		if (why !== undefined) counts.set(why, (counts.get(why) ?? 0) + 1);
	}
	return counts;
}

function onTarget(
	item: RebaseItem,
	entry: DraftEntry | undefined,
	choice: Choice | undefined,
) {
	if (entry?.op !== "update") {
		return entry;
	}
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	for (const conflict of item.conflicts) {
		if (conflict.field in patch) before[conflict.field] = conflict.theirs;
	}
	if (choice === "keep-name") {
		delete patch.name;
		delete before.name;
	}
	return Object.keys(patch).length === 0
		? undefined
		: { ...entry, patch, before };
}

// The whole draft on the target. A created component's series follow its create
// through a drop chosen here. An item left unresolved is left out.
export function applyRebase(
	record: DraftRecord,
	rebase: Rebase,
	choices: Choices,
): DraftRecord | undefined {
	// A kept name takes back the references the rename moved onto the new name, which
	// the target gives to another component.
	let named: Draft = {
		baseVersion: rebase.target,
		entries: rebase.items.map((item) => item.entry),
	};
	for (const item of rebase.items) {
		if (
			item.scope !== undefined &&
			canKeepName(item) &&
			choices.get(entryId(item.entry)) === "keep-name"
		)
			named = revertName(named, item.entry, item.scope);
	}
	const entries = rebase.items.flatMap((item) => {
		const choice = choices.get(entryId(item.entry));
		if (leftOut(item, choice)) {
			return [];
		}
		const entry = onTarget(item, findEntry(named, item.entry), choice);
		return entry === undefined ? [] : [entry];
	});
	const dropped = new Set(
		rebase.series.flatMap((item) =>
			item.dropped === undefined && seriesLeftOut(item, choices) === undefined
				? []
				: [seriesId(item.key)],
		),
	);
	const kept = <T>(
		byType: Readonly<Record<string, Record<string, Record<string, T>>>>,
	) =>
		byComponent(
			[...addressed(byType)].filter(
				([address]) => !dropped.has(seriesId(address)),
			),
		);
	const series: SeriesDraft = {
		baseVersion: rebase.target,
		baseAxis: rebase.axis,
		changes: dropped.size === 0 ? record.series : kept(record.series),
		...(record.values === undefined
			? {}
			: {
					values: dropped.size === 0 ? record.values : kept(record.values),
				}),
	};
	const next = followCreates(
		record,
		recordOf({ baseVersion: rebase.target, entries }, series),
		renamesOf(record, { entries }),
	);
	return recordOf(componentPart(next), seriesPart(next));
}

function* addressed<T>(
	byType: Readonly<Record<string, Record<string, Record<string, T>>>>,
): Generator<[SeriesAddress, T]> {
	for (const [type, attributes] of Object.entries(byType)) {
		for (const [attribute, components] of Object.entries(attributes)) {
			for (const [component, value] of Object.entries(components)) {
				yield [{ type, attribute, component }, value];
			}
		}
	}
}
