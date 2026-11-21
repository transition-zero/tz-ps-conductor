import type {
	ComponentBatch,
	ComponentBody,
	ComponentOperation,
} from "@tz-ps-conductor/sdk/generated/model";

// `type` is the url token; `name` is the component's name in the saved version, or a
// create's own name, whatever the draft renames it to.
export interface EntryKey {
	type: string;
	name: string;
}

export type Attributes = Record<string, unknown>;

export interface UpdateEntry extends EntryKey {
	op: "update";
	patch: Attributes;
	// Each patched field's saved value, null where the component left it unset.
	before: Attributes;
}

export interface CreateEntry extends EntryKey {
	op: "create";
	body: Attributes;
}

export interface DeleteEntry extends EntryKey {
	op: "delete";
	cascade: boolean;
	referrers: readonly EntryKey[];
}

export type DraftEntry = UpdateEntry | CreateEntry | DeleteEntry;

export interface Draft {
	baseVersion: string;
	entries: readonly DraftEntry[];
}

export function emptyDraft(baseVersion: string): Draft {
	return { baseVersion, entries: [] };
}

export const sameKey = (a: EntryKey, b: EntryKey) =>
	a.type === b.type && a.name === b.name;

type ByKey<T> = Map<string, Map<string, T>>;

interface DraftIndex {
	entries: ByKey<DraftEntry>;
	deletes: ByKey<DeleteEntry>;
}

// Built once per entries array, which an edit replaces rather than changes, so a save
// looking up thousands of keys does not scan the entries for each.
const indexes = new WeakMap<readonly DraftEntry[], DraftIndex>();

function addFirst<T>(into: ByKey<T>, { type, name }: EntryKey, value: T) {
	const names = into.get(type) ?? new Map<string, T>();
	into.set(type, names);
	if (!names.has(name)) names.set(name, value);
}

function indexOf(draft: Draft): DraftIndex {
	const known = indexes.get(draft.entries);
	if (known !== undefined) return known;
	const index: DraftIndex = { entries: new Map(), deletes: new Map() };
	for (const entry of draft.entries) {
		addFirst(index.entries, entry, entry);
		if (entry.op === "delete") addFirst(index.deletes, entry, entry);
	}
	// Cascades second: a component's own delete wins over a cascade that also takes it.
	for (const entry of draft.entries) {
		if (entry.op === "delete" && entry.cascade) {
			for (const referrer of entry.referrers) {
				addFirst(index.deletes, referrer, entry);
			}
		}
	}
	indexes.set(draft.entries, index);
	return index;
}

export function findEntry(draft: Draft, key: EntryKey): DraftEntry | undefined {
	return indexOf(draft).entries.get(key.type)?.get(key.name);
}

export function currentName(entry: DraftEntry): string {
	return entry.op === "update" && typeof entry.patch.name === "string"
		? entry.patch.name
		: entry.name;
}

export function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) {
		return true;
	}
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null
	) {
		return false;
	}
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	return (
		aKeys.length === bKeys.length &&
		aKeys.every((key) =>
			sameValue(
				(a as Record<string, unknown>)[key],
				(b as Record<string, unknown>)[key],
			),
		)
	);
}

function replaceEntry(
	draft: Draft,
	key: EntryKey,
	next: DraftEntry | undefined,
): Draft {
	const index = draft.entries.findIndex((entry) => sameKey(entry, key));
	const held = draft.entries[index];
	// The same draft back, so a change that changes nothing records no Undo step.
	if (held === undefined ? next === undefined : sameValue(held, next)) {
		return draft;
	}
	const entries = [...draft.entries];
	if (index === -1) {
		if (next !== undefined) {
			entries.push(next);
		}
	} else if (next === undefined) {
		entries.splice(index, 1);
	} else {
		entries[index] = next;
	}
	return { ...draft, entries };
}

function withFields(
	entry: UpdateEntry | undefined,
	key: EntryKey,
	values: ReadonlyMap<string, unknown>,
	saved: ComponentBody | undefined,
): UpdateEntry | undefined {
	const patch = { ...entry?.patch };
	const befores = { ...entry?.before };
	for (const [field, value] of values) {
		const before = field in befores ? befores[field] : (saved?.[field] ?? null);
		if (sameValue(value, before)) {
			delete patch[field];
			delete befores[field];
		} else {
			patch[field] = value;
			befores[field] = before;
		}
	}
	return Object.keys(patch).length === 0
		? undefined
		: { op: "update", ...key, patch, before: befores };
}

const withField = (
	entry: UpdateEntry | undefined,
	key: EntryKey,
	field: string,
	value: unknown,
	saved: ComponentBody | undefined,
) => withFields(entry, key, new Map([[field, value]]), saved);

function edited(
	entry: DraftEntry | undefined,
	key: EntryKey,
	values: ReadonlyMap<string, unknown>,
	saved: ComponentBody | undefined,
): DraftEntry | undefined {
	if (entry?.op === "delete") {
		return entry;
	}
	if (entry?.op === "create") {
		const body = { ...entry.body };
		for (const [field, value] of values) {
			if (value === null) {
				delete body[field];
			} else {
				body[field] = value;
			}
		}
		return { ...entry, body };
	}
	return withFields(entry, key, values, saved);
}

// `value` null resets the field to its default. `saved` is the component as the base
// version holds it, undefined for one the draft creates.
export function editField(
	draft: Draft,
	key: EntryKey,
	field: string,
	value: unknown,
	saved: ComponentBody | undefined,
): Draft {
	const entry = findEntry(draft, key);
	if (entry?.op === "delete") {
		return draft;
	}
	return replaceEntry(
		draft,
		key,
		edited(entry, key, new Map([[field, value]]), saved),
	);
}

export interface FieldEdit {
	name: string;
	field: string;
	value: unknown;
	saved: ComponentBody | undefined;
}

// As `editField` for each edit in turn, in one pass over the draft's entries.
export function editFields(
	draft: Draft,
	type: string,
	edits: readonly FieldEdit[],
): Draft {
	const byName = new Map<
		string,
		{ saved: ComponentBody | undefined; values: Map<string, unknown> }
	>();
	for (const { name, field, value, saved } of edits) {
		const held = byName.get(name) ?? { saved, values: new Map() };
		held.values.set(field, value);
		byName.set(name, held);
	}
	const entries: DraftEntry[] = [];
	for (const entry of draft.entries) {
		const held = entry.type === type ? byName.get(entry.name) : undefined;
		if (held === undefined) {
			entries.push(entry);
			continue;
		}
		byName.delete(entry.name);
		const next = edited(
			entry,
			{ type, name: entry.name },
			held.values,
			held.saved,
		);
		if (next !== undefined) entries.push(next);
	}
	for (const [name, { saved, values }] of byName) {
		const next = edited(undefined, { type, name }, values, saved);
		if (next !== undefined) entries.push(next);
	}
	return { ...draft, entries };
}

// `key` is the entry key's name; `saved` is the component as the base version holds
// it, absent for one the draft creates.
export interface DraftRow {
	key: string;
	body: ComponentBody;
	saved?: ComponentBody;
	status?: "created" | "updated" | "deleted";
	changed: readonly string[];
}

// A field, of any type, whose value names a component of the renamed type. A port
// family's `pattern` is the family's own, which each member's whole name matches;
// a plain field's is null. `typeFromField` names the sibling field that holds the
// type the value names, as a Shape's `component` does for its `idx`.
export interface IncomingField {
	type: string;
	field: string;
	pattern: string | null;
	typeFromField: string | null;
}

// What a rename needs to know of the network beyond the draft: the fields that can
// name a component of the renamed type, that type's `component_type`, and each saved
// component, which tells a `typeFromField` an update does not patch.
export interface RenameScope {
	incoming: readonly IncomingField[];
	componentType: string;
	savedOf: (type: string, name: string) => ComponentBody | undefined;
}

// As the backend matches them, so a `type_from_field` written ` bus ` names `Bus`.
const sameTypeName = (a: string, b: string) =>
	a.trim().toLowerCase() === b.trim().toLowerCase();

function namesTheType(attribute: string, incoming: IncomingField): boolean {
	return incoming.pattern === null
		? attribute === incoming.field
		: new RegExp(incoming.pattern).test(attribute);
}

function rewrite(
	attributes: Attributes,
	type: string,
	from: string,
	to: string,
	scope: RenameScope,
	// The component's attributes as the draft leaves them, which hold each field's type.
	held: Attributes,
): Attributes {
	const fields = scope.incoming.filter((field) => field.type === type);
	const namesTheRenamed = (field: IncomingField) => {
		if (field.typeFromField === null) return true;
		const chosen = held[field.typeFromField];
		return (
			typeof chosen === "string" && sameTypeName(chosen, scope.componentType)
		);
	};
	let rewritten: Attributes | undefined;
	for (const [attribute, value] of Object.entries(attributes)) {
		if (
			value === from &&
			fields.some(
				(field) => namesTheType(attribute, field) && namesTheRenamed(field),
			)
		) {
			rewritten ??= { ...attributes };
			rewritten[attribute] = to;
		}
	}
	return rewritten ?? attributes;
}

function withoutNoOps(entry: UpdateEntry, patch: Attributes): UpdateEntry[] {
	const kept = Object.entries(patch).filter(
		([field, value]) => !sameValue(value, entry.before[field]),
	);
	if (kept.length === 0) {
		return [];
	}
	const before = Object.fromEntries(
		kept.map(([field]) => [field, entry.before[field]]),
	);
	return [{ ...entry, patch: Object.fromEntries(kept), before }];
}

function rewriteReferences(
	draft: Draft,
	renamed: EntryKey,
	from: string,
	to: string,
	scope: RenameScope,
): Draft {
	if (from === to) {
		return draft;
	}
	return {
		...draft,
		entries: draft.entries.flatMap((entry) => {
			if (sameKey(entry, renamed)) {
				return [entry];
			}
			if (entry.op === "create") {
				const body = rewrite(
					entry.body,
					entry.type,
					from,
					to,
					scope,
					entry.body,
				);
				return [body === entry.body ? entry : { ...entry, body }];
			}
			if (entry.op === "update") {
				const held = {
					...scope.savedOf(entry.type, entry.name),
					...entry.patch,
				};
				const patch = rewrite(entry.patch, entry.type, from, to, scope, held);
				return patch === entry.patch ? [entry] : withoutNoOps(entry, patch);
			}
			return [entry];
		}),
	};
}

// A reference to the old name inside another draft entry follows the rename. The
// server rewrites saved components itself.
export function renameComponent(
	draft: Draft,
	key: EntryKey,
	newName: string,
	saved: ComponentBody | undefined,
	scope: RenameScope,
): Draft {
	const entry = findEntry(draft, key);
	if (entry?.op === "delete") {
		return draft;
	}
	const from = entry === undefined ? key.name : currentName(entry);
	const rewritten = rewriteReferences(draft, key, from, newName, scope);
	if (entry?.op === "create") {
		return replaceEntry(rewritten, key, { ...entry, name: newName });
	}
	return replaceEntry(
		rewritten,
		key,
		withField(entry, key, "name", newName, saved),
	);
}

// The types whose saved components a rename of `key` must read: those of a drafted
// update whose patch names the renamed component in a `typeFromField` field, but not
// the type that field names.
export function savedNeeded(
	draft: Draft,
	key: EntryKey,
	incoming: readonly IncomingField[],
): Set<string> {
	const entry = findEntry(draft, key);
	const from = entry === undefined ? key.name : currentName(entry);
	const needed = new Set<string>();
	for (const each of draft.entries) {
		if (each.op !== "update" || sameKey(each, key)) continue;
		const names = incoming.some(
			(field) =>
				field.type === each.type &&
				field.typeFromField !== null &&
				!(field.typeFromField in each.patch) &&
				Object.entries(each.patch).some(
					([attribute, value]) =>
						value === from && namesTheType(attribute, field),
				),
		);
		if (names) needed.add(each.type);
	}
	return needed;
}

export function revertName(
	draft: Draft,
	key: EntryKey,
	scope: RenameScope,
): Draft {
	const entry = findEntry(draft, key);
	if (entry?.op !== "update" || !("name" in entry.patch)) {
		return draft;
	}
	return renameComponent(draft, key, key.name, undefined, scope);
}

// A rename is taken back with `revertName`, which takes its references back too.
export function revertField(draft: Draft, key: EntryKey, field: string): Draft {
	const entry = findEntry(draft, key);
	if (entry?.op !== "update" || !(field in entry.patch)) {
		return draft;
	}
	return replaceEntry(
		draft,
		key,
		withField(entry, key, field, entry.before[field], undefined),
	);
}

// As `revertField` for each field in turn, in one pass over the draft's entries.
export function revertFields(
	draft: Draft,
	type: string,
	reverts: readonly { name: string; field: string }[],
): Draft {
	const byName = new Map<string, Set<string>>();
	for (const { name, field } of reverts) {
		byName.set(name, (byName.get(name) ?? new Set()).add(field));
	}
	const entries: DraftEntry[] = [];
	for (const entry of draft.entries) {
		const fields = entry.type === type ? byName.get(entry.name) : undefined;
		if (entry.op !== "update" || fields === undefined) {
			entries.push(entry);
			continue;
		}
		const recorded = new Map(
			[...fields]
				.filter((field) => field in entry.patch)
				.map((field) => [field, entry.before[field]]),
		);
		const next = withFields(
			entry,
			{ type, name: entry.name },
			recorded,
			undefined,
		);
		if (next !== undefined) entries.push(next);
	}
	return { ...draft, entries };
}

// The component's own delete, or the cascade that takes it.
export function deletedBy(
	draft: Draft,
	key: EntryKey,
): DeleteEntry | undefined {
	return indexOf(draft).deletes.get(key.type)?.get(key.name);
}

const unchanged = (body: ComponentBody): DraftRow => ({
	key: body.name,
	changed: [],
	body,
	saved: body,
});

export function overlayRows(
	draft: Draft | undefined,
	type: string,
	componentType: string,
	saved: readonly ComponentBody[],
): DraftRow[] {
	if (draft === undefined) {
		return saved.map(unchanged);
	}
	const created = draft.entries
		.filter((entry): entry is CreateEntry => entry.op === "create")
		.filter((entry) => entry.type === type)
		.map(
			(entry): DraftRow => ({
				key: entry.name,
				status: "created",
				changed: [],
				body: {
					component_type: componentType,
					name: entry.name,
					...entry.body,
				},
			}),
		);
	const overlaid = saved.map((body): DraftRow => {
		const key = { type, name: body.name };
		const entry = findEntry(draft, key);
		if (deletedBy(draft, key) !== undefined) {
			return {
				key: body.name,
				status: "deleted",
				changed: [],
				body,
				saved: body,
			};
		}
		if (entry?.op === "update") {
			return {
				key: body.name,
				status: "updated",
				changed: Object.keys(entry.patch),
				body: { ...body, ...entry.patch } as ComponentBody,
				saved: body,
			};
		}
		return unchanged(body);
	});
	return [...created, ...overlaid];
}

export function typeCounts(draft: Draft | undefined): Map<string, number> {
	const counts = new Map<string, number>();
	for (const entry of draft?.entries ?? []) {
		counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
	}
	return counts;
}

const isRename = (entry: DraftEntry) =>
	entry.op === "update" && "name" in entry.patch;

function toOperation(entry: DraftEntry): ComponentOperation {
	const { op, type, name } = entry;
	switch (entry.op) {
		case "create":
			return { op, type, name, body: entry.body };
		case "update":
			return { op, type, name, body: entry.patch };
		case "delete":
			return entry.cascade
				? { op, type, name, cascade: true }
				: { op, type, name };
	}
}

// Renames go first so that every reference the batch carries already uses the new
// names, and deletes last, when the server checks referrers. `sources[n]` is the entry
// operation n came from.
export function toBatch(
	draft: Draft,
	title: string,
	description: string,
): { batch: ComponentBatch; sources: EntryKey[] } {
	const ordered = [
		...draft.entries.filter(isRename),
		...draft.entries.filter(
			(entry) => entry.op !== "delete" && !isRename(entry),
		),
		...draft.entries.filter((entry) => entry.op === "delete"),
	];
	return {
		batch: {
			title,
			...(description.trim() === "" ? {} : { description }),
			operations: ordered.map(toOperation),
		},
		sources: ordered.map(({ type, name }) => ({ type, name })),
	};
}
