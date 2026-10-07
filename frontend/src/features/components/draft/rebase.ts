import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import { nextFreeName } from "../grid/values";
import {
	currentName,
	type DeleteEntry,
	type Draft,
	type DraftEntry,
	deleteComponent,
	type EntryKey,
	type IncomingField,
	renameComponent,
	sameValue,
	type UpdateEntry,
} from "./draft";

export interface AtVersion {
	target: string;
	// The touched types' components at the target, by url token.
	components: ReadonlyMap<string, readonly ComponentBody[]>;
	// Each cascade delete's closure at the target, by `entryId`.
	closures: ReadonlyMap<string, readonly EntryKey[]>;
}

export interface FieldConflict {
	field: string;
	before: unknown;
	mine: unknown;
	theirs: unknown;
}

// `entry` is the draft entry less the fields the target already holds at the draft's
// value; a conflicting field still holds mine.
export interface RebaseItem {
	entry: DraftEntry;
	outcome: "carried" | "dropped" | "flagged";
	dropped?: "already-deleted" | "already-applied";
	conflicts: FieldConflict[];
	gone?: boolean;
	taken?: { name: string; suggestion: string };
	grew?: { closure: EntryKey[]; added: EntryKey[] };
}

export interface Rebase {
	target: string;
	items: RebaseItem[];
}

export interface Choice {
	drop?: boolean;
	keep?: boolean;
	rename?: string;
	fields?: Record<string, "mine" | "theirs">;
}

// By `entryId` of the item's entry.
export type Choices = ReadonlyMap<string, Choice>;

export const entryId = ({ type, name }: EntryKey) => `${type}/${name}`;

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
	saved: ReadonlyMap<string, ComponentBody>,
	closures: AtVersion["closures"],
): RebaseItem {
	if (!saved.has(entry.name)) {
		return dropped(entry, "already-deleted");
	}
	if (!entry.cascade) {
		return carried(entry);
	}
	const closure = [...(closures.get(entryId(entry)) ?? entry.referrers)];
	const before = new Set(entry.referrers.map(entryId));
	const added = closure.filter((key) => !before.has(entryId(key)));
	return added.length === 0
		? carried({ ...entry, referrers: closure })
		: {
				entry,
				outcome: "flagged",
				conflicts: [],
				grew: { closure, added },
			};
}

function planUpdate(
	entry: UpdateEntry,
	saved: ReadonlyMap<string, ComponentBody>,
	suggest: (type: string, name: string) => string,
): RebaseItem {
	const body = saved.get(entry.name);
	if (body === undefined) {
		return { entry, outcome: "flagged", conflicts: [], gone: true };
	}
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	const conflicts: FieldConflict[] = [];
	for (const [field, mine] of Object.entries(entry.patch)) {
		if (field === "name") {
			continue;
		}
		const theirs = body[field] ?? null;
		if (sameValue(theirs, entry.before[field])) {
			continue;
		}
		if (sameValue(theirs, mine)) {
			delete patch[field];
			delete before[field];
		} else {
			conflicts.push({ field, before: entry.before[field], mine, theirs });
		}
	}
	if (Object.keys(patch).length === 0) {
		return dropped(entry, "already-applied");
	}
	const next = { ...entry, patch, before };
	const name = currentName(next);
	const taken =
		name !== entry.name && saved.has(name)
			? { name, suggestion: suggest(entry.type, name) }
			: undefined;
	return conflicts.length === 0 && taken === undefined
		? carried(next)
		: {
				entry: next,
				outcome: "flagged",
				conflicts,
				...(taken === undefined ? {} : { taken }),
			};
}

export function planRebase(draft: Draft, atVersion: AtVersion): Rebase {
	const savedOf = (type: string) =>
		new Map(
			(atVersion.components.get(type) ?? []).map((body) => [body.name, body]),
		);
	const suggest = (type: string, name: string) =>
		nextFreeName(name, [
			...savedOf(type).keys(),
			...draft.entries.filter((entry) => entry.type === type).map(currentName),
		]);

	const items = draft.entries.map((entry): RebaseItem => {
		const saved = savedOf(entry.type);
		if (entry.op === "delete") {
			return planDelete(entry, saved, atVersion.closures);
		}
		if (entry.op === "create") {
			return saved.has(entry.name)
				? {
						entry,
						outcome: "flagged",
						conflicts: [],
						taken: {
							name: entry.name,
							suggestion: suggest(entry.type, entry.name),
						},
					}
				: carried(entry);
		}
		return planUpdate(entry, saved, suggest);
	});
	return { target: atVersion.target, items };
}

function resolved(item: RebaseItem, choice: Choice | undefined): boolean {
	if (item.outcome !== "flagged" || choice?.drop === true) {
		return true;
	}
	return (
		item.gone !== true &&
		item.conflicts.every(
			(conflict) => choice?.fields?.[conflict.field] !== undefined,
		) &&
		(item.taken === undefined ||
			(choice?.rename !== undefined &&
				choice.rename !== "" &&
				choice.rename !== item.taken.name)) &&
		(item.grew === undefined || choice?.keep === true)
	);
}

export function unresolved(rebase: Rebase, choices: Choices): number {
	return rebase.items.filter(
		(item) => !resolved(item, choices.get(entryId(item.entry))),
	).length;
}

function chooseFields(
	item: RebaseItem,
	choice: Choice | undefined,
): DraftEntry | undefined {
	const { entry } = item;
	if (entry.op !== "update" || item.conflicts.length === 0) {
		return entry;
	}
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	for (const conflict of item.conflicts) {
		if (choice?.fields?.[conflict.field] === "theirs") {
			delete patch[conflict.field];
			delete before[conflict.field];
		} else {
			before[conflict.field] = conflict.theirs;
		}
	}
	return Object.keys(patch).length === 0
		? undefined
		: { ...entry, patch, before };
}

// `incoming` lists, by url token, the fields that can name a component of that type,
// so that a rename chosen here follows into the other entries.
export function applyRebase(
	draft: Draft,
	rebase: Rebase,
	choices: Choices,
	incoming: ReadonlyMap<string, readonly IncomingField[]>,
): Draft {
	const entries: DraftEntry[] = [];
	const renames: [EntryKey, string][] = [];
	const cascades: [EntryKey, EntryKey[]][] = [];
	for (const item of rebase.items) {
		const choice = choices.get(entryId(item.entry));
		if (item.outcome === "dropped" || item.gone || choice?.drop) {
			continue;
		}
		const entry = chooseFields(item, choice);
		if (entry === undefined) {
			continue;
		}
		entries.push(entry);
		const key = { type: entry.type, name: entry.name };
		if (item.taken !== undefined && choice?.rename !== undefined) {
			renames.push([key, choice.rename]);
		}
		if (item.grew !== undefined) {
			cascades.push([key, item.grew.closure]);
		}
	}
	let next: Draft = { ...draft, baseVersion: rebase.target, entries };
	for (const [key, name] of renames) {
		next = renameComponent(
			next,
			key,
			name,
			undefined,
			incoming.get(key.type) ?? [],
		);
	}
	for (const [key, referrers] of cascades) {
		next = deleteComponent(
			next,
			key,
			{ cascade: true, referrers },
			incoming.get(key.type) ?? [],
		);
	}
	return next;
}
