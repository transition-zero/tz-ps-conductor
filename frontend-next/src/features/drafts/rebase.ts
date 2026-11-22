import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	type Attributes,
	currentName,
	type DeleteEntry,
	type Draft,
	type DraftEntry,
	type EntryKey,
	findEntry,
	heldReferences,
	type IncomingField,
	type RenameScope,
	revertName,
	sameType,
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
	// The touched types' typed references, by url token.
	typed: ReadonlyMap<string, readonly IncomingField[]>;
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
	// For an update the target holds: its value of each field the draft patches.
	theirs?: Attributes;
}

export interface Rebase {
	target: string;
	axis: AxisFingerprint;
	items: RebaseItem[];
	typed: ReadonlyMap<string, readonly IncomingField[]>;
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

// The patched fields the target already holds at the draft's value. A typed reference
// of a row the draft retypes goes only with its type field: its text names another
// component under another type. `pending` is a value a rename choice may yet rewrite.
function alreadySo(
	entry: UpdateEntry,
	theirs: Attributes,
	typed: readonly IncomingField[],
	pending: (value: unknown) => boolean = () => false,
): Set<string> {
	const held = heldReferences(entry, typed);
	const typeFields = new Set(held.map(({ typeField }) => typeField));
	const same = new Set(
		Object.entries(entry.patch).flatMap(([field, mine]) =>
			field !== "name" &&
			field in theirs &&
			!pending(mine) &&
			(typeFields.has(field) ? sameType : sameValue)(theirs[field], mine)
				? [field]
				: [],
		),
	);
	for (const { attribute, typeField } of held) {
		if (!same.has(typeField)) same.delete(attribute);
	}
	return same;
}

function without(entry: UpdateEntry, fields: ReadonlySet<string>) {
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	for (const field of fields) {
		delete patch[field];
		delete before[field];
	}
	return Object.keys(patch).length === 0
		? undefined
		: { ...entry, patch, before };
}

function planUpdate(
	entry: UpdateEntry,
	saved: ReadonlyMap<string, ComponentBody>,
	typed: readonly IncomingField[],
	pending: (value: unknown) => boolean,
): RebaseItem {
	const body = saved.get(entry.name);
	if (body === undefined) {
		return { entry, outcome: "flagged", conflicts: [], gone: true };
	}
	const theirs = Object.fromEntries(
		Object.keys(entry.patch)
			.filter((field) => field !== "name")
			.map((field) => [field, body[field] ?? null]),
	);
	const same = alreadySo(entry, theirs, typed, pending);
	const next = without(entry, same);
	if (next === undefined) {
		return dropped(entry, "already-applied");
	}
	const conflicts: FieldConflict[] = Object.keys(next.patch).flatMap((field) =>
		field === "name" ||
		sameValue(theirs[field], entry.before[field]) ||
		sameValue(theirs[field], next.patch[field])
			? []
			: [
					{
						field,
						before: entry.before[field],
						mine: next.patch[field],
						theirs: theirs[field],
					},
				],
	);
	const name = currentName(next);
	const taken = name !== entry.name && saved.has(name) ? { name } : undefined;
	return conflicts.length === 0 && taken === undefined
		? { ...carried(next), theirs }
		: {
				entry: next,
				outcome: "flagged",
				conflicts,
				theirs,
				...(taken === undefined ? {} : { taken }),
			};
}

// The names renames take that the target gives to another component.
function takenNames(
	record: DraftRecord,
	savedOf: (type: string) => ReadonlyMap<string, ComponentBody>,
): Set<string> {
	const names = new Set<string>();
	for (const entry of record.entries) {
		if (entry.op !== "update") continue;
		const name = currentName(entry);
		const saved = savedOf(entry.type);
		if (name !== entry.name && saved.has(entry.name) && saved.has(name))
			names.add(name);
	}
	return names;
}

export function planRebase(record: DraftRecord, atVersion: AtVersion): Rebase {
	const saved = new Map(
		[...atVersion.components].map(([type, bodies]) => [
			type,
			new Map(bodies.map((body) => [body.name, body])),
		]),
	);
	const savedOf = (type: string) => saved.get(type) ?? new Map();
	// A reference to a taken name may name the draft's component, not the target's,
	// until the rename's choice says which, so it is not yet already so.
	const taken = takenNames(record, savedOf);
	const pending = (value: unknown) =>
		typeof value === "string" && taken.has(value);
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
		return planUpdate(
			entry,
			saved,
			atVersion.typed.get(entry.type) ?? [],
			pending,
		);
	});
	return {
		target: atVersion.target,
		axis: atVersion.axis,
		items,
		typed: atVersion.typed,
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

// Each field's `before` is what the target holds.
function onTarget({ entry, theirs }: RebaseItem): DraftEntry {
	if (entry.op !== "update" || theirs === undefined) {
		return entry;
	}
	const before = { ...entry.before };
	for (const field of Object.keys(entry.patch)) {
		if (field in theirs) before[field] = theirs[field];
	}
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
	// A kept or dropped name takes back the references the rename moved onto the new
	// name, which the target gives to another component. A reference is let go only
	// where the target holds the old name, so each `before` is set first; what the
	// target then already holds goes.
	let named: Draft = {
		baseVersion: rebase.target,
		entries: rebase.items.map(onTarget),
	};
	for (const item of rebase.items) {
		if (
			item.scope !== undefined &&
			canKeepName(item) &&
			choices.get(entryId(item.entry)) !== undefined
		)
			named = revertName(named, item.entry, item.scope);
	}
	const entries = rebase.items.flatMap((item) => {
		const choice = choices.get(entryId(item.entry));
		if (leftOut(item, choice)) {
			return [];
		}
		let entry = withoutName(findEntry(named, item.entry), choice);
		if (entry?.op === "update" && item.theirs !== undefined)
			entry = without(
				entry,
				alreadySo(entry, item.theirs, rebase.typed.get(entry.type) ?? []),
			);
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
