import type {
	ComponentBody,
	ComponentReferrer,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type Attributes,
	currentName,
	type Draft,
	deleteComponent,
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
	// Deletes the draft already holds whose cascade the reverts reach further.
	widened: { key: EntryKey; referrers: EntryKey[] }[];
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

const namesTheType = (attribute: string, field: IncomingField) =>
	field.pattern === null
		? attribute === field.field
		: new RegExp(field.pattern).test(attribute);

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
	for (const entry of draft.entries) {
		if (entry.op !== "create" || !graph.rows.has(entry.type)) continue;
		found.push({
			key: { type: entry.type, name: entry.name },
			values: { name: entry.name, ...entry.body },
			names: [entry.name],
			created: true,
		});
	}
	return found;
}

// Each attribute of `candidate` that names one of `names`, a component of `type`, and
// whether it requires it. A typed reference is read through the row's own type field.
function naming(
	candidate: Candidate,
	type: string,
	names: readonly string[],
	graph: ReferenceGraph,
): { attribute: string; required: boolean }[] {
	const fields = (graph.incoming.get(type) ?? []).filter(
		(field) => field.type === candidate.key.type,
	);
	if (fields.length === 0) return [];
	const componentType = graph.componentTypeOf(type);
	return Object.entries(candidate.values).flatMap(([attribute, value]) => {
		if (typeof value !== "string" || !names.includes(value)) return [];
		const field = fields.find(
			(each) =>
				namesTheType(attribute, each) &&
				(each.typeFromField === null ||
					sameTypeName(candidate.values[each.typeFromField], componentType)),
		);
		return field === undefined ? [] : [{ attribute, required: field.required }];
	});
}

interface Node {
	key: EntryKey;
	names: string[];
}

// Every candidate a required reference ties to `root`, directly or through another, as
// the server's cascade finds them.
function cascadeOf(
	root: Node,
	candidates: readonly Candidate[],
	graph: ReferenceGraph,
): Candidate[] {
	const taken = new Set([id(root.key)]);
	const found: Candidate[] = [];
	let frontier = [root];
	while (frontier.length > 0) {
		const next: Node[] = [];
		for (const node of frontier) {
			for (const candidate of candidates) {
				if (
					taken.has(id(candidate.key)) ||
					!naming(candidate, node.key.type, node.names, graph).some(
						(each) => each.required,
					)
				) {
					continue;
				}
				taken.add(id(candidate.key));
				found.push(candidate);
				next.push({ key: candidate.key, names: candidate.names });
			}
		}
		frontier = next;
	}
	return found;
}

function rootNode(draft: Draft, root: DeleteRoot): Node | undefined {
	if (root.created) {
		const entry = findCreate(draft, root.key, root.id);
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
	const candidates = candidatesOf(draft, graph);
	const types = new Set<string>();
	const nodes = [
		...roots.flatMap((root) => rootNode(draft, root) ?? []),
		...existingDeletes(draft),
	];
	for (const node of nodes) {
		types.add(node.key.type);
		for (const each of cascadeOf(node, candidates, graph))
			types.add(each.key.type);
	}
	return types;
}

// A chosen root a draft change has since taken away is left out. A create leaves the
// draft with every create that requires it; a saved row that requires it becomes a
// root of its own. A saved root inside another's cascade joins only through it. A
// component already deleted stays among a new cascade's referrers, so a Restore of the
// other delete leaves it deleted, but is not listed again.
export function planDeletes(
	draft: Draft,
	roots: readonly DeleteRoot[],
	graph: ReferenceGraph,
): DeletePlan {
	const candidates = candidatesOf(draft, graph);
	const chosen = roots.flatMap((root) => {
		const node = rootNode(draft, root);
		return node === undefined ? [] : [{ node, created: root.created }];
	});
	const removed = new Map<string, EntryKey>();
	const promoted: Candidate[] = [];
	for (const { node, created } of chosen) {
		if (!created) continue;
		removed.set(id(node.key), node.key);
		for (const each of cascadeOf(node, candidates, graph)) {
			if (each.created) removed.set(id(each.key), each.key);
			else if (!promoted.some((other) => sameKey(other.key, each.key)))
				promoted.push(each);
		}
	}
	const closureOf = (node: Node) => ({
		node,
		cascade: cascadeOf(node, candidates, graph).filter(
			(each) => !removed.has(id(each.key)),
		),
	});
	const keep = (closures: ReturnType<typeof closureOf>[]) => {
		let kept: ReturnType<typeof closureOf>[] = [];
		for (const closure of closures) {
			if (
				kept.some((other) =>
					other.cascade.some((each) => sameKey(each.key, closure.node.key)),
				)
			) {
				continue;
			}
			kept = kept.filter(
				(other) =>
					!closure.cascade.some((each) => sameKey(each.key, other.node.key)),
			);
			kept.push(closure);
		}
		return kept;
	};
	const chosenSaved = chosen
		.filter((each) => !each.created)
		.map((each) => each.node);
	const first = keep(chosenSaved.map(closureOf));
	const covered = (key: EntryKey) =>
		deletedBy(draft, key) !== undefined ||
		first.some((closure) =>
			closure.cascade.some((each) => sameKey(each.key, key)),
		);
	// A row another delete already takes keeps that delete alone; its end that names a
	// create the plan removes goes back to the saved value, so a Restore finds it whole.
	const reverts = promoted.flatMap((candidate) =>
		covered(candidate.key)
			? [
					{
						key: candidate.key,
						attributes: [...removed.values()].flatMap((create) =>
							naming(candidate, create.type, [create.name], graph)
								.filter((each) => each.required)
								.map((each) => each.attribute),
						),
					},
				]
			: [],
	);
	const uncovered = promoted.filter((candidate) => !covered(candidate.key));
	// Every cascade is found over the rows as the reverts and removed creates leave them.
	const after = applyChanges(draft, reverts, [...removed.values()]);
	const reverted = candidatesOf(after, graph);
	const closureAfter = (node: Node) => ({
		node,
		cascade: cascadeOf(node, reverted, graph).filter(
			(each) => !removed.has(id(each.key)),
		),
	});
	const kept = keep(
		[
			...chosenSaved,
			...uncovered.map((each) => ({ key: each.key, names: each.names })),
		].map(closureAfter),
	);
	const widened = existingDeletes(draft).flatMap((node) => {
		if (!graph.incoming.has(node.key.type)) return [];
		const entry = deletedBy(draft, node.key);
		const held = entry?.op === "delete" ? entry.referrers : [];
		const added = closureAfter(node).cascade.filter(
			(each) => !held.some((key) => sameKey(key, each.key)),
		);
		return added.length === 0
			? []
			: [
					{
						key: node.key,
						referrers: [...held, ...added.map((each) => each.key)],
						added,
					},
				];
	});

	const targets = chosen.map(({ node }) => node);
	const shown = (key: EntryKey) => {
		const entry = findEntry(draft, key);
		return entry === undefined ? key.name : currentName(entry);
	};
	const rows: PlannedRow[] = targets.map(({ key }) => ({
		...key,
		shown: shown(key),
		target: true,
		attributes: [],
		unsaved: findEntry(draft, key)?.op === "create",
	}));
	const listed = new Set(rows.map((row) => id(row)));
	const attributesOf = (candidate: Candidate) =>
		targets.flatMap((target) =>
			naming(candidate, target.key.type, target.names, graph)
				.filter((each) => each.required)
				.map((each) => each.attribute),
		);
	const taken = [
		...candidates.filter((each) => removed.has(id(each.key))),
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
		rows.push({
			...candidate.key,
			shown: shown(candidate.key),
			target: false,
			attributes: attributesOf(candidate),
			unsaved: candidate.created,
		});
	}

	const gone = [
		...targets,
		...taken.map((each) => ({ key: each.key, names: each.names })),
	];
	const goneIds = new Set(gone.map((each) => id(each.key)));
	const advisory: ComponentReferrer[] = [];
	for (const candidate of reverted) {
		if (
			goneIds.has(id(candidate.key)) ||
			deletedBy(draft, candidate.key) !== undefined
		) {
			continue;
		}
		for (const node of gone) {
			for (const { attribute, required } of naming(
				candidate,
				node.key.type,
				node.names,
				graph,
			)) {
				const name = shown(candidate.key);
				if (
					!required &&
					!advisory.some(
						(each) =>
							each.type === candidate.key.type &&
							each.name === name &&
							each.attribute === attribute,
					)
				) {
					advisory.push({ type: candidate.key.type, name, attribute });
				}
			}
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
		rows,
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
	for (const key of created) {
		next = deleteComponent(next, key, { cascade: false, referrers: [] });
	}
	return next;
}

// Asks nothing: it removes only the creates it was given, and leaves nothing naming
// nothing.
export const isQuiet = (plan: DeletePlan) =>
	plan.deletes.length === 0 &&
	plan.widened.length === 0 &&
	plan.rows.every((row) => row.target) &&
	plan.advisory.length === 0;

// `revertName` takes back a rename of a saved root, with its references, before the
// delete replaces its entry; the delete is sent under the saved name.
export function applyDeletePlan(
	draft: Draft,
	plan: DeletePlan,
	revertName: (draft: Draft, key: EntryKey) => Draft,
): Draft {
	let next = applyChanges(draft, plan.reverts, plan.created);
	for (const { key, referrers } of plan.widened) {
		next = {
			...next,
			entries: next.entries.map((entry) =>
				entry.op === "delete" && sameKey(entry, key)
					? { ...entry, cascade: true, referrers }
					: entry,
			),
		};
	}
	for (const { key, cascade, referrers } of plan.deletes) {
		next = deleteComponent(revertName(next, key), key, { cascade, referrers });
	}
	return next;
}
