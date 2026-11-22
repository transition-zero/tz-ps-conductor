import type {
	ComponentBody,
	ComponentReferrer,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type Attributes,
	type CreateEntry,
	currentName,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findCreate,
	findEntry,
	type IncomingField,
	revertFields,
	sameKey,
} from "@/features/drafts/draft";

// A field of another type that can name a component of the type it is listed under.
export interface ReferenceField extends IncomingField {
	required: boolean;
}

export interface ReferenceGraph {
	componentTypeOf: (type: string) => string;
	// By the url token of the type named: every field that can name one of its
	// components.
	incoming: ReadonlyMap<string, readonly ReferenceField[]>;
	// By url token: the rows at the draft's base of each type holding such a field.
	rows: ReadonlyMap<string, readonly ComponentBody[]>;
}

// `id` tells a create from another given its name since.
export interface DeleteRoot {
	key: EntryKey;
	created: boolean;
	id?: string;
}

// `shown` is the name the draft gives it. `attributes` bind a direct referrer to a
// target; one the cascade reaches through another has none.
export interface PlannedRow extends EntryKey {
	shown: string;
	// The component it refers to, when that is not a target: a held delete's.
	refersTo?: string;
	target: boolean;
	attributes: string[];
	unsaved: boolean;
}

export interface DeletePlan {
	deletes: { key: EntryKey; cascade: boolean; referrers: EntryKey[] }[];
	// Creates that only leave the draft: chosen ones, and those requiring one.
	created: EntryKey[];
	// Fields of rows the plan does not delete that go back to their saved value.
	reverts: { key: EntryKey; attributes: string[] }[];
	// Deletes the draft already holds whose cascade this plan reaches further.
	widened: { key: EntryKey; referrers: EntryKey[] }[];
	// Saved roots a widened delete takes, whose own edits go as a delete's would.
	folded: EntryKey[];
	// Every saved root, its own delete, folded or taken by another's cascade: its own
	// edits go, as the plan's cascades assumed.
	dropped: EntryKey[];
	rows: PlannedRow[];
	advisory: ComponentReferrer[];
}

interface Candidate {
	key: EntryKey;
	// The row as Save leaves it before the deletes run: the server applies every update
	// and create first, and its cascade follows those rows.
	values: Attributes;
	names: string[];
	created: boolean;
}

const id = ({ type, name }: EntryKey) => JSON.stringify([type, name]);

const sameTypeName = (a: unknown, b: string) =>
	typeof a === "string" && a.trim().toLowerCase() === b.trim().toLowerCase();

function candidatesOf(draft: Draft, graph: ReferenceGraph): Candidate[] {
	const found: Candidate[] = [];
	for (const [type, rows] of graph.rows) {
		for (const saved of rows) {
			const key = { type, name: saved.name };
			const entry = findEntry(draft, key);
			if (entry?.op === "create") continue;
			const values =
				entry?.op === "update" ? { ...saved, ...entry.patch } : saved;
			const name = entry === undefined ? saved.name : currentName(entry);
			found.push({
				key,
				values,
				names: name === saved.name ? [name] : [saved.name, name],
				created: false,
			});
		}
	}
	const seen = new Set(found.map((each) => id(each.key)));
	for (const entry of draft.entries) {
		if (!graph.rows.has(entry.type)) continue;
		if (entry.op === "create") {
			found.push({
				key: { type: entry.type, name: entry.name },
				values: { name: entry.name, ...entry.body },
				names: [entry.name],
				created: true,
			});
		} else if (entry.op === "update" && !seen.has(id(entry))) {
			// A row whose saved rows were not read: only the draft names a create.
			const name = currentName(entry);
			found.push({
				key: { type: entry.type, name: entry.name },
				values: { name, ...entry.patch },
				names: name === entry.name ? [name] : [entry.name, name],
				created: false,
			});
		}
	}
	return found;
}

interface Reference {
	candidate: Candidate;
	attribute: string;
	required: boolean;
}

// The rows, and by `id` of the component named, each reference to it. Built once, so a
// cascade looks up what names a component rather than scanning every row.
interface Rows {
	candidates: Candidate[];
	naming: Map<string, Reference[]>;
}

function rowsOf(draft: Draft, graph: ReferenceGraph): Rows {
	const candidates = candidatesOf(draft, graph);
	const held = new Map<
		string,
		{
			target: string;
			componentType: string;
			field: ReferenceField;
			names: (attribute: string) => boolean;
		}[]
	>();
	for (const [target, fields] of graph.incoming) {
		const componentType = graph.componentTypeOf(target);
		for (const field of fields) {
			const pattern = field.pattern === null ? null : new RegExp(field.pattern);
			const list = held.get(field.type) ?? [];
			list.push({
				target,
				componentType,
				field,
				names: (attribute) =>
					pattern === null
						? attribute === field.field
						: pattern.test(attribute),
			});
			held.set(field.type, list);
		}
	}
	const naming = new Map<string, Reference[]>();
	const seen = new Set<string>();
	for (const candidate of candidates) {
		const fields = held.get(candidate.key.type);
		if (fields === undefined) continue;
		const at = id(candidate.key);
		for (const [attribute, value] of Object.entries(candidate.values)) {
			if (typeof value !== "string") continue;
			for (const { target, componentType, field, names } of fields) {
				if (
					!names(attribute) ||
					(field.typeFromField !== null &&
						!sameTypeName(candidate.values[field.typeFromField], componentType))
				) {
					continue;
				}
				const once = JSON.stringify([at, attribute, target]);
				if (seen.has(once)) continue;
				seen.add(once);
				const named = id({ type: target, name: value });
				const list = naming.get(named);
				const reference = { candidate, attribute, required: field.required };
				if (list === undefined) naming.set(named, [reference]);
				else list.push(reference);
			}
		}
	}
	return { candidates, naming };
}

const referencesTo = (rows: Rows, { key, names }: Node): Reference[] =>
	names.flatMap((name) => rows.naming.get(id({ type: key.type, name })) ?? []);

// Each attribute of `candidate` that names `node`, and whether it requires it. A typed
// reference is read through the row's own type field.
const naming = (rows: Rows, candidate: Candidate, node: Node) =>
	referencesTo(rows, node).filter((each) =>
		sameKey(each.candidate.key, candidate.key),
	);

interface Node {
	key: EntryKey;
	names: string[];
}

// Every candidate a required reference ties to `root`, directly or through another, as
// the server's cascade finds them.
function cascadeOf(root: Node, rows: Rows): Candidate[] {
	const taken = new Set([id(root.key)]);
	const found: Candidate[] = [];
	let frontier = [root];
	while (frontier.length > 0) {
		const next: Node[] = [];
		for (const node of frontier) {
			for (const { candidate, required } of referencesTo(rows, node)) {
				if (!required || taken.has(id(candidate.key))) continue;
				taken.add(id(candidate.key));
				found.push(candidate);
				next.push({ key: candidate.key, names: candidate.names });
			}
		}
		frontier = next;
	}
	return found;
}

// Each create of the draft by type and `id`, so a chosen create is found wherever a
// rename moved it without scanning the entries for each.
const createsById = (draft: Draft) =>
	new Map(
		draft.entries.flatMap((entry) =>
			entry.op === "create" && entry.id !== undefined
				? [[JSON.stringify([entry.type, entry.id]), entry] as const]
				: [],
		),
	);

function rootNode(
	draft: Draft,
	root: DeleteRoot,
	creates: ReadonlyMap<string, CreateEntry>,
): Node | undefined {
	if (root.created) {
		const entry =
			root.id === undefined
				? findCreate(draft, root.key, undefined)
				: creates.get(JSON.stringify([root.key.type, root.id]));
		return entry === undefined
			? undefined
			: { key: { type: entry.type, name: entry.name }, names: [entry.name] };
	}
	const entry = findEntry(draft, root.key);
	if (entry?.op === "create" || deletedBy(draft, root.key) !== undefined)
		return undefined;
	const name = entry === undefined ? root.key.name : currentName(entry);
	return {
		key: root.key,
		names: name === root.key.name ? [name] : [root.key.name, name],
	};
}

const existingDeletes = (draft: Draft): Node[] =>
	draft.entries.flatMap((entry) =>
		entry.op === "delete"
			? [{ key: { type: entry.type, name: entry.name }, names: [entry.name] }]
			: [],
	);

// The types whose rows a plan of `roots` needs to know what refers to each component it
// takes.
export function takenTypes(
	draft: Draft,
	roots: readonly DeleteRoot[],
	graph: ReferenceGraph,
): Set<string> {
	const rows = rowsOf(draft, graph);
	const creates = createsById(draft);
	const types = new Set<string>();
	const nodes = [
		...roots.flatMap((root) => rootNode(draft, root, creates) ?? []),
		...existingDeletes(draft),
	];
	for (const node of nodes) {
		types.add(node.key.type);
		for (const each of cascadeOf(node, rows)) types.add(each.key.type);
	}
	return types;
}

// A chosen root a draft change has since taken away is left out. A create leaves the
// draft with every create that requires it; a saved row that requires it becomes a
// root of its own, unless another delete already takes it, when only its end naming the
// create goes back. A saved root a held delete's cascade takes once the root's own
// edits go joins that delete, as the server's cascade would take it first. A saved root
// inside another's cascade joins only through it. A component already deleted stays
// among a new cascade's referrers, so a Restore of the other delete leaves it deleted,
// but is not listed again.
export function planDeletes(
	draft: Draft,
	roots: readonly DeleteRoot[],
	graph: ReferenceGraph,
): DeletePlan {
	const rows = rowsOf(draft, graph);
	const creates = createsById(draft);
	const chosen = roots.flatMap((root) => {
		const node = rootNode(draft, root, creates);
		return node === undefined ? [] : [{ node, created: root.created }];
	});
	const removed = new Map<string, EntryKey>();
	const promotedById = new Map<string, Candidate>();
	for (const { node, created } of chosen) {
		if (!created) continue;
		removed.set(id(node.key), node.key);
		for (const each of cascadeOf(node, rows)) {
			if (each.created) removed.set(id(each.key), each.key);
			else promotedById.set(id(each.key), each);
		}
	}
	const promoted = [...promotedById.values()];
	type Closure = { node: Node; cascade: Candidate[] };
	const closureIn = (within: Rows) => (node: Node) => ({
		node,
		cascade: cascadeOf(node, within).filter(
			(each) => !removed.has(id(each.key)),
		),
	});
	// A closure absorbs any kept root its cascade takes; that root's own cascade is
	// inside the absorbing one, so `taken` never needs to shrink.
	const keep = (closures: Closure[]) => {
		const kept = new Map<string, Closure>();
		const taken = new Set<string>();
		for (const closure of closures) {
			if (taken.has(id(closure.node.key))) continue;
			for (const each of closure.cascade) {
				const at = id(each.key);
				kept.delete(at);
				taken.add(at);
			}
			kept.set(id(closure.node.key), closure);
		}
		return [...kept.values()];
	};
	const chosenSaved = chosen
		.filter((each) => !each.created)
		.map((each) => each.node);
	const first = keep(chosenSaved.map(closureIn(rows)));
	const firstTaken = new Set(
		first.flatMap((closure) => closure.cascade.map((each) => id(each.key))),
	);
	const covered = (key: EntryKey) =>
		deletedBy(draft, key) !== undefined || firstTaken.has(id(key));
	const reverts = promoted.flatMap((candidate) =>
		covered(candidate.key)
			? [
					{
						key: candidate.key,
						attributes: [...removed.values()].flatMap((create) =>
							naming(rows, candidate, { key: create, names: [create.name] })
								.filter((each) => each.required)
								.map((each) => each.attribute),
						),
					},
				]
			: [],
	);
	const uncovered = promoted.filter((candidate) => !covered(candidate.key));
	const savedRoots = [
		...chosenSaved,
		...uncovered.map((each) => ({ key: each.key, names: each.names })),
	];
	// The rows as Save leaves them: the reverts made, the removed creates gone, and each
	// saved root's own edits gone, as its delete drops them.
	const changed = applyChanges(draft, reverts, [...removed.values()]);
	const rootKeys = new Set(savedRoots.map(({ key }) => id(key)));
	const after: Draft = {
		...changed,
		entries: changed.entries.filter(
			(entry) => entry.op === "delete" || !rootKeys.has(id(entry)),
		),
	};
	const final = rowsOf(after, graph);
	// A held delete takes only what this plan newly ties to it.
	// A saved root it takes joins it with the root's own cascade, found under both the
	// root's names, so the batch never deletes a row the server's cascade removed
	// earlier in it.
	const rootIds = new Set(savedRoots.map((node) => id(node.key)));
	const widened = existingDeletes(draft).flatMap((node) => {
		if (!graph.incoming.has(node.key.type)) return [];
		const entry = deletedBy(draft, node.key);
		const held = new Set(
			(entry?.op === "delete" ? entry.referrers : []).map(id),
		);
		const before = new Set(cascadeOf(node, rows).map((each) => id(each.key)));
		// One that took nothing turns its cascade on, which takes every row naming it.
		const takes = entry?.op === "delete" && entry.cascade;
		const reached = closureIn(final)(node).cascade;
		const tied = reached.some(
			(each) => !before.has(id(each.key)) || rootIds.has(id(each.key)),
		);
		const reachedIds = new Set(reached.map((each) => id(each.key)));
		const fromRoots = savedRoots
			.filter((root) => reachedIds.has(id(root.key)))
			.flatMap((root) => closureIn(final)(root).cascade);
		const added: Candidate[] = [];
		const addedIds = new Set<string>();
		for (const each of [
			...reached.filter(
				(candidate) =>
					!before.has(id(candidate.key)) ||
					rootIds.has(id(candidate.key)) ||
					(!takes && tied),
			),
			...fromRoots,
		]) {
			const at = id(each.key);
			if (held.has(at) || addedIds.has(at) || at === id(node.key)) continue;
			addedIds.add(at);
			added.push(each);
		}
		return added.length === 0
			? []
			: [
					{
						key: node.key,
						referrers: [
							...(entry?.op === "delete" ? entry.referrers : []),
							...added.map((each) => each.key),
						],
						added,
						node,
					},
				];
	});
	const folded = new Set(
		widened.flatMap((each) => each.added.map((added) => id(added.key))),
	);
	const kept = keep(
		savedRoots
			.filter((node) => !folded.has(id(node.key)))
			.map(closureIn(final)),
	);

	const targets = chosen.map(({ node }) => node);
	const shown = (key: EntryKey) => {
		const entry = findEntry(draft, key);
		return entry === undefined ? key.name : currentName(entry);
	};
	const planned: PlannedRow[] = targets.map(({ key }) => ({
		...key,
		shown: shown(key),
		target: true,
		attributes: [],
		unsaved: findEntry(draft, key)?.op === "create",
	}));
	const listed = new Set(planned.map((row) => id(row)));
	const binding = new Map<string, string[]>();
	for (const target of targets) {
		for (const { candidate, attribute, required } of referencesTo(
			rows,
			target,
		)) {
			if (!required) continue;
			const at = id(candidate.key);
			const list = binding.get(at);
			if (list === undefined) binding.set(at, [attribute]);
			else if (!list.includes(attribute)) list.push(attribute);
		}
	}
	// A row a held delete takes refers to that delete's component, not to a target.
	const held = new Map<string, { attributes: string[]; refersTo: string }>();
	for (const { node, added } of widened) {
		const addedIds = new Set(added.map((each) => id(each.key)));
		for (const { candidate, attribute, required } of referencesTo(
			final,
			node,
		)) {
			const at = id(candidate.key);
			if (!required || !addedIds.has(at) || binding.has(at)) continue;
			const known = held.get(at);
			if (known === undefined)
				held.set(at, { attributes: [attribute], refersTo: node.key.name });
			else if (!known.attributes.includes(attribute))
				known.attributes.push(attribute);
		}
	}
	const attributesOf = (candidate: Candidate) =>
		binding.get(id(candidate.key)) ??
		held.get(id(candidate.key))?.attributes ??
		[];
	const taken = [
		...rows.candidates.filter((each) => removed.has(id(each.key))),
		...uncovered,
		...kept.flatMap((closure) => closure.cascade),
		...widened.flatMap((each) => each.added),
	];
	for (const candidate of taken) {
		if (
			listed.has(id(candidate.key)) ||
			deletedBy(draft, candidate.key) !== undefined
		) {
			continue;
		}
		listed.add(id(candidate.key));
		planned.push({
			...candidate.key,
			shown: shown(candidate.key),
			target: false,
			attributes: attributesOf(candidate),
			...(held.has(id(candidate.key)) && {
				refersTo: held.get(id(candidate.key))?.refersTo,
			}),
			unsaved: candidate.created,
		});
	}

	const gone = [
		...targets,
		...taken.map((each) => ({ key: each.key, names: each.names })),
	];
	const goneIds = new Set(gone.map((each) => id(each.key)));
	const advisory: ComponentReferrer[] = [];
	const warned = new Set<string>();
	for (const node of gone) {
		for (const { candidate, attribute, required } of referencesTo(
			final,
			node,
		)) {
			if (
				required ||
				goneIds.has(id(candidate.key)) ||
				deletedBy(draft, candidate.key) !== undefined
			) {
				continue;
			}
			const once = JSON.stringify([id(candidate.key), attribute]);
			if (warned.has(once)) continue;
			warned.add(once);
			advisory.push({
				type: candidate.key.type,
				name: shown(candidate.key),
				attribute,
			});
		}
	}

	return {
		deletes: kept.map(({ node, cascade }) => ({
			key: node.key,
			cascade: cascade.length > 0,
			referrers: cascade.map(({ key }) => key),
		})),
		created: [...removed.values()],
		reverts,
		widened: widened.map(({ key, referrers }) => ({ key, referrers })),
		folded: savedRoots
			.filter((node) => folded.has(id(node.key)))
			.map(({ key }) => key),
		dropped: savedRoots.map(({ key }) => key),
		rows: planned,
		advisory,
	};
}

function applyChanges(
	draft: Draft,
	reverts: DeletePlan["reverts"],
	created: readonly EntryKey[],
): Draft {
	let next = draft;
	for (const { key, attributes } of reverts) {
		next = revertFields(
			next,
			key.type,
			attributes.map((field) => ({ name: key.name, field })),
		);
	}
	if (created.length === 0) return next;
	const gone = new Set(created.map(id));
	return {
		...next,
		entries: next.entries.filter(
			(entry) => entry.op !== "create" || !gone.has(id(entry)),
		),
	};
}

// Asks nothing: it removes only the creates it was given, and leaves nothing naming
// nothing.
export const isQuiet = (plan: DeletePlan) =>
	plan.deletes.length === 0 &&
	plan.widened.length === 0 &&
	plan.rows.every((row) => row.target || row.unsaved) &&
	plan.advisory.length === 0;

// `revertName` takes back a rename of a saved root, with its references, before the
// delete replaces its entry; the delete is sent under the saved name.
export function applyDeletePlan(
	draft: Draft,
	plan: DeletePlan,
	revertName: (draft: Draft, key: EntryKey) => Draft,
): Draft {
	let next = applyChanges(draft, plan.reverts, plan.created);
	const roots = plan.dropped;
	for (const key of roots) next = revertName(next, key);
	const widened = new Map(
		plan.widened.map(({ key, referrers }) => [id(key), referrers]),
	);
	const gone = new Set(roots.map(id));
	return {
		...next,
		entries: [
			...next.entries.flatMap((entry): DraftEntry[] => {
				if (entry.op !== "delete") return gone.has(id(entry)) ? [] : [entry];
				const referrers = widened.get(id(entry));
				return referrers === undefined
					? [entry]
					: [{ ...entry, cascade: true, referrers }];
			}),
			...plan.deletes.map(
				({ key, cascade, referrers }): DraftEntry => ({
					op: "delete",
					...key,
					cascade,
					referrers: referrers.map(({ type, name }) => ({ type, name })),
				}),
			),
		],
	};
}
