import type { ComponentBatch } from "@tz-ps-conductor/sdk/generated/model/componentBatch";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentOperation } from "@tz-ps-conductor/sdk/generated/model/componentOperation";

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

// A field, of any type, whose value names a component of the renamed type. A port
// family's `pattern` is the family's own, which each member's whole name matches;
// a plain field's is null.
export interface IncomingField {
	type: string;
	field: string;
	pattern: string | null;
}

type RowStatus = "created" | "updated" | "deleted";

// `key` is the entry key's name; `saved` is the component as the base version holds
// it, absent for one the draft creates.
export interface DraftRow {
	key: string;
	body: ComponentBody;
	saved?: ComponentBody;
	status?: RowStatus;
	changed: readonly string[];
}

export function emptyDraft(baseVersion: string): Draft {
	return { baseVersion, entries: [] };
}

export const entryId = ({ type, name }: EntryKey) => `${type}/${name}`;

export const sameKey = (a: EntryKey, b: EntryKey) =>
	a.type === b.type && a.name === b.name;

export function findEntry(draft: Draft, key: EntryKey): DraftEntry | undefined {
	return draft.entries.find((entry) => sameKey(entry, key));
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
	incoming: readonly IncomingField[],
): Attributes {
	const fields = incoming.filter((field) => field.type === type);
	let rewritten: Attributes | undefined;
	for (const [attribute, value] of Object.entries(attributes)) {
		if (
			value === from &&
			fields.some((field) => namesTheType(attribute, field))
		) {
			rewritten ??= { ...attributes };
			rewritten[attribute] = to;
		}
	}
	return rewritten ?? attributes;
}

function rewriteReferences(
	draft: Draft,
	renamed: EntryKey,
	from: string,
	to: string,
	incoming: readonly IncomingField[],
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
				const body = rewrite(entry.body, entry.type, from, to, incoming);
				return [body === entry.body ? entry : { ...entry, body }];
			}
			if (entry.op === "update") {
				const patch = rewrite(entry.patch, entry.type, from, to, incoming);
				return patch === entry.patch ? [entry] : withoutNoOps(entry, patch);
			}
			return [entry];
		}),
	};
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

// `incoming` lists the fields that can name a component of `key.type`: a reference
// to the old name inside another draft entry follows the rename. The server rewrites
// saved components itself.
export function renameComponent(
	draft: Draft,
	key: EntryKey,
	newName: string,
	saved: ComponentBody | undefined,
	incoming: readonly IncomingField[],
): Draft {
	const entry = findEntry(draft, key);
	if (entry?.op === "delete") {
		return draft;
	}
	const from = entry === undefined ? key.name : currentName(entry);
	const rewritten = rewriteReferences(draft, key, from, newName, incoming);
	if (entry?.op === "create") {
		return replaceEntry(rewritten, key, { ...entry, name: newName });
	}
	return replaceEntry(
		rewritten,
		key,
		withField(entry, key, "name", newName, saved),
	);
}

export function revertField(
	draft: Draft,
	key: EntryKey,
	field: string,
	incoming: readonly IncomingField[],
): Draft {
	const entry = findEntry(draft, key);
	if (entry?.op !== "update" || !(field in entry.patch)) {
		return draft;
	}
	if (field === "name") {
		return renameComponent(draft, key, key.name, undefined, incoming);
	}
	return replaceEntry(
		draft,
		key,
		withField(entry, key, field, entry.before[field], undefined),
	);
}

export function revertEntry(
	draft: Draft,
	key: EntryKey,
	incoming: readonly IncomingField[],
): Draft {
	return replaceEntry(
		revertField(draft, key, "name", incoming),
		key,
		undefined,
	);
}

export function createComponent(
	draft: Draft,
	type: string,
	{ name, ...body }: Attributes & { name: string },
): Draft {
	return replaceEntry(
		draft,
		{ type, name },
		{ op: "create", type, name, body },
	);
}

// A cascade's `referrers` are the components it takes with the deleted one; an entry
// for any of them leaves the draft, since the server answers a later operation on
// one with 404.
export function deleteComponent(
	draft: Draft,
	key: EntryKey,
	{ cascade, referrers }: { cascade: boolean; referrers: readonly EntryKey[] },
	incoming: readonly IncomingField[],
): Draft {
	const created = findEntry(draft, key)?.op === "create";
	const reverted = revertEntry(draft, key, incoming);
	if (created) {
		return reverted;
	}
	const covered = cascade ? referrers : [];
	const kept = reverted.entries.filter(
		(entry) =>
			entry.op === "create" ||
			!covered.some((referrer) => sameKey(referrer, entry)),
	);
	return {
		...reverted,
		entries: [
			...kept,
			{ op: "delete", ...key, cascade, referrers: [...referrers] },
		],
	};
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
// names, and deletes last, when the server checks referrers.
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

// The component's own delete, or the cascade that takes it.
export function deletedBy(
	draft: Draft,
	key: EntryKey,
): DeleteEntry | undefined {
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

export function restoreComponent(draft: Draft, key: EntryKey): Draft {
	const entry = deletedBy(draft, key);
	return entry === undefined ? draft : replaceEntry(draft, entry, undefined);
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

export function typeCounts(draft: Draft): Map<string, number> {
	const counts = new Map<string, number>();
	for (const entry of draft.entries) {
		counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
	}
	return counts;
}

// A cascade's referrers go with the delete that takes them, and a component a draft
// removes twice counts once. A draft the network has moved past holds names the saved
// counts cannot check, so only a rebase puts it in.
export function countsWithDraft(
	saved: Readonly<Record<string, number>>,
	draft: Draft | undefined,
	currentVersion?: string | null,
): Record<string, number> {
	const counts = { ...saved };
	if (
		draft === undefined ||
		(currentVersion != null && draft.baseVersion !== currentVersion)
	) {
		return counts;
	}
	const bump = (type: string, by: number) => {
		counts[type] = Math.max(0, (counts[type] ?? 0) + by);
	};
	const removed = new Set<string>();
	const remove = (key: EntryKey) => {
		const id = JSON.stringify([key.type, key.name]);
		if (!removed.has(id)) {
			removed.add(id);
			bump(key.type, -1);
		}
	};
	for (const entry of draft.entries) {
		if (entry.op === "create") {
			bump(entry.type, 1);
		} else if (entry.op === "delete") {
			remove(entry);
			for (const referrer of entry.cascade ? entry.referrers : []) {
				remove(referrer);
			}
		}
	}
	return counts;
}
