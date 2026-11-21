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
	id?: string;
	body: ComponentBody;
	saved?: ComponentBody;
	status?: "created" | "updated" | "deleted";
	changed: readonly string[];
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
