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

export function findEntry(draft: Draft, key: EntryKey): DraftEntry | undefined {
	return draft.entries.find((entry) => sameKey(entry, key));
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
	return Object.keys(patch).length === 0
		? undefined
		: { op: "update", ...key, patch, before: befores };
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

function currentName(entry: DraftEntry): string {
	return entry.op === "update" && typeof entry.patch.name === "string"
		? entry.patch.name
		: entry.name;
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

// Whether the patch moves `field` onto or off the type `componentType`.
const retypes = (entry: UpdateEntry, field: string, componentType: string) =>
	field in entry.patch &&
	[entry.patch[field], entry.before[field]].some(
		(value) => typeof value === "string" && sameTypeName(value, componentType),
	);

// A typed reference the patch leaves to the saved row while it changes the reference's
// type. The server follows a rename only where the saved row named the renamed
// component, so the patch takes the value the draft means wherever that differs.
// `savedName` is undefined for a component the draft creates.
function pinned(
	entry: UpdateEntry,
	savedName: string | undefined,
	from: string,
	to: string,
	scope: RenameScope,
): UpdateEntry {
	const saved = scope.savedOf(entry.type, entry.name);
	if (saved === undefined) return entry;
	const isRenamedType = (type: unknown) =>
		typeof type === "string" && sameTypeName(type, scope.componentType);
	let patch = entry.patch;
	let before = entry.before;
	for (const field of scope.incoming) {
		const typeField = field.typeFromField;
		if (
			field.type !== entry.type ||
			typeField === null ||
			!(typeField in entry.patch)
		)
			continue;
		for (const [attribute, value] of Object.entries(saved)) {
			if (attribute in entry.patch || !namesTheType(attribute, field)) continue;
			const cascaded =
				isRenamedType(saved[typeField]) && value === savedName ? to : value;
			const meant =
				isRenamedType(entry.patch[typeField]) && value === from ? to : value;
			if (cascaded !== meant) {
				patch = { ...patch, [attribute]: meant };
				before = { ...before, [attribute]: value ?? null };
			}
		}
	}
	return patch === entry.patch ? entry : { ...entry, patch, before };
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
	const savedName =
		findEntry(draft, renamed)?.op === "create" ? undefined : renamed.name;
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
				return (
					patch === entry.patch
						? [entry]
						: withoutNoOps(entry, patch, namesAsSaved(entry))
				).map((each) => pinned(each, savedName, from, to, scope));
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

// Whether an update may move a reference in `field`, which its patch leaves to the
// saved row, onto or off `componentType` by patching only the field that holds its type:
// a field not yet read is typed by any patched field but its own.
function mayRetarget(
	entry: UpdateEntry,
	field: IncomingField,
	componentType: string,
): boolean {
	if (field.pattern === null && field.field in entry.patch) return false;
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

// The component's own delete, or the cascade that takes it.
function deletedBy(draft: Draft, key: EntryKey): DeleteEntry | undefined {
	const deletes = draft.entries.filter(
		(entry): entry is DeleteEntry => entry.op === "delete",
	);
	return (
		deletes.find((entry) => sameKey(entry, key)) ??
		deletes.find(
			(entry) =>
				entry.cascade &&
				entry.referrers.some((referrer) => sameKey(referrer, key)),
		)
	);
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
