import type {
	ComponentBatch,
	ComponentBody,
	ComponentOperation,
} from "@tz-ps-conductor/sdk/generated/model";
import type { DraftRecord } from "@/features/drafts/record";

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
	// Kept through every rename, so a create is told from another renamed onto its old
	// name. The old app wrote none; the store gives one on read (`withCreateIds`). A create
	// without one is matched by its name, or through a rename by its `body` object.
	id?: string;
	body: Attributes;
}

export interface DeleteEntry extends EntryKey {
	op: "delete";
	cascade: boolean;
	referrers: readonly EntryKey[];
	// The components whose deletes made this one, for a row a cascade reached only
	// through a create it strikes: a Restore takes it back once none of them is deleted.
	restoredWith?: readonly EntryKey[];
}

export type DraftEntry = UpdateEntry | CreateEntry | DeleteEntry;

export interface Draft {
	baseVersion: string;
	entries: readonly DraftEntry[];
}

export function createEntry(key: EntryKey, body: Attributes): CreateEntry {
	return { op: "create", ...key, id: crypto.randomUUID(), body };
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
	// Each update that renames, under the name it renames to.
	renamedTo: ByKey<UpdateEntry>;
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
	const index: DraftIndex = {
		entries: new Map(),
		deletes: new Map(),
		renamedTo: new Map(),
	};
	for (const entry of draft.entries) {
		addFirst(index.entries, entry, entry);
		if (entry.op === "delete") addFirst(index.deletes, entry, entry);
		if (entry.op === "update" && typeof entry.patch.name === "string")
			addFirst(
				index.renamedTo,
				{ type: entry.type, name: entry.patch.name },
				entry,
			);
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

// Given its `id`, the create wherever a rename has moved it; otherwise the one at `key`.
export function findCreate(
	draft: Draft,
	key: EntryKey,
	id: string | undefined,
): CreateEntry | undefined {
	const entry =
		id === undefined
			? findEntry(draft, key)
			: draft.entries.find(
					(each) =>
						each.op === "create" && each.type === key.type && each.id === id,
				);
	return entry?.op === "create" ? entry : undefined;
}

export function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) {
		return true;
	}
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null ||
		Array.isArray(a) !== Array.isArray(b)
	) {
		return false;
	}
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	return (
		aKeys.length === bKeys.length &&
		aKeys.every(
			(key) =>
				Object.hasOwn(b, key) &&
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

/** Adds a create entry; returns `draft` itself when an entry already holds the name. */
export function createComponent(
	draft: Draft,
	type: string,
	{ name, ...body }: Attributes & { name: string },
): Draft {
	if (findEntry(draft, { type, name }) !== undefined) return draft;
	return replaceEntry(draft, { type, name }, createEntry({ type, name }, body));
}

/** As `createComponent` for each body in turn, copying the entries once. */
export function createComponents(
	draft: Draft,
	type: string,
	bodies: readonly (Attributes & { name: string })[],
): Draft {
	const held = indexOf(draft).entries.get(type);
	const added = new Set<string>();
	const creates: CreateEntry[] = [];
	for (const { name, ...body } of bodies) {
		if (held?.has(name) || added.has(name)) continue;
		added.add(name);
		creates.push(createEntry({ type, name }, body));
	}
	return creates.length === 0
		? draft
		: { ...draft, entries: [...draft.entries, ...creates] };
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
	id?: string;
	body: ComponentBody;
	saved?: ComponentBody;
	status?: "created" | "updated" | "deleted";
	changed: readonly string[];
	// The fields of `changed` that a rename elsewhere in the draft reaches: the save's
	// cascade rewrites them, so no entry holds them and they have no Revert of their own.
	followed?: readonly string[];
}

// A field of the shown type whose value names a component of one of `componentTypes`,
// or, where `typeFromField` is set, of the type that sibling field holds. `pattern` is
// as an `IncomingField`'s.
export interface ReferenceField {
	field: string;
	pattern: string | null;
	componentTypes: readonly string[];
	typeFromField: string | null;
}

// The shown type's references, and each `component_type`'s url token.
export interface References {
	fields: readonly ReferenceField[];
	tokens: ReadonlyMap<string, string>;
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

// The name the draft gives the component `key`.
export function nameIn(draft: Draft, key: EntryKey): string {
	const entry = findEntry(draft, key);
	return entry === undefined ? key.name : currentName(entry);
}

// As the backend matches them, so a `type_from_field` written ` bus ` names `Bus`.
const typeKey = (name: string) => name.trim().toLowerCase();

const sameTypeName = (a: string, b: string) => typeKey(a) === typeKey(b);

export const sameType = (a: unknown, b: unknown) =>
	typeof a === "string" && typeof b === "string"
		? sameTypeName(a, b)
		: sameValue(a, b);

function namesTheType(
	attribute: string,
	incoming: Pick<IncomingField, "field" | "pattern">,
): boolean {
	return incoming.pattern === null
		? attribute === incoming.field
		: new RegExp(incoming.pattern).test(attribute);
}

// Whether `field`, a reference of `row`'s type, names a component of `componentType`
// through `attribute`: a typed one only while its sibling holds that type.
export function namesThrough(
	row: Attributes,
	attribute: string,
	field: IncomingField,
	componentType: string,
): boolean {
	if (!namesTheType(attribute, field)) return false;
	if (field.typeFromField === null) return true;
	const chosen = row[field.typeFromField];
	return typeof chosen === "string" && sameTypeName(chosen, componentType);
}

function attributesNaming(
	attributes: Attributes,
	type: string,
	name: string,
	scope: RenameScope,
	// The component's attributes as the draft leaves them, which hold each field's type.
	held: Attributes,
): string[] {
	const fields = scope.incoming.filter((field) => field.type === type);
	return Object.entries(attributes).flatMap(([attribute, value]) =>
		value === name &&
		fields.some((field) =>
			namesThrough(held, attribute, field, scope.componentType),
		)
			? [attribute]
			: [],
	);
}

function rewrite(
	attributes: Attributes,
	type: string,
	from: string,
	to: string,
	scope: RenameScope,
	held: Attributes,
): Attributes {
	const naming = attributesNaming(attributes, type, from, scope, held);
	if (naming.length === 0) return attributes;
	const rewritten = { ...attributes };
	for (const attribute of naming) rewritten[attribute] = to;
	return rewritten;
}

// Each field of another entry that names the component `key` by the name the draft
// gives it: what a rename of it would rewrite.
export function referencesTo(
	draft: Draft,
	key: EntryKey,
	scope: RenameScope,
): { key: EntryKey; attribute: string }[] {
	const name = nameIn(draft, key);
	return draft.entries.flatMap((entry) => {
		if (entry.op === "delete" || sameKey(entry, key)) return [];
		const naming =
			entry.op === "create"
				? attributesNaming(entry.body, entry.type, name, scope, entry.body)
				: attributesNaming(entry.patch, entry.type, name, scope, {
						...scope.savedOf(entry.type, entry.name),
						...entry.patch,
					});
		return naming.map((attribute) => ({
			key: { type: entry.type, name: entry.name },
			attribute,
		}));
	});
}

// A change only of case or spaces is not a retype.
const retyped = (entry: UpdateEntry, typeFromField: string) =>
	typeFromField in entry.patch &&
	!sameType(entry.patch[typeFromField], entry.before[typeFromField]);

// Each patched typed reference, with the field holding its type.
export function typedReferences(
	entry: UpdateEntry,
	fields: readonly IncomingField[],
): { attribute: string; typeField: string }[] {
	return Object.keys(entry.patch).flatMap((attribute) =>
		fields.flatMap((field) =>
			field.type === entry.type &&
			field.typeFromField !== null &&
			namesTheType(attribute, field)
				? [{ attribute, typeField: field.typeFromField }]
				: [],
		),
	);
}

// Each patched typed reference of a row the patch retypes.
export const heldReferences = (
	entry: UpdateEntry,
	fields: readonly IncomingField[],
) =>
	typedReferences(entry, fields).filter(({ typeField }) =>
		retyped(entry, typeField),
	);

// Whether `attribute` is a typed reference of a row the patch retypes. The server's
// cascade follows the saved type, so the draft holds it, even at its saved text.
const isHeld = (
	entry: UpdateEntry,
	attribute: string,
	fields: readonly IncomingField[],
) =>
	fields.some(
		(field) =>
			field.type === entry.type &&
			field.typeFromField !== null &&
			namesTheType(attribute, field) &&
			retyped(entry, field.typeFromField),
	);

// Whether a Revert of `attribute` would only hold it again: a typed reference a retype
// holds, at its saved text.
export function isHeldAsSaved(
	draft: Draft | undefined,
	key: EntryKey,
	attribute: string,
	fields: readonly IncomingField[],
): boolean {
	const entry = draft === undefined ? undefined : findEntry(draft, key);
	return (
		entry?.op === "update" &&
		attribute in entry.patch &&
		isHeld(entry, attribute, fields) &&
		sameValue(entry.patch[attribute], entry.before[attribute])
	);
}

function heldUpdate(
	entry: UpdateEntry,
	was: DraftEntry | undefined,
	draft: Draft,
	saved: ComponentBody,
	fields: readonly IncomingField[],
	tokens: ReadonlyMap<string, string>,
): UpdateEntry | undefined {
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	const attributes = new Set([...Object.keys(saved), ...Object.keys(patch)]);
	for (const attribute of attributes) {
		const typed = fields.some(
			(field) =>
				field.type === entry.type &&
				field.typeFromField !== null &&
				namesTheType(attribute, field),
		);
		if (!typed) continue;
		const value = saved[attribute];
		if (isHeld(entry, attribute, fields)) {
			if (attribute in patch || value === undefined || value === null) continue;
			patch[attribute] = value;
			before[attribute] = value;
		} else if (
			was?.op === "update" &&
			isHeld(was, attribute, fields) &&
			attribute in patch &&
			sameValue(patch[attribute], before[attribute]) &&
			!renamedOnto(draft, { ...saved, ...patch }, attribute, fields, tokens)
		) {
			delete patch[attribute];
			delete before[attribute];
		}
	}
	return Object.keys(patch).length === 0
		? undefined
		: { ...entry, patch, before };
}

// `key`'s entry after an edit or a field's Revert of `previous`: each typed reference of
// `fields` that `saved` sets is held while the row is retyped, and one held at its saved
// text is let go once the row returns to its saved type, unless the draft renames a
// component of that type to that text. Another reference at its saved text stays: a
// rename put it there for its Revert to take back. `tokens` maps a `component_type` to
// the type of its entries.
export function holdTypedFields(
	draft: Draft,
	previous: Draft,
	key: EntryKey,
	saved: ComponentBody | undefined,
	fields: readonly IncomingField[],
	tokens: ReadonlyMap<string, string>,
): Draft {
	const entry = findEntry(draft, key);
	if (entry?.op !== "update" || saved === undefined) return draft;
	return replaceEntry(
		draft,
		key,
		heldUpdate(entry, findEntry(previous, key), draft, saved, fields, tokens),
	);
}

// `holdTypedFields` for many rows in one pass over the entries, where it would scan
// them once for each row.
export function holdTypedFieldsOf(
	draft: Draft,
	previous: Draft,
	type: string,
	rows: readonly { name: string; saved: ComponentBody | undefined }[],
	fields: readonly IncomingField[],
	tokens: ReadonlyMap<string, string>,
): Draft {
	if (!fields.some((field) => field.type === type)) return draft;
	const next = new Map<DraftEntry, UpdateEntry | undefined>();
	for (const { name, saved } of rows) {
		const entry = findEntry(draft, { type, name });
		if (entry?.op !== "update" || saved === undefined) continue;
		const held = heldUpdate(
			entry,
			findEntry(previous, { type, name }),
			draft,
			saved,
			fields,
			tokens,
		);
		if (!sameValue(entry, held)) next.set(entry, held);
	}
	if (next.size === 0) return draft;
	return {
		...draft,
		entries: draft.entries.flatMap((entry) => {
			if (!next.has(entry)) return [entry];
			const held = next.get(entry);
			return held === undefined ? [] : [held];
		}),
	};
}

// Whether the draft renames a component of the type `body` gives `attribute` to the name
// it holds there.
function renamedOnto(
	draft: Draft,
	body: Attributes,
	attribute: string,
	fields: readonly IncomingField[],
	tokens: ReadonlyMap<string, string>,
): boolean {
	const value = body[attribute];
	return fields.some((field) => {
		if (field.typeFromField === null || !namesTheType(attribute, field))
			return false;
		const chosen = body[field.typeFromField];
		if (typeof chosen !== "string") return false;
		const token = [...tokens].find(([each]) => sameTypeName(each, chosen))?.[1];
		return draft.entries.some(
			(entry) =>
				entry.op === "update" &&
				entry.type === token &&
				entry.name !== value &&
				entry.patch.name === value,
		);
	});
}

function withoutNoOps(
	entry: UpdateEntry,
	patch: Attributes,
	namesAsSaved: (attribute: string) => boolean,
): UpdateEntry[] {
	const kept = Object.entries(patch).filter(
		([field, value]) =>
			value === entry.patch[field] ||
			!sameValue(value, entry.before[field]) ||
			!namesAsSaved(field),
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
	// A reference the rename brings back to its saved value leaves the patch, but for a
	// typed reference a retyped row holds.
	const restoring = to === renamed.name;
	const namesAsSaved = (entry: UpdateEntry) => (attribute: string) =>
		restoring && !isHeld(entry, attribute, scope.incoming);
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
				return patch === entry.patch
					? [entry]
					: withoutNoOps(entry, patch, namesAsSaved(entry));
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
	return entry?.op === "create"
		? replaceEntry(rewritten, key, { ...entry, name: newName })
		: replaceEntry(
				rewritten,
				key,
				withField(entry, key, "name", newName, saved),
			);
}

// The fields of `incoming` in which another entry of the draft names the component `key`
// is renamed from: the only ones a rename of it can rewrite.
export function fieldsNaming(
	draft: Draft,
	key: EntryKey,
	incoming: readonly IncomingField[],
): IncomingField[] {
	const entry = findEntry(draft, key);
	const from = entry === undefined ? key.name : currentName(entry);
	return incoming.filter((field) =>
		draft.entries.some((each) => {
			if (each.type !== field.type || sameKey(each, key)) return false;
			const attributes =
				each.op === "create"
					? each.body
					: each.op === "update"
						? each.patch
						: {};
			return Object.entries(attributes).some(
				([attribute, value]) =>
					value === from && namesTheType(attribute, field),
			);
		}),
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

// Renames drafted renames again, all at once: each reference moves with the component
// it names now. One at a time, a rename onto a name another gives up would also take
// the references that one had just moved off it. `to` equal to the key's name takes
// the rename back.
export function renameAll(
	draft: Draft,
	renames: readonly { key: EntryKey; to: string; scope: RenameScope }[],
): Draft {
	// No component can be named with a control character, so these name none.
	const parked = renames.reduce(
		(next, { key, scope }, index) =>
			renameComponent(next, key, `\u0000${index}`, undefined, scope),
		draft,
	);
	// A create is keyed by its name, so it sits under its placeholder.
	return renames.reduce(
		(next, { key, to, scope }, index) =>
			renameComponent(
				next,
				findEntry(draft, key)?.op === "create"
					? { type: key.type, name: `\u0000${index}` }
					: key,
				to,
				undefined,
				scope,
			),
		parked,
	);
}

// The create a row the draft adds was drawn from, still under the row's name: the ids
// must match, so neither a create given that name with an id nor one without is it.
export function rowCreate(
	draft: Draft,
	type: string,
	row: DraftRow,
): CreateEntry | undefined {
	const entry = findEntry(draft, { type, name: row.key });
	return entry?.op === "create" && entry.id === row.id ? entry : undefined;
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

/**
 * Whether `name` names a component of `type` the draft deletes, under its saved name or
 * the one the draft gives it.
 */
export function deletedNamed(
	draft: Draft,
	type: string,
	name: string,
): boolean {
	const index = indexOf(draft);
	if (index.deletes.size === 0) return false;
	if (deletedBy(draft, { type, name }) !== undefined) return true;
	const renamed = index.renamedTo.get(type)?.get(name);
	return renamed !== undefined && deletedBy(draft, renamed) !== undefined;
}

/**
 * Takes back every delete that takes the component, its own and each cascade that
 * holds it, so what shows again is what Save keeps, and each delete restored with them.
 */
export function restoreComponent(draft: Draft, key: EntryKey): Draft {
	let entries = draft.entries.filter(
		(entry) =>
			entry.op !== "delete" ||
			!(
				sameKey(entry, key) ||
				(entry.cascade &&
					entry.referrers.some((referrer) => sameKey(referrer, key)))
			),
	);
	for (;;) {
		const after = { ...draft, entries };
		const kept = entries.filter(
			(entry) =>
				entry.op !== "delete" ||
				entry.restoredWith === undefined ||
				entry.restoredWith.some((each) => deletedBy(after, each) !== undefined),
		);
		if (kept.length === entries.length) break;
		entries = kept;
	}
	return entries.length === draft.entries.length
		? draft
		: { ...draft, entries };
}

const unchanged = (body: ComponentBody): DraftRow => ({
	key: body.name,
	changed: [],
	body,
	saved: body,
});

// The new name of each saved reference of a row of `type` that a rename in the draft
// reaches, as the save's cascade finds them (`list_referrers`): only a field `patch` does
// not set, and a typed reference by the type its saved row holds. The draft's renames
// run in its order, and the name rules keep one from taking a name another gives up.
function followRenames(
	draft: Draft,
	type: string,
	references: References | undefined,
): (body: ComponentBody, patch: Attributes) => Attributes | undefined {
	const renamed = new Map<string, { type: string; to: string }[]>();
	for (const entry of draft.entries) {
		if (entry.op !== "update" || typeof entry.patch.name !== "string") continue;
		const each = renamed.get(entry.name) ?? [];
		each.push({ type: entry.type, to: entry.patch.name });
		renamed.set(entry.name, each);
	}
	if (renamed.size === 0 || references === undefined) return () => undefined;
	const tokens = new Map(
		[...references.tokens].map(([each, token]) => [typeKey(each), token]),
	);
	const tokenOf = (componentType: unknown) =>
		typeof componentType === "string"
			? tokens.get(typeKey(componentType))
			: undefined;
	return (body, patch) => {
		let followed: Attributes | undefined;
		for (const [attribute, value] of Object.entries(body)) {
			const renames =
				typeof value === "string" ? renamed.get(value) : undefined;
			if (renames === undefined || attribute in patch) continue;
			const field = references.fields.find((each) =>
				namesTheType(attribute, each),
			);
			if (field === undefined) continue;
			const targets =
				field.typeFromField === null
					? field.componentTypes.map(tokenOf)
					: [tokenOf(body[field.typeFromField])];
			// The cascade passes over the renamed component itself.
			const rename = renames.find(
				(each) =>
					targets.includes(each.type) &&
					!(each.type === type && value === body.name),
			);
			if (rename === undefined) continue;
			followed ??= {};
			followed[attribute] = rename.to;
		}
		return followed;
	};
}

// Indexed once per call, so a type of thousands of rows does not scan the draft for
// each. Given `references`, a saved reference to a component the draft renames shows
// the new name, as the save leaves it.
export function overlayRows(
	draft: Draft | undefined,
	type: string,
	componentType: string,
	saved: readonly ComponentBody[],
	references?: References,
): DraftRow[] {
	if (draft === undefined) {
		return saved.map(unchanged);
	}
	const follow = followRenames(draft, type, references);
	const created: DraftRow[] = [];
	const updates = new Map<string, UpdateEntry>();
	const deleted = new Set<string>();
	for (const entry of draft.entries) {
		if (entry.op === "delete" && entry.cascade) {
			for (const referrer of entry.referrers) {
				if (referrer.type === type) deleted.add(referrer.name);
			}
		}
		if (entry.type !== type) continue;
		if (entry.op === "create") {
			created.push({
				key: entry.name,
				...(entry.id === undefined ? {} : { id: entry.id }),
				status: "created",
				changed: [],
				body: {
					component_type: componentType,
					name: entry.name,
					...entry.body,
				},
			});
		} else if (entry.op === "update") {
			updates.set(entry.name, entry);
		} else {
			deleted.add(entry.name);
		}
	}
	const overlaid = saved.map((body): DraftRow => {
		const entry = updates.get(body.name);
		const followed = follow(body, entry?.patch ?? {});
		// A referrer a cascade takes keeps its edits, a rename among them, and shows them.
		if (deleted.has(body.name)) {
			return {
				key: body.name,
				status: "deleted",
				changed: entry === undefined ? [] : Object.keys(entry.patch),
				body: { ...body, ...followed, ...entry?.patch } as ComponentBody,
				saved: body,
			};
		}
		const fields = followed === undefined ? [] : Object.keys(followed);
		if (entry !== undefined) {
			return {
				key: body.name,
				status: "updated",
				changed: [...Object.keys(entry.patch), ...fields],
				...(fields.length > 0 && { followed: fields }),
				body: { ...body, ...followed, ...entry.patch } as ComponentBody,
				saved: body,
			};
		}
		if (followed === undefined) return unchanged(body);
		return {
			key: body.name,
			changed: fields,
			followed: fields,
			body: { ...body, ...followed },
			saved: body,
		};
	});
	// A create a cascade takes is struck, as a saved row is; the batch leaves it out.
	const struck = created.map(
		(row): DraftRow =>
			deleted.has(row.key) ? { ...row, status: "deleted" } : row,
	);
	return [...overlaid, ...struck];
}

/**
 * `rows` less each saved row whose name a stale draft's create holds, struck or not; one
 * the draft renames away keeps its row. Only one entry can hold a name, so every write by
 * it reaches the create; Re-apply settles which stays.
 */
export function withoutShadowed(rows: DraftRow[]): DraftRow[] {
	const created = new Set(
		rows.flatMap((row) => (row.saved === undefined ? [row.key] : [])),
	);
	const shadowed = (row: DraftRow) =>
		row.saved !== undefined &&
		row.body.name === row.key &&
		created.has(row.key);
	return rows.some(shadowed) ? rows.filter((row) => !shadowed(row)) : rows;
}

export function typeCounts(
	record: DraftRecord | undefined,
): Map<string, number> {
	const counts = new Map<string, number>();
	for (const entry of [
		...(record?.entries ?? []),
		...(record?.constraints ?? []),
	]) {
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

// Name-only operations go first, so the server's rename cascade runs over the saved
// rows and every other patch lands under the new names; deletes go last, when the
// server checks referrers. `sources[n]` is the entry operation n came from.
export function toBatch(
	draft: Draft,
	title: string,
	description: string,
): { batch: ComponentBatch; sources: EntryKey[] } {
	const renames = draft.entries.filter(isRename);
	const ordered: { entry: DraftEntry; operation: ComponentOperation }[] = [
		...renames.map((entry) => ({
			entry,
			operation: {
				op: "update" as const,
				type: entry.type,
				name: entry.name,
				body: { name: (entry as UpdateEntry).patch.name },
			} as ComponentOperation,
		})),
		...draft.entries.flatMap((entry) => {
			if (entry.op === "delete") return [];
			// The server's cascade would take it, and its fields need not be complete.
			if (entry.op === "create" && deletedBy(draft, entry) !== undefined)
				return [];
			if (!isRename(entry)) return [{ entry, operation: toOperation(entry) }];
			const { name: renamedTo, ...rest } = (entry as UpdateEntry).patch;
			return Object.keys(rest).length === 0
				? []
				: [
						{
							entry,
							operation: {
								op: "update" as const,
								type: entry.type,
								name: String(renamedTo),
								body: rest,
							} as ComponentOperation,
						},
					];
		}),
		...draft.entries
			.filter((entry) => entry.op === "delete")
			.map((entry) => ({ entry, operation: toOperation(entry) })),
	];
	return {
		batch: {
			title,
			...(description.trim() === "" ? {} : { description }),
			operations: ordered.map(({ operation }) => operation),
		},
		sources: ordered.map(({ entry: { type, name } }) => ({ type, name })),
	};
}
