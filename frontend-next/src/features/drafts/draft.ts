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
