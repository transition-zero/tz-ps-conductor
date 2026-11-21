import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	currentName,
	type DeleteEntry,
	type Draft,
	type DraftEntry,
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
	// For a rename that can keep its old name: what taking it back must rewrite.
	scope?: RenameScope;
}

export interface Rebase {
	target: string;
	axis: AxisFingerprint;
	items: RebaseItem[];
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

// Each clashing field's `before` is what the target holds.
function onTarget({ entry, conflicts }: RebaseItem): DraftEntry {
	if (entry.op !== "update" || conflicts.length === 0) {
		return entry;
	}
	const before = { ...entry.before };
	for (const conflict of conflicts) before[conflict.field] = conflict.theirs;
	return { ...entry, before };
}

function withoutName(
	entry: DraftEntry | undefined,
	choice: Choice | undefined,
) {
	if (entry?.op !== "update" || choice !== "keep-name") {
		return entry;
	}
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	delete patch.name;
	delete before.name;
	return Object.keys(patch).length === 0
		? undefined
		: { ...entry, patch, before };
}

// The whole draft on the target, its series carried as they are. A created
// component's series follow its create through a drop chosen here. An item left
// unresolved is left out.
export function applyRebase(
	record: DraftRecord,
	rebase: Rebase,
	choices: Choices,
): DraftRecord | undefined {
	// A kept name takes back the references the rename moved onto the new name, which
	// the target gives to another component. A reference is let go only where the target
	// holds the old name, so the clashes' `before` is set first.
	let named: Draft = {
		baseVersion: rebase.target,
		entries: rebase.items.map(onTarget),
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
		const entry = withoutName(findEntry(named, item.entry), choice);
		return entry === undefined ? [] : [entry];
	});
	const series: SeriesDraft = {
		baseVersion: rebase.target,
		baseAxis: rebase.axis,
		changes: record.series,
		...(record.values === undefined ? {} : { values: record.values }),
	};
	const next = followCreates(
		record,
		recordOf({ baseVersion: rebase.target, entries }, series),
		renamesOf(record, { entries }),
	);
	return recordOf(componentPart(next), seriesPart(next));
}
