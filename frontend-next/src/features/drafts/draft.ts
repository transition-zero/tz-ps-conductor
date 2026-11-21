import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";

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
	// The typed references the draft's renames pinned, which `withTypedPins` takes back
	// once the server's cascade agrees; any other patched value is the user's. Absent
	// from a record `frontend/` wrote, which pins nothing.
	pins?: readonly string[];
}

export interface CreateEntry extends EntryKey {
	op: "create";
	// Kept through every rename, so a create is told from another renamed onto its old
	// name. Absent from a record `frontend/` wrote; such a create is matched by its name,
	// or through a rename by its `body` object.
	id?: string;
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

export function createEntry(key: EntryKey, body: Attributes): CreateEntry {
	return { op: "create", ...key, id: crypto.randomUUID(), body };
}

export function emptyDraft(baseVersion: string): Draft {
	return { baseVersion, entries: [] };
}

export const sameKey = (a: EntryKey, b: EntryKey) =>
	a.type === b.type && a.name === b.name;

export function findEntry(draft: Draft, key: EntryKey): DraftEntry | undefined {
	return draft.entries.find((entry) => sameKey(entry, key));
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

function withField(
	entry: UpdateEntry | undefined,
	key: EntryKey,
	field: string,
	value: unknown,
	saved: ComponentBody | undefined,
): UpdateEntry | undefined {
	const before =
		entry !== undefined && field in entry.before
			? entry.before[field]
			: (saved?.[field] ?? null);
	const patch = { ...entry?.patch };
	const befores = { ...entry?.before };
	if (sameValue(value, before)) {
		delete patch[field];
		delete befores[field];
	} else {
		patch[field] = value;
		befores[field] = before;
	}
	if (Object.keys(patch).length === 0) return undefined;
	const pins = entry?.pins?.filter((each) => each !== field) ?? [];
	return {
		op: "update",
		...key,
		patch,
		before: befores,
		...(pins.length > 0 && { pins }),
	};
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
	if (entry?.op === "create") {
		const body = { ...entry.body };
		if (value === null) {
			delete body[field];
		} else {
			body[field] = value;
		}
		return replaceEntry(draft, key, { ...entry, body });
	}
	return replaceEntry(draft, key, withField(entry, key, field, value, saved));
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
// name a component of the renamed type, that type's `component_type`, each saved
// component, which tells a `typeFromField` an update does not patch, and the url token
// of each `component_type`.
export interface RenameScope {
	incoming: readonly IncomingField[];
	componentType: string;
	savedOf: (type: string, name: string) => ComponentBody | undefined;
	tokens: ReadonlyMap<string, string>;
}

function currentName(entry: DraftEntry): string {
	return entry.op === "update" && typeof entry.patch.name === "string"
		? entry.patch.name
		: entry.name;
}

// The name the draft gives the component `key`.
export function nameIn(draft: Draft, key: EntryKey): string {
	const entry = findEntry(draft, key);
	return entry === undefined ? key.name : currentName(entry);
}

// As the backend matches them, so a `type_from_field` written ` bus ` names `Bus`.
const sameTypeName = (a: string, b: string) =>
	a.trim().toLowerCase() === b.trim().toLowerCase();

const sameType = (a: unknown, b: unknown) =>
	typeof a === "string" && typeof b === "string"
		? sameTypeName(a, b)
		: sameValue(a, b);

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

// Whether the patch moves `field` onto or off the type `componentType`.
const retypes = (entry: UpdateEntry, field: string, componentType: string) =>
	field in entry.patch &&
	[entry.patch[field], entry.before[field]].some(
		(value) => typeof value === "string" && sameTypeName(value, componentType),
	);

// Of the component `name` of the type a `typeFromField` value names: the new name the
// draft gives it if it is saved, and whether the draft creates it.
interface DraftNames {
	renamed: (componentType: unknown, name: unknown) => unknown;
	created: (componentType: unknown, name: unknown) => boolean;
}

// A create keeps no earlier name, so only the rename that moves it, `createRenamed`,
// knows one.
function draftNames(
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
	createRenamed?: { type: string; from: string; to: string },
): DraftNames {
	const renames = new Map<string, string>();
	const creates = new Set<string>();
	for (const entry of draft.entries) {
		if (entry.op === "update" && typeof entry.patch.name === "string")
			renames.set(JSON.stringify([entry.type, entry.name]), entry.patch.name);
		if (entry.op === "create")
			creates.add(JSON.stringify([entry.type, entry.name]));
	}
	if (createRenamed !== undefined) {
		const from = JSON.stringify([createRenamed.type, createRenamed.from]);
		if (!renames.has(from)) renames.set(from, createRenamed.to);
	}
	const keyOf = (componentType: unknown, name: unknown) => {
		if (typeof componentType !== "string") return undefined;
		for (const [each, token] of tokens) {
			if (sameTypeName(each, componentType))
				return JSON.stringify([token, name]);
		}
		return undefined;
	};
	return {
		renamed: (componentType, name) => {
			const key = keyOf(componentType, name);
			return (key === undefined ? undefined : renames.get(key)) ?? name;
		},
		created: (componentType, name) => {
			const key = keyOf(componentType, name);
			return key !== undefined && creates.has(key);
		},
	};
}

// The value a typed reference that `entry` leaves to its saved row must be pinned to,
// or undefined where none is needed. The server follows a rename only where the saved
// row named the renamed component under its saved type; the draft means the component
// of the type it gives the row.
function typedPin(
	entry: UpdateEntry,
	saved: Attributes,
	attribute: string,
	typeFromField: string,
	names: DraftNames,
): { value: unknown } | undefined {
	const value = saved[attribute];
	const savedType = saved[typeFromField];
	const type =
		typeFromField in entry.patch ? entry.patch[typeFromField] : savedType;
	const cascaded = names.renamed(savedType, value);
	const meant = names.renamed(type, value);
	return cascaded === meant ? undefined : { value: meant };
}

// Pins each typed reference of `fields` that `entry` leaves to `saved` where the
// server's cascade would differ from what the draft means, and takes back each pin
// once they agree. A value the user set stays, and so does a pin to a create of the
// type the entry is retyped to, which a rename of that create keeps naming it.
function withTypedPins(
	entry: UpdateEntry,
	saved: Attributes,
	fields: readonly IncomingField[],
	names: DraftNames,
): UpdateEntry | undefined {
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	const pins = (entry.pins ?? []).filter((each) => each in patch);
	for (const field of fields) {
		const typeField = field.typeFromField;
		if (field.type !== entry.type || typeField === null) continue;
		for (const attribute of Object.keys(saved)) {
			if (!namesTheType(attribute, field)) continue;
			const held = pins.indexOf(attribute);
			if (attribute in patch && held === -1) continue;
			// Before `typedPin`, which reads only the saved value and so cannot see that
			// the create was renamed.
			if (
				held !== -1 &&
				typeField in entry.patch &&
				!sameValue(patch[attribute], saved[attribute]) &&
				names.created(entry.patch[typeField], patch[attribute])
			)
				continue;
			const pin = typedPin(entry, saved, attribute, typeField, names);
			if (pin !== undefined) {
				patch[attribute] = pin.value;
				before[attribute] = saved[attribute] ?? null;
				if (held === -1) pins.push(attribute);
			} else if (held !== -1) {
				delete patch[attribute];
				delete before[attribute];
				pins.splice(held, 1);
			}
		}
	}
	if (Object.keys(patch).length === 0) return undefined;
	const { pins: _, ...rest } = entry;
	const next = { ...rest, patch, before, ...(pins.length > 0 && { pins }) };
	return sameValue(next, entry) ? entry : next;
}

// Each pin `prior` held that the change took out of the patch goes back as it was, for
// `withTypedPins` to keep or let go: a pin is the draft's, which no Revert takes back.
// `edited`, the field the user set, stays as they set it.
function keptPins(
	prior: DraftEntry | undefined,
	entry: DraftEntry | undefined,
	edited: string | undefined,
): DraftEntry | undefined {
	if (prior?.op !== "update" || prior.pins === undefined) return entry;
	if (entry !== undefined && entry.op !== "update") return entry;
	const patch = { ...entry?.patch };
	const before = { ...entry?.before };
	const pins = [...(entry?.pins ?? [])];
	for (const attribute of prior.pins) {
		if (attribute in patch || attribute === edited) continue;
		patch[attribute] = prior.patch[attribute];
		before[attribute] = prior.before[attribute];
		pins.push(attribute);
	}
	return pins.length === (entry?.pins?.length ?? 0)
		? entry
		: { ...prior, patch, before, pins };
}

// Takes out each pin of `entry` whose type field the change moved to another type, for
// `withTypedPins` to pin again for that type.
function withoutRetypedPins(
	prior: DraftEntry | undefined,
	entry: UpdateEntry,
	saved: Attributes,
	fields: readonly IncomingField[],
): UpdateEntry {
	const typeOf = (each: DraftEntry | undefined, field: string) =>
		each?.op === "update" && field in each.patch
			? each.patch[field]
			: saved[field];
	const retyped = (entry.pins ?? []).filter((attribute) =>
		fields.some(
			(field) =>
				field.type === entry.type &&
				field.typeFromField !== null &&
				namesTheType(attribute, field) &&
				!sameType(
					typeOf(prior, field.typeFromField),
					typeOf(entry, field.typeFromField),
				),
		),
	);
	if (retyped.length === 0) return entry;
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	for (const attribute of retyped) {
		delete patch[attribute];
		delete before[attribute];
	}
	const pins = (entry.pins ?? []).filter((each) => !retyped.includes(each));
	const { pins: _, ...rest } = entry;
	return { ...rest, patch, before, ...(pins.length > 0 && { pins }) };
}

// A typed reference the user set to its saved value, on a row retyped away from its saved
// type, names a component of the new type: it stays in the patch, theirs, for a rename of
// that component to follow.
function keptTypedEdit(
	entry: DraftEntry | undefined,
	saved: ComponentBody | undefined,
	fields: readonly IncomingField[],
	edited: string | undefined,
): DraftEntry | undefined {
	if (
		entry?.op !== "update" ||
		saved === undefined ||
		edited === undefined ||
		edited in entry.patch ||
		saved[edited] === undefined ||
		saved[edited] === null ||
		!fields.some(
			(field) =>
				field.type === entry.type &&
				field.typeFromField !== null &&
				namesTheType(edited, field) &&
				field.typeFromField in entry.patch &&
				!sameType(entry.patch[field.typeFromField], saved[field.typeFromField]),
		)
	)
		return entry;
	const pins = (entry.pins ?? []).filter((each) => each !== edited);
	const { pins: _, ...rest } = entry;
	return {
		...rest,
		patch: { ...entry.patch, [edited]: saved[edited] },
		before: { ...entry.before, [edited]: saved[edited] },
		...(pins.length > 0 && { pins }),
	};
}

// The draft after an edit or a field's Revert of `key`, whose saved row is `saved`, with
// its typed references pinned as the draft's renames need. `tokens` is undefined while
// the framework's types are read; `prior` is the draft before the change; `edited` is
// the field an edit set, undefined for a Revert.
export function pinTypedFields(
	prior: Draft,
	draft: Draft,
	key: EntryKey,
	saved: ComponentBody | undefined,
	fields: readonly IncomingField[],
	tokens: ReadonlyMap<string, string> | undefined,
	edited?: string,
): Draft {
	const before = findEntry(prior, key);
	const entry = keptTypedEdit(
		keptPins(before, findEntry(draft, key), edited),
		saved,
		fields,
		edited,
	);
	if (tokens === undefined || entry?.op !== "update" || saved === undefined)
		return replaceEntry(draft, key, entry);
	return replaceEntry(
		draft,
		key,
		withTypedPins(
			withoutRetypedPins(before, entry, saved, fields),
			saved,
			fields,
			draftNames(draft, tokens),
		),
	);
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
	// A reference the rename brings back to its saved value leaves the patch only where
	// that value named this component: the rename gives back its saved name, and a typed
	// field's saved type is its type. Otherwise a Revert of the name could not find it.
	const restoring = to === renamed.name;
	const namesAsSaved = (entry: UpdateEntry) => (attribute: string) =>
		restoring &&
		scope.incoming.every((field) => {
			if (
				field.type !== entry.type ||
				field.typeFromField === null ||
				!(field.typeFromField in entry.patch) ||
				!namesTheType(attribute, field)
			)
				return true;
			const savedType = entry.before[field.typeFromField];
			return (
				typeof savedType === "string" &&
				sameTypeName(savedType, scope.componentType)
			);
		});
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
	const named =
		entry?.op === "create"
			? replaceEntry(rewritten, key, { ...entry, name: newName })
			: replaceEntry(
					rewritten,
					key,
					withField(entry, key, "name", newName, saved),
				);
	return named === draft
		? draft
		: pinTypedReferences(
				named,
				scope,
				entry?.op === "create"
					? { type: key.type, from, to: newName }
					: undefined,
			);
}

function pinTypedReferences(
	draft: Draft,
	scope: RenameScope,
	createRenamed?: { type: string; from: string; to: string },
): Draft {
	const typed = scope.incoming.filter((field) => field.typeFromField !== null);
	if (typed.length === 0) return draft;
	const names = draftNames(draft, scope.tokens, createRenamed);
	let changed = false;
	const entries = draft.entries.flatMap((entry) => {
		const saved =
			entry.op === "update" ? scope.savedOf(entry.type, entry.name) : undefined;
		if (entry.op !== "update" || saved === undefined) return [entry];
		const next = withTypedPins(entry, saved, typed, names);
		changed ||= next !== entry;
		return next === undefined ? [] : [next];
	});
	return changed ? { ...draft, entries } : draft;
}

// Whether an update may move a reference in `field`, which its patch leaves to the
// saved row or pins, onto or off `componentType` by patching only the field that holds
// its type: a field not yet read is typed by any patched field but its own.
function mayRetarget(
	entry: UpdateEntry,
	field: IncomingField,
	componentType: string,
): boolean {
	if (
		field.pattern === null &&
		field.field in entry.patch &&
		!entry.pins?.includes(field.field)
	)
		return false;
	return field.typeFromField === null
		? Object.keys(entry.patch).some(
				(attribute) =>
					!namesTheType(attribute, field) &&
					retypes(entry, attribute, componentType),
			)
		: retypes(entry, field.typeFromField, componentType);
}

// The fields of `incoming` in which another entry of the draft names the component `key`
// is renamed from, or may come to name it or stop naming it with a change of type: the
// only ones a rename of it can rewrite.
export function fieldsNaming(
	draft: Draft,
	key: EntryKey,
	incoming: readonly IncomingField[],
	componentType: string,
): IncomingField[] {
	const entry = findEntry(draft, key);
	const from = entry === undefined ? key.name : currentName(entry);
	return incoming.filter((field) =>
		draft.entries.some((each) => {
			if (each.type !== field.type || sameKey(each, key)) return false;
			if (each.op === "update" && mayRetarget(each, field, componentType))
				return true;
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
// the type that field names, or changes only that type, onto or off the renamed one.
export function savedNeeded(
	draft: Draft,
	key: EntryKey,
	incoming: readonly IncomingField[],
	componentType: string,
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
				(mayRetarget(each, field, componentType) ||
					(!(field.typeFromField in each.patch) &&
						Object.entries(each.patch).some(
							([attribute, value]) =>
								value === from && namesTheType(attribute, field),
						))),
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

const unchanged = (body: ComponentBody): DraftRow => ({
	key: body.name,
	changed: [],
	body,
	saved: body,
});

// Indexed once per call, so a type of thousands of rows does not scan the draft for
// each.
export function overlayRows(
	draft: Draft | undefined,
	type: string,
	componentType: string,
	saved: readonly ComponentBody[],
): DraftRow[] {
	if (draft === undefined) {
		return saved.map(unchanged);
	}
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
		if (deleted.has(body.name)) {
			return {
				key: body.name,
				status: "deleted",
				changed: [],
				body,
				saved: body,
			};
		}
		const entry = updates.get(body.name);
		if (entry !== undefined) {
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
