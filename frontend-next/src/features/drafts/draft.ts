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
