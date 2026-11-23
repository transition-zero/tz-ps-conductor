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
	renameAll,
	sameType,
	sameValue,
	typedReferences,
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
import { nextFreeName } from "@/features/forms/names";

export const entryId = ({ type, name }: EntryKey) => `${type}/${name}`;

export interface AtVersion {
	target: string;
	axis: AxisFingerprint;
	// The touched types' components at the target, by url token.
	components: ReadonlyMap<string, readonly ComponentBody[]>;
	// The touched types' typed references, by url token.
	typed: ReadonlyMap<string, readonly IncomingField[]>;
	// The `component_type` of each type the draft updates, by url token.
	componentTypes: ReadonlyMap<string, string>;
	// By `entryId`, for each rename or create onto a name the target holds, and each
	// rename from a component the target removed: what can name it.
	scopes: ReadonlyMap<string, RenameScope>;
	// By url token, the rows at the draft's base version of each type an update sets a
	// typed reference of without its type field; none where that version is gone.
	drafted: ReadonlyMap<string, readonly ComponentBody[]>;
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
	// `suggestion`, for a rename or create, is the next name free on the target and in
	// the draft, and not claimed by another item's suggestion.
	taken?: { name: string; suggestion?: string };
	// For a rename that can keep its old name, or a create that can take a free name:
	// what moving it must rewrite.
	scope?: RenameScope;
	// For an update the target holds: its value of each field the draft patches, and of
	// the type field of each patched typed reference.
	theirs?: Attributes;
	// Each patched reference to a taken name, with the `entryId`s of the renames onto
	// it: until each one's choice is made, it may name the draft's component.
	pending?: ReadonlyMap<string, readonly string[]>;
	// Each field naming a name the draft can no longer take, which the target gives to
	// another component, with the `entryId` of the entry only Drop can answer.
	retargeted?: Retarget[];
	// As `retargeted`, for a name the target does not hold: after Drop it names nothing.
	dangling?: Retarget[];
}

type Retarget = { field: string; name: string; by: string };

export interface Rebase {
	target: string;
	axis: AxisFingerprint;
	items: RebaseItem[];
	typed: ReadonlyMap<string, readonly IncomingField[]>;
	componentTypes: ReadonlyMap<string, string>;
}

// "rename" takes the taken name's `suggestion`, for a rename or a create.
export type Choice = "drop" | "keep-name" | "rename";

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

// A saved component an entry renames away from.
type Renamed = { componentType: string; name: string };

// The patched fields the target already holds at the draft's value, but for the
// `unsettled` ones. A typed reference of a row the draft retypes, as `retypedFrom`'s
// saved type says, goes only with its type field: its text names another component
// under another type. A typed reference stays, type field and all, where it names a
// component the draft renames, whether or not the row is still retyped: Save renames
// first, and the cascade would move what the target holds. An earlier Re-apply leaves
// such a row no longer retyped.
function alreadySo(
	entry: UpdateEntry,
	theirs: Attributes,
	typed: readonly IncomingField[],
	{
		unsettled = new Set(),
		renamedFrom = [],
		retypedFrom = entry,
	}: {
		unsettled?: ReadonlySet<string>;
		renamedFrom?: readonly Renamed[];
		retypedFrom?: UpdateEntry;
	} = {},
): Set<string> {
	const held = heldReferences(
		{ ...entry, before: { ...entry.before, ...retypedFrom.before } },
		typed,
	);
	const same = new Set(
		Object.entries(entry.patch).flatMap(([field, mine]) =>
			field !== "name" &&
			field in theirs &&
			!unsettled.has(field) &&
			sameValue(theirs[field], mine)
				? [field]
				: [],
		),
	);
	// The type the target holds is the one Save's cascade follows.
	for (const { attribute, typeField } of typedReferences(entry, typed)) {
		if (
			renamedFrom.some(
				({ componentType, name }) =>
					name === entry.patch[attribute] &&
					sameType(componentType, theirs[typeField]),
			)
		) {
			same.delete(attribute);
			same.delete(typeField);
		}
	}
	for (const { attribute, typeField } of held) {
		if (!same.has(typeField)) same.delete(attribute);
	}
	return same;
}

const renamedFromOf = (
	entries: readonly DraftEntry[],
	componentTypes: ReadonlyMap<string, string>,
): Renamed[] =>
	entries.flatMap((entry) => {
		const componentType = componentTypes.get(entry.type);
		return entry.op === "update" &&
			currentName(entry) !== entry.name &&
			componentType !== undefined
			? [{ componentType, name: entry.name }]
			: [];
	});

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

// The patched typed references that name a component without the type to read it by.
// A clear names none.
export const untypedReferences = (
	entry: UpdateEntry,
	typed: readonly IncomingField[],
) =>
	typedReferences(entry, typed).filter(
		({ attribute, typeField }) =>
			!(typeField in entry.patch) && entry.patch[attribute] !== null,
	);

// A typed reference names a component of the type its row held when it was drafted,
// so where the target retyped the row, the draft keeps that type, as for a field both
// changed.
function withDraftedTypes(
	entry: UpdateEntry,
	typed: readonly IncomingField[],
	drafted: ComponentBody | undefined,
	theirs: Attributes,
): UpdateEntry {
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	for (const { typeField } of untypedReferences(entry, typed)) {
		const type = drafted?.[typeField];
		if (
			type === undefined ||
			type === null ||
			sameType(type, theirs[typeField])
		)
			continue;
		patch[typeField] = type;
		before[typeField] = type;
	}
	return { ...entry, patch, before };
}

function planUpdate(
	entry: UpdateEntry,
	saved: ReadonlyMap<string, ComponentBody>,
	typed: readonly IncomingField[],
	pending: ReadonlyMap<string, readonly string[]>,
	retargeted: readonly { field: string }[],
	renamedFrom: readonly Renamed[],
	drafted: ComponentBody | undefined,
	suggest: (name: string) => string,
): RebaseItem {
	const name = currentName(entry);
	const taken =
		name !== entry.name && saved.has(name)
			? { name, suggestion: suggest(name) }
			: undefined;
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
		[
			...Object.keys(entry.patch).filter((field) => field !== "name"),
			...typedReferences(entry, typed).map(({ typeField }) => typeField),
		].map((field) => [field, body[field] ?? null]),
	);
	const typedAsDrafted = withDraftedTypes(entry, typed, drafted, theirs);
	const unsettled = new Set([
		...pending.keys(),
		...retargeted.map(({ field }) => field),
	]);
	const next = without(
		typedAsDrafted,
		alreadySo(typedAsDrafted, theirs, typed, { unsettled, renamedFrom }),
	);
	if (next === undefined) {
		return dropped(entry, "already-applied");
	}
	const held = new Map([...pending].filter(([field]) => field in next.patch));
	const conflicts = conflictsOf(
		next,
		typedAsDrafted.before,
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

// A name only Drop can answer: a create's onto a name the target holds, or a rename's
// from a component the target removed.
function dropOnlyName(
	entry: DraftEntry,
	saved: ReadonlyMap<string, ComponentBody>,
): string | undefined {
	if (entry.op === "create")
		return saved.has(entry.name) ? entry.name : undefined;
	if (entry.op !== "update") return undefined;
	const name = currentName(entry);
	return name !== entry.name && !saved.has(entry.name) ? name : undefined;
}

// By `entryId`, each draft reference to a name only Drop can answer, which then names
// the target's component of that name, or nothing where the target holds none. Read
// before any field is found already so, which would hide it.
function retargetsOf(
	draft: Draft,
	savedOf: (type: string) => ReadonlyMap<string, ComponentBody>,
	scopes: ReadonlyMap<string, RenameScope>,
): Map<string, (Retarget & { held: boolean })[]> {
	const notes = new Map<string, (Retarget & { held: boolean })[]>();
	for (const entry of draft.entries) {
		const saved = savedOf(entry.type);
		const name = dropOnlyName(entry, saved);
		const scope = scopes.get(entryId(entry));
		if (name === undefined || scope === undefined) continue;
		for (const { key, attribute } of referencesTo(draft, entry, scope)) {
			const id = entryId(key);
			notes.set(id, [
				...(notes.get(id) ?? []),
				{ field: attribute, name, by: entryId(entry), held: saved.has(name) },
			]);
		}
	}
	return notes;
}

const byName = (rows: ReadonlyMap<string, readonly ComponentBody[]>) =>
	new Map(
		[...rows].map(([type, bodies]) => [
			type,
			new Map(bodies.map((body) => [body.name, body])),
		]),
	);

export function planRebase(record: DraftRecord, atVersion: AtVersion): Rebase {
	const saved = byName(atVersion.components);
	const savedOf = (type: string) => saved.get(type) ?? new Map();
	const drafted = byName(atVersion.drafted);
	const draftedOf = (type: string, name: string) =>
		drafted.get(type)?.get(name);
	const draft: Draft = {
		baseVersion: atVersion.target,
		entries: record.entries,
	};
	const pending = pendingReferences(draft, savedOf, atVersion.scopes);
	// Judged by the type each typed reference keeps on Apply, not the target's.
	const retargets = retargetsOf(
		{
			...draft,
			entries: draft.entries.map((entry) =>
				entry.op === "update"
					? withDraftedTypes(
							entry,
							atVersion.typed.get(entry.type) ?? [],
							draftedOf(entry.type, entry.name),
							savedOf(entry.type).get(entry.name) ?? {},
						)
					: entry,
			),
		},
		savedOf,
		atVersion.scopes,
	);
	const renamedFrom = renamedFromOf(record.entries, atVersion.componentTypes);
	const claimed = new Map<string, string[]>();
	const suggestFor = (type: string) => (name: string) => {
		const free = nextFreeName(name, [
			...savedOf(type).keys(),
			...record.entries
				.filter((each) => each.type === type)
				.flatMap((each) => [each.name, currentName(each)]),
			...(claimed.get(type) ?? []),
		]);
		claimed.set(type, [...(claimed.get(type) ?? []), free]);
		return free;
	};
	const items = record.entries.map((entry): RebaseItem => {
		const saved = savedOf(entry.type);
		const notes = retargets.get(entryId(entry));
		const retargeted = notes?.flatMap(({ held, ...note }) =>
			held ? [note] : [],
		);
		const dangling = notes?.flatMap(({ held, ...note }) =>
			held ? [] : [note],
		);
		// A row the target removed goes with Drop, naming nothing.
		const noted = (item: RebaseItem): RebaseItem =>
			notes === undefined || item.gone
				? item
				: {
						...item,
						...(retargeted?.length ? { retargeted } : {}),
						...(dangling?.length ? { dangling } : {}),
					};
		if (entry.op === "delete") {
			return noted(planDelete(entry, saved));
		}
		if (entry.op === "create") {
			const scope = atVersion.scopes.get(entryId(entry));
			return noted(
				saved.has(entry.name)
					? {
							entry,
							outcome: "flagged",
							conflicts: [],
							taken: {
								name: entry.name,
								suggestion: suggestFor(entry.type)(entry.name),
							},
							...(scope === undefined ? {} : { scope }),
						}
					: carried(entry),
			);
		}
		const item = planUpdate(
			entry,
			saved,
			atVersion.typed.get(entry.type) ?? [],
			pending.get(entryId(entry)) ?? new Map(),
			notes ?? [],
			renamedFrom,
			draftedOf(entry.type, entry.name),
			suggestFor(entry.type),
		);
		const scope = atVersion.scopes.get(entryId(entry));
		return noted(
			canKeepName(item) && scope !== undefined ? { ...item, scope } : item,
		);
	});
	return {
		target: atVersion.target,
		axis: atVersion.axis,
		items,
		typed: atVersion.typed,
		componentTypes: atVersion.componentTypes,
	};
}

// An item that cannot land on the target as it is.
export const needsChoice = (item: RebaseItem) =>
	item.gone === true || item.taken !== undefined;

// A rename onto a name the target holds can keep the old name, and its other fields.
export const canKeepName = (item: RebaseItem) =>
	item.taken !== undefined && item.entry.op === "update" && !item.gone;

// A rename or create onto a name the target holds can take the next free name.
export const canRename = (item: RebaseItem) =>
	item.taken?.suggestion !== undefined &&
	item.entry.op !== "delete" &&
	!item.gone;

function resolved(item: RebaseItem, choice: Choice | undefined): boolean {
	return (
		!needsChoice(item) ||
		choice === "drop" ||
		(choice === "keep-name" && canKeepName(item)) ||
		(choice === "rename" && canRename(item))
	);
}

// The notes on a reference to a name only Drop can answer, less those of a create
// that takes a free name, which its references follow.
export const stillNamed = (
	notes: readonly Retarget[] | undefined,
	choices: Choices,
) => (notes ?? []).filter(({ by }) => choices.get(by) !== "rename");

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
// name, which the target gives to another component; a free name takes them on to it,
// as it takes a create and the references to it.
// A reference is let go only where the target holds the old name, so each `before` is
// set first.
function withChoices(rebase: Rebase, choices: Choices): Draft {
	return renameAll(
		{ baseVersion: rebase.target, entries: rebase.items.map(onTarget) },
		rebase.items.flatMap((item) => {
			const choice = choices.get(entryId(item.entry));
			const { scope, taken } = item;
			if (scope === undefined || choice === undefined) return [];
			if (choice === "rename") {
				return canRename(item) && taken?.suggestion !== undefined
					? [{ key: item.entry, to: taken.suggestion, scope }]
					: [];
			}
			return canKeepName(item)
				? [{ key: item.entry, to: item.entry.name, scope }]
				: [];
		}),
	);
}

// A create that took a free name is found under it.
function placed(draft: Draft, item: RebaseItem, choice: Choice | undefined) {
	const { entry, taken } = item;
	return entry.op === "create" &&
		choice === "rename" &&
		taken?.suggestion !== undefined
		? findEntry(draft, { type: entry.type, name: taken.suggestion })
		: findEntry(draft, entry);
}

// By `entryId`, each item's entry as Apply writes it once the choices made so far
// apply, less what the target then already holds; undefined where that leaves nothing,
// or the item is left out. A field still awaiting a choice stays.
function landed(
	rebase: Rebase,
	choices: Choices,
): Map<string, DraftEntry | undefined> {
	const named = withChoices(rebase, choices);
	const unchosen = (id: string) => choices.get(id) === undefined;
	const chosen = rebase.items.map((item) => {
		const choice = choices.get(entryId(item.entry));
		return {
			item,
			entry: leftOut(item, choice)
				? undefined
				: withoutName(placed(named, item, choice), choice),
		};
	});
	const renamedFrom = renamedFromOf(
		chosen.flatMap(({ entry }) => (entry === undefined ? [] : [entry])),
		rebase.componentTypes,
	);
	return new Map(
		chosen.map(({ item, entry }) => {
			const id = entryId(item.entry);
			if (
				entry?.op !== "update" ||
				item.entry.op !== "update" ||
				item.theirs === undefined
			)
				return [id, entry];
			const unsettled = new Set([
				...[...(item.pending ?? [])].flatMap(([field, renames]) =>
					renames.some(unchosen) ? [field] : [],
				),
				...[...(item.retargeted ?? []), ...(item.dangling ?? [])].flatMap(
					({ field, by }) => (unchosen(by) ? [field] : []),
				),
			]);
			return [
				id,
				without(
					entry,
					alreadySo(entry, item.theirs, rebase.typed.get(entry.type) ?? [], {
						unsettled,
						renamedFrom,
						retypedFrom: item.entry,
					}),
				),
			];
		}),
	);
}

// `landed`, with the draft's `before`.
export function chosenEntries(
	rebase: Rebase,
	choices: Choices,
): ReadonlyMap<string, DraftEntry | undefined> {
	const entries = landed(rebase, choices);
	return new Map(
		rebase.items.map(({ entry }) => {
			const now = entries.get(entryId(entry));
			if (now?.op !== "update" || entry.op !== "update")
				return [entryId(entry), now];
			const before = { ...now.before };
			for (const field of Object.keys(now.patch))
				if (field in entry.before) before[field] = entry.before[field];
			return [entryId(entry), { ...now, before }];
		}),
	);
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
	const entries = [...landed(rebase, choices).values()].flatMap((entry) =>
		entry === undefined ? [] : [entry],
	);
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
