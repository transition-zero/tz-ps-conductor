import type {
	ComponentBatch,
	ComponentBody,
	ComponentOperation,
} from "@tz-ps-conductor/sdk/generated/model";

export interface EntryKey {
	type: string;
	name: string;
}

export type Attributes = Record<string, unknown>;

export interface UpdateEntry extends EntryKey {
	op: "update";
	patch: Attributes;
	before: Attributes;
}

export interface CreateEntry extends EntryKey {
	op: "create";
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

type ByKey<T> = Map<string, Map<string, T>>;

interface DraftIndex {
	entries: ByKey<DraftEntry>;
	deletes: ByKey<DeleteEntry>;
}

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

export interface DraftRow {
	key: string;
	id?: string;
	body: ComponentBody;
	saved?: ComponentBody;
	status?: "created" | "updated" | "deleted";
	changed: readonly string[];
	followed?: readonly string[];
}

export interface ReferenceField {
	field: string;
	pattern: string | null;
	componentTypes: readonly string[];
	typeFromField: string | null;
}

export interface References {
	fields: readonly ReferenceField[];
	tokens: ReadonlyMap<string, string>;
}

export interface IncomingField {
	type: string;
	field: string;
	pattern: string | null;
	typeFromField: string | null;
}

export interface RenameScope {
	incoming: readonly IncomingField[];
	componentType: string;
	savedOf: (type: string, name: string) => ComponentBody | undefined;
}

export function nameIn(draft: Draft, key: EntryKey): string {
	const entry = findEntry(draft, key);
	return entry === undefined ? key.name : currentName(entry);
}

const typeKey = (name: string) => name.trim().toLowerCase();

const sameTypeName = (a: string, b: string) => typeKey(a) === typeKey(b);

const sameType = (a: unknown, b: unknown) =>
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

function rewrite(
	attributes: Attributes,
	type: string,
	from: string,
	to: string,
	scope: RenameScope,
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

const retyped = (entry: UpdateEntry, typeFromField: string) =>
	typeFromField in entry.patch &&
	!sameType(entry.patch[typeFromField], entry.before[typeFromField]);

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
	const was = findEntry(previous, key);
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
	return replaceEntry(
		draft,
		key,
		Object.keys(patch).length === 0 ? undefined : { ...entry, patch, before },
	);
}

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

export function rowCreate(
	draft: Draft,
	type: string,
	row: DraftRow,
): CreateEntry | undefined {
	const entry = findEntry(draft, { type, name: row.key });
	return entry?.op === "create" && entry.id === row.id ? entry : undefined;
}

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
		const followed = follow(body, entry?.patch ?? {});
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
