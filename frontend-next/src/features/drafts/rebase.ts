import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	currentName,
	type DeleteEntry,
	type DraftEntry,
	type EntryKey,
	sameValue,
	type UpdateEntry,
} from "@/features/drafts/draft";
import {
	componentPart,
	type DraftRecord,
	followCreates,
	recordOf,
	seriesPart,
} from "@/features/drafts/record";
import type {
	AxisFingerprint,
	SeriesDraft,
} from "@/features/drafts/series-draft";

export const entryId = ({ type, name }: EntryKey) => `${type}/${name}`;

export interface AtVersion {
	target: string;
	axis: AxisFingerprint;
	// The touched types' components at the target, by url token.
	components: ReadonlyMap<string, readonly ComponentBody[]>;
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
}

export interface Rebase {
	target: string;
	axis: AxisFingerprint;
	items: RebaseItem[];
}

// By `entryId` of each item's entry, the items the user chose to drop.
export type Drops = ReadonlySet<string>;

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

export function planRebase(record: DraftRecord, atVersion: AtVersion): Rebase {
	const savedOf = (type: string) =>
		new Map(
			(atVersion.components.get(type) ?? []).map((body) => [body.name, body]),
		);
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
	};
}

// An item that cannot land on the target until it is dropped.
export const mustDrop = (item: RebaseItem) =>
	item.gone === true || item.taken !== undefined;

export function unresolved(rebase: Rebase, drops: Drops): number {
	return rebase.items.filter(
		(item) => mustDrop(item) && !drops.has(entryId(item.entry)),
	).length;
}

function onTarget(item: RebaseItem): DraftEntry {
	const { entry } = item;
	if (entry.op !== "update" || item.conflicts.length === 0) {
		return entry;
	}
	const before = { ...entry.before };
	for (const conflict of item.conflicts) {
		before[conflict.field] = conflict.theirs;
	}
	return { ...entry, before };
}

// The whole draft on the target, its series carried as they are. A created
// component's series follow its create through a drop chosen here.
export function applyRebase(
	record: DraftRecord,
	rebase: Rebase,
	drops: Drops,
): DraftRecord | undefined {
	const entries = rebase.items
		.filter(
			(item) =>
				item.outcome !== "dropped" &&
				!mustDrop(item) &&
				!drops.has(entryId(item.entry)),
		)
		.map(onTarget);
	const series: SeriesDraft = {
		baseVersion: rebase.target,
		baseAxis: rebase.axis,
		changes: record.series,
		...(record.values === undefined ? {} : { values: record.values }),
	};
	const next = followCreates(
		record,
		recordOf({ baseVersion: rebase.target, entries }, series),
	);
	return recordOf(componentPart(next), seriesPart(next));
}
