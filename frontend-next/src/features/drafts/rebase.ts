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
	referencesTo,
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
	// By `entryId`, for each rename or create onto a name the target holds: what can
	// name it.
	scopes: ReadonlyMap<string, RenameScope>;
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
	// Each patched reference to a taken name, with the `entryId`s of the renames onto
	// it: until each one's choice is made, it may name the draft's component.
	pending?: ReadonlyMap<string, readonly string[]>;
	// Each field naming a name the draft can no longer take, which the target gives to
	// another component.
	retargeted?: { field: string; name: string }[];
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
// of a row the draft retypes, as `retypedFrom`'s saved type says, goes only with its
// type field: its text names another component under another type. It stays, type
// field and all, where it names a component the draft renames: Save renames first, and
// the cascade would move what the target holds.
function alreadySo(
	entry: UpdateEntry,
	theirs: Attributes,
	typed: readonly IncomingField[],
	{
		pending = new Map(),
		renamedFrom = new Set(),
		retypedFrom = entry,
	}: {
		pending?: ReadonlyMap<string, unknown>;
		renamedFrom?: ReadonlySet<unknown>;
		retypedFrom?: UpdateEntry;
	} = {},
): Set<string> {
	const held = heldReferences(
		{ ...entry, before: { ...entry.before, ...retypedFrom.before } },
		typed,
	);
	const typeFields = new Set(held.map(({ typeField }) => typeField));
	const same = new Set(
		Object.entries(entry.patch).flatMap(([field, mine]) =>
			field !== "name" &&
			field in theirs &&
			!pending.has(field) &&
			(typeFields.has(field) ? sameType : sameValue)(theirs[field], mine)
				? [field]
				: [],
		),
	);
	for (const { attribute, typeField } of held) {
		if (renamedFrom.has(entry.patch[attribute])) {
			same.delete(attribute);
			same.delete(typeField);
		} else if (!same.has(typeField)) same.delete(attribute);
	}
	return same;
}

// The saved names the entries rename away from.
const renamedFromOf = (entries: readonly DraftEntry[]) =>
	new Set(
		entries.flatMap((entry) =>
			entry.op === "update" && currentName(entry) !== entry.name
				? [entry.name]
				: [],
		),
	);

// A field the target already holds at the draft's value clashes only while a rename's
// choice may yet say that value names another component.
function conflictsOf(
	entry: UpdateEntry,
	before: Attributes,
	theirs: Attributes,
	pending: ReadonlySet<string>,
): FieldConflict[] {
	return Object.keys(entry.patch).flatMap((field) =>
		field === "name" ||
		!(field in theirs) ||
		sameValue(theirs[field], before[field]) ||
		(sameValue(theirs[field], entry.patch[field]) && !pending.has(field))
			? []
			: [
					{
						field,
						before: before[field],
						mine: entry.patch[field],
						theirs: theirs[field],
					},
				],
	);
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
	pending: ReadonlyMap<string, readonly string[]>,
	renamedFrom: ReadonlySet<string>,
): RebaseItem {
	const name = currentName(entry);
	const taken = name !== entry.name && saved.has(name) ? { name } : undefined;
	const body = saved.get(entry.name);
	if (body === undefined) {
		return {
			entry,
			outcome: "flagged",
			conflicts: [],
			gone: true,
			...(taken === undefined ? {} : { taken }),
		};
	}
	const theirs = Object.fromEntries(
		Object.keys(entry.patch)
			.filter((field) => field !== "name")
			.map((field) => [field, body[field] ?? null]),
	);
	const next = without(
		entry,
		alreadySo(entry, theirs, typed, { pending, renamedFrom }),
	);
	if (next === undefined) {
		return dropped(entry, "already-applied");
	}
	const held = new Map([...pending].filter(([field]) => field in next.patch));
	const conflicts = conflictsOf(
		next,
		entry.before,
		theirs,
		new Set(held.keys()),
	);
	return {
		...(conflicts.length === 0 && taken === undefined
			? carried(next)
			: { entry: next, outcome: "flagged" as const, conflicts }),
		theirs,
		...(held.size === 0 ? {} : { pending: held }),
		...(taken === undefined ? {} : { taken }),
	};
}

// By `entryId`, each entry's references to a name a rename takes from a component the
// target holds, which the target gives to another.
function pendingReferences(
	draft: Draft,
	savedOf: (type: string) => ReadonlyMap<string, ComponentBody>,
	scopes: ReadonlyMap<string, RenameScope>,
): Map<string, Map<string, string[]>> {
	const pending = new Map<string, Map<string, string[]>>();
	for (const entry of draft.entries) {
		if (entry.op !== "update") continue;
		const name = currentName(entry);
		const saved = savedOf(entry.type);
		const scope = scopes.get(entryId(entry));
		if (
			name === entry.name ||
			!saved.has(entry.name) ||
			!saved.has(name) ||
			scope === undefined
		)
			continue;
		for (const { key, attribute } of referencesTo(draft, entry, scope)) {
			const fields = pending.get(entryId(key)) ?? new Map<string, string[]>();
			pending.set(entryId(key), fields);
			fields.set(attribute, [...(fields.get(attribute) ?? []), entryId(entry)]);
		}
	}
	return pending;
}

// A name only Drop can answer, a create's or a rename's from a component the target
// removed, names the target's component in every draft reference to it.
function withRetargets(
	items: RebaseItem[],
	target: string,
	scopes: ReadonlyMap<string, RenameScope>,
): RebaseItem[] {
	const draft: Draft = {
		baseVersion: target,
		entries: items.map(({ entry }) => entry),
	};
	const notes = new Map<string, { field: string; name: string }[]>();
	for (const item of items) {
		const scope = scopes.get(entryId(item.entry));
		if (item.taken === undefined || canKeepName(item) || scope === undefined)
			continue;
		for (const { key, attribute } of referencesTo(draft, item.entry, scope)) {
			const id = entryId(key);
			notes.set(id, [
				...(notes.get(id) ?? []),
				{ field: attribute, name: item.taken.name },
			]);
		}
	}
	return items.map((item) => {
		const retargeted = notes.get(entryId(item.entry));
		return retargeted === undefined ? item : { ...item, retargeted };
	});
}

export function planRebase(record: DraftRecord, atVersion: AtVersion): Rebase {
	const saved = new Map(
		[...atVersion.components].map(([type, bodies]) => [
			type,
			new Map(bodies.map((body) => [body.name, body])),
		]),
	);
	const savedOf = (type: string) => saved.get(type) ?? new Map();
	const pending = pendingReferences(
		{ baseVersion: atVersion.target, entries: record.entries },
		savedOf,
		atVersion.scopes,
	);
	const renamedFrom = renamedFromOf(record.entries);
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
		const item = planUpdate(
			entry,
			saved,
			atVersion.typed.get(entry.type) ?? [],
			pending.get(entryId(entry)) ?? new Map(),
			renamedFrom,
		);
		const scope = atVersion.scopes.get(entryId(entry));
		return canKeepName(item) && scope !== undefined ? { ...item, scope } : item;
	});
	return {
		target: atVersion.target,
		axis: atVersion.axis,
		items: withRetargets(items, atVersion.target, atVersion.scopes),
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

// A kept or dropped name takes back the references the rename moved onto the new
// name, which the target gives to another component. A reference is let go only where
// the target holds the old name, so each `before` is set first.
function withChoices(rebase: Rebase, choices: Choices): Draft {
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
	return named;
}

// By `entryId`, each item's clashes once the rename choices made so far apply.
export function conflictsWith(
	rebase: Rebase,
	choices: Choices,
): ReadonlyMap<string, FieldConflict[]> {
	const named = withChoices(rebase, choices);
	return new Map(
		rebase.items.map((item) => {
			const id = entryId(item.entry);
			const { entry, theirs } = item;
			if (entry.op !== "update" || theirs === undefined)
				return [id, item.conflicts];
			const now = findEntry(named, entry);
			if (now?.op !== "update") return [id, []];
			const pending = new Set(
				[...(item.pending ?? [])].flatMap(([field, renames]) =>
					renames.some((rename) => choices.get(rename) === undefined)
						? [field]
						: [],
				),
			);
			return [id, conflictsOf(now, entry.before, theirs, pending)];
		}),
	);
}

// The whole draft on the target, its series carried as they are. A created
// component's series follow its create through a drop chosen here. An item left
// unresolved is left out.
export function applyRebase(
	record: DraftRecord,
	rebase: Rebase,
	choices: Choices,
): DraftRecord | undefined {
	const named = withChoices(rebase, choices);
	const chosen = rebase.items.flatMap((item) => {
		const choice = choices.get(entryId(item.entry));
		const entry = leftOut(item, choice)
			? undefined
			: withoutName(findEntry(named, item.entry), choice);
		return entry === undefined ? [] : [{ item, entry }];
	});
	// What the target then already holds goes.
	const renamedFrom = renamedFromOf(chosen.map(({ entry }) => entry));
	const entries = chosen.flatMap(({ item, entry }) => {
		if (
			entry.op !== "update" ||
			item.entry.op !== "update" ||
			item.theirs === undefined
		)
			return [entry];
		const next = without(
			entry,
			alreadySo(entry, item.theirs, rebase.typed.get(entry.type) ?? [], {
				renamedFrom,
				retypedFrom: item.entry,
			}),
		);
		return next === undefined ? [] : [next];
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
