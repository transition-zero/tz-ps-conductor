import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	currentName,
	type DeleteEntry,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findEntry,
	type IncomingField,
	namesThrough,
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
	// At the target, by url token: the touched types' components, and those of every
	// type a cascade delete was looked for in.
	components: ReadonlyMap<string, readonly ComponentBody[]>;
	references: ReferenceFields;
	// Whether the time axis is the series part's base's, and, by `seriesId`, whether the
	// target holds another series than the base did. A series absent from `changed`
	// could not be compared.
	series?: {
		axis: AxisMatch;
		changed: ReadonlyMap<string, boolean>;
	};
}

// By url token, for the root of each cascade delete the target holds and each type that
// cascade takes: the type's `component_type`, and the required references of any type
// that can name one of its components, each typed one with its `typeFromField`. A
// cascade follows only those, as the server's does.
export type ReferenceFields = ReadonlyMap<
	string,
	{ componentType: string; incoming: readonly IncomingField[] }
>;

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
	landing: DeleteEntry | undefined,
): RebaseItem {
	return landing === undefined
		? dropped(entry, "already-deleted")
		: carried(landing);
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

interface Candidate {
	key: EntryKey;
	// Its name once the draft's renames land.
	name: string;
	// The url token of the type its reference names.
	named: string;
}

// By the name a required reference holds, each component that holds it, over the
// target's rows with the draft's updates on them: Save sends every update before the
// deletes, so the server's cascade sees those rows.
function candidatesOf(
	record: DraftRecord,
	components: AtVersion["components"],
	references: ReferenceFields,
): ReadonlyMap<string, readonly Candidate[]> {
	const fieldsOf = new Map<
		string,
		{ named: string; field: IncomingField; componentType: string }[]
	>();
	for (const [named, { componentType, incoming }] of references) {
		for (const field of incoming) {
			const fields = fieldsOf.get(field.type) ?? [];
			fields.push({ named, field, componentType });
			fieldsOf.set(field.type, fields);
		}
	}
	const updates = new Map<string, UpdateEntry>();
	for (const entry of record.entries) {
		if (entry.op === "update") updates.set(entryId(entry), entry);
	}
	const index = new Map<string, Candidate[]>();
	for (const [type, fields] of fieldsOf) {
		for (const saved of components.get(type) ?? []) {
			const key = { type, name: saved.name };
			const update = updates.get(entryId(key));
			const row: ComponentBody =
				update === undefined ? saved : { ...saved, ...update.patch };
			const name = update === undefined ? saved.name : currentName(update);
			for (const attribute in row) {
				const value = row[attribute];
				if (typeof value !== "string") continue;
				for (const { named, field, componentType } of fields) {
					if (!namesThrough(row, attribute, field, componentType)) continue;
					const held = index.get(value) ?? [];
					held.push({ key, name, named });
					index.set(value, held);
				}
			}
		}
	}
	return index;
}

// Every component that a required reference names `root` from, or another such
// component, as the server's cascade finds them. A taken component is looked up under
// its name after the draft's renames and under its saved one, which the server's rename
// rewrites in the rows the draft does not hold.
function cascadeOf(
	root: EntryKey,
	candidates: ReadonlyMap<string, readonly Candidate[]>,
): EntryKey[] {
	const taken = new Set([entryId(root)]);
	const found: EntryKey[] = [];
	let frontier: { type: string; names: readonly string[] }[] = [
		{ type: root.type, names: [root.name] },
	];
	while (frontier.length > 0) {
		const next: typeof frontier = [];
		for (const { type, names } of frontier) {
			for (const name of names) {
				for (const candidate of candidates.get(name) ?? []) {
					const id = entryId(candidate.key);
					if (candidate.named !== type || taken.has(id)) continue;
					taken.add(id);
					found.push(candidate.key);
					next.push({
						type: candidate.key.type,
						names:
							candidate.name === candidate.key.name
								? [candidate.name]
								: [candidate.name, candidate.key.name],
					});
				}
			}
		}
		frontier = next;
	}
	return found;
}

// The deletes that land on the target, which holds their component. A cascade takes
// what it takes in the target's rows, and the referrers the draft stored that the
// target does not hold.
export function landingDeletes(
	record: DraftRecord,
	{ components, references }: Pick<AtVersion, "components" | "references">,
): DeleteEntry[] {
	const held = new Map<string, ReadonlySet<string>>();
	const holds = ({ type, name }: EntryKey) => {
		let names = held.get(type);
		if (names === undefined) {
			names = new Set((components.get(type) ?? []).map((body) => body.name));
			held.set(type, names);
		}
		return names.has(name);
	};
	let candidates: ReadonlyMap<string, readonly Candidate[]> | undefined;
	return record.entries.flatMap((entry): DeleteEntry[] => {
		if (entry.op !== "delete" || !holds(entry)) return [];
		if (!entry.cascade) return [entry];
		candidates ??= candidatesOf(record, components, references);
		const taken = cascadeOf(entry, candidates);
		const ids = new Set(taken.map(entryId));
		const gone = entry.referrers.filter(
			(referrer) => !holds(referrer) && !ids.has(entryId(referrer)),
		);
		return [{ ...entry, referrers: [...taken, ...gone] }];
	});
}

// Whether the draft deletes a component. A component's own delete counts whether or
// not the target holds it; one a cascade takes, only while it is among the referrers
// of a delete that lands.
export function seriesDeleted(
	record: DraftRecord,
	landing: readonly DeleteEntry[],
): (key: EntryKey) => boolean {
	const all: Draft = {
		baseVersion: record.baseVersion,
		entries: record.entries,
	};
	const landed: Draft = { baseVersion: record.baseVersion, entries: landing };
	return (key) => {
		const own = deletedBy(all, key);
		return (
			(own !== undefined && own.type === key.type && own.name === key.name) ||
			deletedBy(landed, key) !== undefined
		);
	};
}

function planSeries(
	record: DraftRecord,
	atVersion: AtVersion,
	savedOf: (type: string) => ReadonlyMap<string, ComponentBody>,
	landing: readonly DeleteEntry[],
): SeriesItem[] {
	const deleted = seriesDeleted(record, landing);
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

export function planRebase(
	record: DraftRecord,
	atVersion: AtVersion,
	landing: readonly DeleteEntry[] = landingDeletes(record, atVersion),
): Rebase {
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
	const landingById = new Map(landing.map((entry) => [entryId(entry), entry]));
	const items = record.entries.map((entry): RebaseItem => {
		const saved = savedOf(entry.type);
		if (entry.op === "delete") {
			return planDelete(entry, landingById.get(entryId(entry)));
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
		series: planSeries(record, atVersion, savedOf, landing),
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
