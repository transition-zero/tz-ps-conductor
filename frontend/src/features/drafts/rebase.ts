import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	isSet,
	nextFreeName as nextFreeBigName,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import { sameDescription } from "@/features/constraints/constraint-draft";
import {
	type Attributes,
	currentName,
	type DeleteEntry,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findEntry,
	heldReferences,
	type IncomingField,
	namesThrough,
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
	constraintPart,
	type DraftRecord,
	followCreates,
	recordOf,
	renamesOf,
	seriesPart,
} from "@/features/drafts/record";
import {
	type AxisFingerprint,
	type AxisMatch,
	addressed,
	byComponent,
	changedSeries,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import { nextFreeName } from "@/features/forms/names";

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
	removed?: boolean;
	outcome: "carried" | "dropped" | "flagged";
	dropped?:
		| "axis-changed"
		| "axis-unverified"
		| "already-deleted"
		| "component-gone"
		| "create-taken"
		// A removal over a static value the target holds, which it would unset.
		| "scalar-at-target";
	changed?: "same" | "differs" | "unknown";
	// The create it rides on; dropping the create drops the series.
	create?: EntryKey;
	// Where only a cascade takes its component: the item once no cascade does.
	otherwise?: SeriesItem;
}

export type Retarget = { field: string; name: string; by: string };

export interface Rebase {
	target: string;
	axis: AxisFingerprint;
	items: RebaseItem[];
	series: SeriesItem[];
	typed: ReadonlyMap<string, readonly IncomingField[]>;
	componentTypes: ReadonlyMap<string, string>;
	// The rows each cascade delete is found in again once the choices apply.
	cascades: Pick<AtVersion, "components" | "references">;
}

type CascadeRows = Pick<
	AtVersion,
	"components" | "references" | "typed" | "drafted"
>;

// "rename" takes the taken name's `suggestion`, for a rename or a create; "keep" is a
// flagged series'.
export type Choice = "drop" | "keep-name" | "rename" | "keep";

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
			sameIn(entry, field)(theirs[field], mine)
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

// One past the highest `<name> N` held, ignoring case as the API compares constraint
// names.
const freeIgnoringCase = (name: string, held: readonly string[]) =>
	`${name}${nextFreeBigName(
		name.toLowerCase(),
		held.map((each) => each.toLowerCase()),
	).slice(name.toLowerCase().length)}`;

// A constraint's description is the same blank whether none or empty, as the API holds it.
const sameIn = (entry: DraftEntry, field: string) =>
	entry.type === CUSTOM_CONSTRAINTS && field === "description"
		? sameDescription
		: sameValue;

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
		sameIn(entry, field)(theirs[field], before[field]) ||
		(sameIn(entry, field)(theirs[field], entry.patch[field]) &&
			!pending.has(field))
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
	holds: (name: string, self?: string) => boolean,
): RebaseItem {
	const name = currentName(entry);
	const taken =
		name !== entry.name && holds(name, entry.name)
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

interface Candidate {
	key: EntryKey;
	// Its name once the draft's renames land.
	name: string;
	// The url token of the type its reference names.
	named: string;
}

// By the name a required reference holds, each component that holds it, over the
// target's rows with the draft's updates on them as Apply writes them, and the draft's
// creates of a name the target does not hold: Save sends every update and create before
// the deletes, so the server's cascade sees those rows. The row of each update in
// `eitherWay` is also taken as the target holds it, as Drop leaves it, and a draft
// reference to its new name as naming its old one, which either choice takes back. A
// create in `eitherWay` is taken under its name, as a free name would take it and the
// draft's references to it.
function candidatesOf(
	entries: readonly DraftEntry[],
	{ components, references, typed, drafted }: CascadeRows,
	eitherWay: ReadonlySet<string> = new Set(),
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
	const takenBack = new Map<string, Map<string, string>>();
	for (const entry of entries) {
		if (entry.op !== "update") continue;
		updates.set(entryId(entry), entry);
		if (!eitherWay.has(entryId(entry))) continue;
		const names = takenBack.get(entry.type) ?? new Map<string, string>();
		names.set(currentName(entry), entry.name);
		takenBack.set(entry.type, names);
	}
	const draftedRows = byName(drafted);
	const index = new Map<string, Candidate[]>();
	const add = (
		key: EntryKey,
		{ row, name, patched }: { row: Attributes; name: string; patched: boolean },
		fields: readonly {
			named: string;
			field: IncomingField;
			componentType: string;
		}[],
	) => {
		for (const attribute in row) {
			const value = row[attribute];
			if (typeof value !== "string") continue;
			for (const { named, field, componentType } of fields) {
				if (!namesThrough(row, attribute, field, componentType)) continue;
				const old = patched ? takenBack.get(named)?.get(value) : undefined;
				for (const each of old === undefined ? [value] : [value, old]) {
					const held = index.get(each) ?? [];
					held.push({ key, name, named });
					index.set(each, held);
				}
			}
		}
	};
	const holds = heldBy(components);
	for (const entry of entries) {
		const fields = fieldsOf.get(entry.type);
		if (
			entry.op !== "create" ||
			fields === undefined ||
			(holds(entry) && !eitherWay.has(entryId(entry)))
		)
			continue;
		add(
			{ type: entry.type, name: entry.name },
			{
				row: { ...entry.body, name: entry.name },
				name: entry.name,
				patched: true,
			},
			fields,
		);
	}
	for (const [type, fields] of fieldsOf) {
		for (const saved of components.get(type) ?? []) {
			const key = { type, name: saved.name };
			const update = updates.get(entryId(key));
			const rows: { row: ComponentBody; name: string; patched: boolean }[] =
				update === undefined
					? [{ row: saved, name: saved.name, patched: false }]
					: [
							{
								row: {
									...saved,
									...withDraftedTypes(
										update,
										typed.get(type) ?? [],
										draftedRows.get(type)?.get(saved.name),
										saved,
									).patch,
								},
								name: currentName(update),
								patched: true,
							},
							...(eitherWay.has(entryId(key))
								? [{ row: saved, name: saved.name, patched: false }]
								: []),
						];
			for (const row of rows) add(key, row, fields);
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

// By `entryId`, each entry whose choice decides what it names: a rename onto a name the
// target holds, of a row the target holds, and a create of a name the target holds.
export function choosableOntoHeld(
	entries: readonly DraftEntry[],
	components: ReadonlyMap<string, readonly ComponentBody[]>,
): Set<string> {
	const saved = byName(components);
	return new Set(
		entries.flatMap((entry) =>
			(entry.op === "update" &&
				currentName(entry) !== entry.name &&
				saved.get(entry.type)?.has(entry.name) &&
				saved.get(entry.type)?.has(currentName(entry))) ||
			(entry.op === "create" && saved.get(entry.type)?.has(entry.name))
				? [entryId(entry)]
				: [],
		),
	);
}

// Whether the rows hold a component, each type's names gathered once.
function heldBy(components: ReadonlyMap<string, readonly ComponentBody[]>) {
	const held = new Map<string, ReadonlySet<string>>();
	return ({ type, name }: EntryKey) => {
		let names = held.get(type);
		if (names === undefined) {
			names = new Set((components.get(type) ?? []).map((body) => body.name));
			held.set(type, names);
		}
		return names.has(name);
	};
}

export interface LandingCascades {
	landing: DeleteEntry[];
	// By `entryId`, the draft's creates a cascade takes, which Re-apply leaves out.
	creates: ReadonlyMap<string, EntryKey>;
}

// The deletes that land on the target, which holds their component. A cascade takes
// what it takes in the target's rows, and the referrers the draft stored that the
// target does not hold. Save sends the creates before the deletes, so the server's
// cascade would also take a create that requires what it deletes, directly or through
// another component: such a create is left out, and the cascades are found again
// without it.
export function landingCascades(
	{ entries }: { entries: readonly DraftEntry[] },
	rows: CascadeRows,
	eitherWay: ReadonlySet<string> = new Set(),
): LandingCascades {
	const first = landingOf(entries, rows, eitherWay);
	// A create of a name the target holds lands only once dropped, and the target's
	// component of that name is the one a cascade takes.
	const holds = heldBy(rows.components);
	const created = new Set(
		entries.flatMap((entry) =>
			entry.op === "create" && !holds(entry) ? [entryId(entry)] : [],
		),
	);
	const creates = new Map(
		first.flatMap((entry) =>
			entry.cascade
				? entry.referrers.flatMap((key) =>
						created.has(entryId(key)) ? [[entryId(key), key] as const] : [],
					)
				: [],
		),
	);
	if (creates.size === 0) return { landing: first, creates };
	return {
		landing: landingOf(
			entries.filter(
				(entry) => entry.op !== "create" || !creates.has(entryId(entry)),
			),
			rows,
			eitherWay,
		),
		creates,
	};
}

export const landingDeletes = (
	draft: { entries: readonly DraftEntry[] },
	rows: CascadeRows,
	eitherWay: ReadonlySet<string> = new Set(),
): DeleteEntry[] => landingCascades(draft, rows, eitherWay).landing;

function landingOf(
	entries: readonly DraftEntry[],
	rows: CascadeRows,
	eitherWay: ReadonlySet<string>,
): DeleteEntry[] {
	const holds = heldBy(rows.components);
	let candidates: ReadonlyMap<string, readonly Candidate[]> | undefined;
	return entries.flatMap((entry): DeleteEntry[] => {
		if (entry.op !== "delete" || !holds(entry)) return [];
		if (!entry.cascade) return [entry];
		candidates ??= candidatesOf(entries, rows, eitherWay);
		const taken = cascadeOf(entry, candidates);
		const ids = new Set(taken.map(entryId));
		const gone = entry.referrers.filter(
			(referrer) => !holds(referrer) && !ids.has(entryId(referrer)),
		);
		return [{ ...entry, referrers: [...taken, ...gone] }];
	});
}

// Whether the draft deletes a component, by its own delete or by a cascade. Its own
// delete counts whether or not the target holds it; a cascade, only while it is among
// the referrers of a delete that lands, and never for a component the draft creates: a
// cascade takes the target's row of that name, not the create.
export function seriesDeleted(
	{ baseVersion, entries }: Pick<Draft, "baseVersion" | "entries">,
	landing: readonly DeleteEntry[],
): (key: EntryKey) => "own" | "cascade" | undefined {
	const all: Draft = { baseVersion, entries };
	const landed: Draft = { baseVersion, entries: landing };
	const created = new Set(
		entries.flatMap((entry) => (entry.op === "create" ? [entryId(entry)] : [])),
	);
	return (key) => {
		const own = deletedBy(all, key);
		if (own !== undefined && own.type === key.type && own.name === key.name)
			return "own";
		return created.has(entryId(key)) || deletedBy(landed, key) === undefined
			? undefined
			: "cascade";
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
	const undeleted = (
		item: Pick<SeriesItem, "key" | "cells" | "whole">,
		removed = false,
	): SeriesItem => {
		const { type, component: name } = item.key;
		const entryKey = { type, name };
		// A removal holds no timestep, so another axis leaves it as it was.
		if (!removed && atVersion.series?.axis === "changed") {
			return { ...item, outcome: "dropped", dropped: "axis-changed" };
		}
		if (!removed && atVersion.series?.axis === "unverified") {
			return { ...item, outcome: "dropped", dropped: "axis-unverified" };
		}
		if (created.has(entryId(entryKey))) {
			return { ...item, outcome: "carried", create: entryKey };
		}
		const body = savedOf(type).get(name);
		if (body === undefined) {
			return { ...item, outcome: "dropped", dropped: "component-gone" };
		}
		if (removed && isSet(body, item.key.attribute)) {
			return { ...item, outcome: "dropped", dropped: "scalar-at-target" };
		}
		const changed =
			atVersion.series?.axis === "same"
				? atVersion.series.changed.get(seriesId(item.key))
				: undefined;
		return changed === false
			? { ...item, outcome: "carried", changed: "same" }
			: {
					...item,
					outcome: "flagged",
					changed: changed === true ? "differs" : "unknown",
				};
	};
	return changedSeries(seriesPart(record)).map(
		({
			type,
			attribute,
			component: name,
			cells,
			values,
			removed,
		}): SeriesItem => {
			const item = {
				key: { type, attribute, component: name },
				cells: Object.keys(cells).length,
				whole: values !== undefined,
				...(removed && { removed: true }),
			};
			switch (deleted({ type, name })) {
				case "own":
					return { ...item, outcome: "dropped", dropped: "already-deleted" };
				case "cascade":
					return {
						...item,
						outcome: "dropped",
						dropped: "already-deleted",
						otherwise: undeleted(item, removed),
					};
				default:
					return undeleted(item, removed);
			}
		},
	);
}

export function planRebase(
	record: DraftRecord,
	atVersion: AtVersion,
	landing: readonly DeleteEntry[] = landingDeletes(record, atVersion),
): Rebase {
	const saved = byName(atVersion.components);
	const savedOf = (type: string): ReadonlyMap<string, ComponentBody> =>
		saved.get(type) ?? new Map();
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
	const landingById = new Map(landing.map((entry) => [entryId(entry), entry]));
	const claimed = new Map<string, string[]>();
	// Custom constraints clash ignoring case, as the API compares their names; a
	// component's name is exact. `self` is the saved name a rename leaves, which a
	// rename of its case alone may take.
	const folded = (type: string) => type === CUSTOM_CONSTRAINTS;
	const holdsFor =
		(type: string) =>
		(name: string, self?: string): boolean => {
			if (!folded(type)) return savedOf(type).has(name);
			const wanted = name.toLowerCase();
			return [...savedOf(type).keys()].some(
				(each) => each !== self && each.toLowerCase() === wanted,
			);
		};
	const suggestFor = (type: string) => (name: string) => {
		const held = [
			...savedOf(type).keys(),
			...record.entries
				.filter((each) => each.type === type)
				.flatMap((each) => [each.name, currentName(each)]),
			...(claimed.get(type) ?? []),
		];
		const free = folded(type)
			? freeIgnoringCase(name, held)
			: nextFreeName(name, held);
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
			return noted(planDelete(entry, landingById.get(entryId(entry))));
		}
		if (entry.op === "create") {
			const scope = atVersion.scopes.get(entryId(entry));
			return noted(
				holdsFor(entry.type)(entry.name)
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
			holdsFor(entry.type),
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
		series: planSeries(record, atVersion, savedOf, landing),
		typed: atVersion.typed,
		componentTypes: atVersion.componentTypes,
		cascades: {
			components: atVersion.components,
			references: atVersion.references,
		},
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
	return (
		rebase.items.filter(
			(item) => !resolved(item, choices.get(entryId(item.entry))),
		).length +
		seriesAfter(rebase, choices).filter(
			(item) =>
				item.outcome === "flagged" &&
				choices.get(seriesId(item.key)) === undefined,
		).length
	);
}

export type SeriesLeftOut =
	| "axis-changed"
	| "dropped"
	| "axis-unverified"
	| "component-gone"
	| "create-dropped"
	| "scalar-at-target";

export function seriesLeftOut(
	item: SeriesItem,
	choices: Choices,
): SeriesLeftOut | undefined {
	if (item.dropped === "axis-changed" || item.dropped === "axis-unverified") {
		return item.dropped;
	}
	if (
		item.dropped === "component-gone" ||
		item.dropped === "scalar-at-target"
	) {
		return item.dropped;
	}
	if (item.dropped === "create-taken") {
		return "create-dropped";
	}
	if (item.create !== undefined && choices.get(entryId(item.create)) === "drop")
		return "create-dropped";
	return item.outcome === "flagged" &&
		choices.get(seriesId(item.key)) === "drop"
		? "dropped"
		: undefined;
}

export function seriesLeftOutCounts(
	rebase: Rebase,
	choices: Choices,
): ReadonlyMap<SeriesLeftOut, number> {
	const counts = new Map<SeriesLeftOut, number>();
	for (const item of seriesAfter(rebase, choices)) {
		const why = seriesLeftOut(item, choices);
		if (why !== undefined) counts.set(why, (counts.get(why) ?? 0) + 1);
	}
	return counts;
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

interface Landed {
	entries: ReadonlyMap<string, DraftEntry | undefined>;
	creates: ReadonlyMap<string, EntryKey>;
	dangling: ReadonlyMap<string, Retarget[]>;
}

// By `entryId`, each landed update's required references to a create a cascade takes,
// which then name nothing.
function referencesToTaken(
	entries: readonly DraftEntry[],
	creates: ReadonlyMap<string, EntryKey>,
	{ components, references }: Rebase["cascades"],
): Map<string, Retarget[]> {
	const notes = new Map<string, Retarget[]>();
	if (creates.size === 0) return notes;
	const taken = new Map<string, EntryKey[]>();
	for (const key of creates.values()) {
		taken.set(key.name, [...(taken.get(key.name) ?? []), key]);
	}
	const saved = byName(components);
	for (const entry of entries) {
		if (entry.op !== "update") continue;
		const row = {
			...saved.get(entry.type)?.get(entry.name),
			...entry.patch,
		};
		for (const [attribute, value] of Object.entries(entry.patch)) {
			if (typeof value !== "string") continue;
			for (const create of taken.get(value) ?? []) {
				const named = references.get(create.type);
				if (
					named?.incoming.some(
						(field) =>
							field.type === entry.type &&
							namesThrough(row, attribute, field, named.componentType),
					)
				) {
					const id = entryId(entry);
					notes.set(id, [
						...(notes.get(id) ?? []),
						{ field: attribute, name: value, by: entryId(create) },
					]);
				}
			}
		}
	}
	return notes;
}

const landings = new WeakMap<Rebase, Landed & { choices: Choices }>();

// By `entryId`, each item's entry as Apply writes it once the choices made so far
// apply, less what the target then already holds; undefined where that leaves nothing,
// or the item is left out. A field still awaiting a choice stays. A cascade delete takes
// what it takes in the rows those entries leave, and a create it takes is left out.
function landedWith(rebase: Rebase, choices: Choices): Landed {
	const known = landings.get(rebase);
	if (known?.choices === choices) return known;
	const entries = landedEntries(rebase, choices);
	const kept = [...entries.values()].flatMap((entry) =>
		entry === undefined ? [] : [entry],
	);
	let creates: ReadonlyMap<string, EntryKey> = new Map();
	let dangling: ReadonlyMap<string, Retarget[]> = new Map();
	if (kept.some((entry) => entry.op === "delete" && entry.cascade)) {
		// Each update already holds the type it writes, so none is taken from the base.
		const found = landingCascades(
			{ entries: kept },
			{ ...rebase.cascades, typed: rebase.typed, drafted: new Map() },
		);
		// A choice may land an entry under a free name; the results are keyed by item.
		const itemIds = new Map(
			[...entries].flatMap(([id, entry]) =>
				entry === undefined ? [] : [[entryId(entry), id] as const],
			),
		);
		const itemId = (id: string) => itemIds.get(id) ?? id;
		for (const entry of found.landing)
			entries.set(itemId(entryId(entry)), entry);
		creates = new Map(
			[...found.creates].map(([id, key]) => [itemId(id), key] as const),
		);
		for (const id of creates.keys()) entries.set(id, undefined);
		dangling = new Map(
			[...referencesToTaken(kept, found.creates, rebase.cascades)].map(
				([id, notes]) => [
					itemId(id),
					notes.map((note) => ({ ...note, by: itemId(note.by) })),
				],
			),
		);
	}
	const result = { entries, creates, dangling };
	landings.set(rebase, { choices, ...result });
	return result;
}

const landed = (rebase: Rebase, choices: Choices) =>
	landedWith(rebase, choices).entries;

// By `entryId`, the creates left out once the choices made so far apply, as a cascade
// delete of the draft would take them.
export const createsTaken = (
	rebase: Rebase,
	choices: Choices,
): ReadonlyMap<string, EntryKey> => landedWith(rebase, choices).creates;

// By `entryId`, as `RebaseItem.dangling`, each landed reference to a create
// `createsTaken` leaves out.
export const danglingAfter = (
	rebase: Rebase,
	choices: Choices,
): ReadonlyMap<string, Retarget[]> => landedWith(rebase, choices).dangling;

/**
 * The fields, by `[type, component]`, whose series a dropped removal leaves on the
 * target, so a value typed in its place would be written over a series.
 */
export function keptSeriesFields(
	rebase: Rebase,
	choices: Choices,
): ReadonlyMap<string, ReadonlySet<string>> {
	const kept = new Map<string, Set<string>>();
	for (const { key, removed } of rebase.series) {
		if (!removed || choices.get(seriesId(key)) !== "drop") continue;
		const id = JSON.stringify([key.type, key.component]);
		kept.set(id, (kept.get(id) ?? new Set()).add(key.attribute));
	}
	return kept;
}

function landedEntries(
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
	const keptSeries = keptSeriesFields(rebase, choices);
	return new Map(
		chosen.map(({ item, entry: placedEntry }) => {
			const id = entryId(item.entry);
			const kept =
				placedEntry?.op === "update"
					? keptSeries.get(JSON.stringify([placedEntry.type, placedEntry.name]))
					: undefined;
			const entry =
				placedEntry?.op === "update" && kept !== undefined
					? without(placedEntry, kept)
					: placedEntry;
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

// Each series item once the choices made so far apply, which may move a component onto
// or off a cascade's root.
export function seriesAfter(rebase: Rebase, choices: Choices): SeriesItem[] {
	const landing = landedWith(rebase, choices);
	const entries = [...landing.entries.values()];
	const deleted = seriesDeleted(
		{
			baseVersion: rebase.target,
			entries: rebase.items.map(({ entry }) => entry),
		},
		entries.flatMap((entry) => (entry?.op === "delete" ? [entry] : [])),
	);
	return rebase.series.map((item) => {
		const { key, cells, whole } = item;
		if (item.create !== undefined && landing.creates.has(entryId(item.create)))
			return { key, cells, whole, outcome: "dropped", dropped: "create-taken" };
		if (deleted({ type: key.type, name: key.component }) === undefined)
			return item.otherwise ?? item;
		return item.dropped === "already-deleted"
			? item
			: {
					key,
					cells,
					whole,
					outcome: "dropped",
					dropped: "already-deleted",
					otherwise: item,
				};
	});
}

// The whole draft on the target. A created component's series follow its create
// through a drop chosen here. An item left unresolved is left out.
export function applyRebase(
	record: DraftRecord,
	rebase: Rebase,
	choices: Choices,
): DraftRecord | undefined {
	const all = [...landed(rebase, choices).values()].flatMap((entry) =>
		entry === undefined ? [] : [entry],
	);
	const entries = all.filter((entry) => entry.type !== CUSTOM_CONSTRAINTS);
	const dropped = new Set(
		seriesAfter(rebase, choices).flatMap((item) =>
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
		...(record.seriesRemoved === undefined
			? {}
			: {
					removed:
						dropped.size === 0
							? record.seriesRemoved
							: kept(record.seriesRemoved),
				}),
	};
	const constraints = {
		baseVersion: rebase.target,
		entries: all.filter((entry) => entry.type === CUSTOM_CONSTRAINTS),
	};
	const next = followCreates(
		record,
		recordOf({ baseVersion: rebase.target, entries }, series, constraints),
		renamesOf(record, { entries }),
	);
	return recordOf(componentPart(next), seriesPart(next), constraintPart(next));
}
