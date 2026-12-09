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
	// Each held delete's component it refers to, with the fields that name it, when a
	// held delete rather than a target takes it.
	refersTo?: { name: string; attributes: string[] }[];
	target: boolean;
	attributes: string[];
	unsaved: boolean;
}

export interface DeletePlan {
	deletes: {
		key: EntryKey;
		cascade: boolean;
		referrers: EntryKey[];
		restoredWith?: EntryKey[];
		// Sent before every other delete, so no cascade removes its row first.
		ahead?: boolean;
	}[];
	// Creates that only leave the draft: chosen ones, and those requiring one.
	created: EntryKey[];
	// Fields of rows the plan does not delete that go back to their saved value.
	reverts: { key: EntryKey; attributes: string[] }[];
	// Deletes the draft already holds whose cascade this plan reaches further.
	widened: { key: EntryKey; referrers: EntryKey[] }[];
	// Held deletes whose root an earlier delete of the batch now removes: they join it.
	merged: EntryKey[];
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
	// The field that says which type `attribute` names, if any.
	typeFrom: string | null;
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
				const reference = {
					candidate,
					attribute,
					typeFrom: field.typeFromField,
					required: field.required,
				};
				if (list === undefined) naming.set(named, [reference]);
				else list.push(reference);
			}
		}
	}
	return { candidates, naming };
}

// The rows with those `left` out, as the server holds them without the creates the
// batch does not send.
const without = (rows: Rows, left: ReadonlySet<string>): Rows =>
	left.size === 0
		? rows
		: {
				candidates: rows.candidates.filter((each) => !left.has(id(each.key))),
				naming: new Map(
					[...rows.naming].map(([named, references]) => [
						named,
						references.filter((each) => !left.has(id(each.candidate.key))),
					]),
				),
			};

const referencesTo = (rows: Rows, { key, names }: Node): Reference[] =>
	names.flatMap((name) => rows.naming.get(id({ type: key.type, name })) ?? []);

interface Node {
	key: EntryKey;
	names: string[];
}

// Every candidate a required reference ties to `root`, directly or through another, as
// the server's cascade finds them. A row `gone` is no longer there to follow.
function cascadeOf(
	root: Node,
	rows: Rows,
	gone?: { has: (at: string) => boolean },
): Candidate[] {
	const taken = new Set([id(root.key)]);
	const found: Candidate[] = [];
	let frontier = [root];
	while (frontier.length > 0) {
		const next: Node[] = [];
		for (const node of frontier) {
			for (const { candidate, required } of referencesTo(rows, node)) {
				const at = id(candidate.key);
				if (!required || taken.has(at) || gone?.has(at)) continue;
				taken.add(at);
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
		if (entry === undefined) return undefined;
		const key = { type: entry.type, name: entry.name };
		return deletedBy(draft, key) === undefined
			? { key, names: [entry.name] }
			: undefined;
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

/**
 * The types whose rows a plan of `roots` needs to know what refers to each component it
 * takes.
 */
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

/**
 * A chosen root a draft change has since taken away is left out. A create leaves the
 * draft with every create that requires it; a saved row that requires it becomes a
 * root of its own, unless another delete already takes it, when only its end naming the
 * create goes back. A saved root a held delete's cascade takes once the root's own
 * edits go joins that delete, as the server's cascade would take it first. A saved root
 * inside another's cascade joins only through it. A component already deleted stays
 * among a new cascade's referrers, so a Restore of the other delete leaves it deleted,
 * but is not listed again.
 */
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
	// A closure absorbs any root its cascade takes, other than one in `own`, with that
	// root's cascade: a root's draft name can reach rows that its saved name, which the
	// absorbing cascade follows, does not.
	const keep = (closures: Closure[], own?: ReadonlySet<string>) => {
		const kept = new Map<string, Closure & { ids: Set<string> }>();
		const takenBy = new Map<string, string>();
		const absorbedInto = new Map<string, string>();
		const holder = (root: string) => {
			let at = root;
			for (let next = absorbedInto.get(at); next !== undefined; ) {
				at = next;
				next = absorbedInto.get(at);
			}
			return at;
		};
		for (const closure of closures) {
			const root = id(closure.node.key);
			const by = own?.has(root) ? undefined : takenBy.get(root);
			const into = (by === undefined ? undefined : kept.get(holder(by))) ?? {
				node: closure.node,
				cascade: [],
				ids: new Set<string>(),
			};
			const intoRoot = id(into.node.key);
			const queue = [...closure.cascade];
			for (let at = 0; at < queue.length; at += 1) {
				const each = queue[at];
				if (each === undefined) continue;
				const row = id(each.key);
				if (row === intoRoot || into.ids.has(row)) continue;
				into.ids.add(row);
				into.cascade.push(each);
				takenBy.set(row, intoRoot);
				const absorbed = own?.has(row) ? undefined : kept.get(row);
				if (absorbed === undefined) continue;
				kept.delete(row);
				absorbedInto.set(row, intoRoot);
				queue.push(...absorbed.cascade);
			}
			kept.set(intoRoot, into);
		}
		return [...kept.values()].map(({ node, cascade }) => ({ node, cascade }));
	};
	const chosenSaved = chosen
		.filter((each) => !each.created)
		.map((each) => each.node);
	const first = keep(
		chosenSaved.map(closureIn(without(rows, new Set(removed.keys())))),
	);
	const firstTaken = new Set(
		first.flatMap((closure) => closure.cascade.map((each) => id(each.key))),
	);
	const covered = (key: EntryKey) =>
		deletedBy(draft, key) !== undefined || firstTaken.has(id(key));
	// By `id` of each row, its required fields naming a removed create, each with the
	// field that types it, so the pair goes back together; gathered in one pass over
	// those creates' references.
	const requiring = new Map<string, string[]>();
	for (const create of removed.values()) {
		for (const { candidate, attribute, typeFrom, required } of referencesTo(
			rows,
			{ key: create, names: [create.name] },
		)) {
			if (!required) continue;
			const at = id(candidate.key);
			const list = requiring.get(at) ?? [];
			requiring.set(at, list);
			for (const each of typeFrom === null
				? [attribute]
				: [attribute, typeFrom])
				if (!list.includes(each)) list.push(each);
		}
	}
	const reverts = promoted.flatMap((candidate) =>
		covered(candidate.key)
			? [
					{
						key: candidate.key,
						attributes: requiring.get(id(candidate.key)) ?? [],
					},
				]
			: [],
	);
	const uncovered = promoted.filter((candidate) => !covered(candidate.key));
	const changed = applyChanges(draft, reverts, [...removed.values()]);
	const rootIds = (savedRoots: readonly Node[]) =>
		new Map(savedRoots.map((node, at) => [id(node.key), at]));

	// A held delete takes only what this plan newly ties to it.
	// A saved root it takes joins it with the root's own cascade, found under both the
	// root's names, so the batch never deletes a row the server's cascade removed
	// earlier in it.
	const widen = (savedRoots: readonly Node[], final: Rows) => {
		const roots = rootIds(savedRoots);
		return existingDeletes(draft).flatMap((node) => {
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
				(each) => !before.has(id(each.key)) || roots.has(id(each.key)),
			);
			const fromRoots = reached
				.flatMap((each) => roots.get(id(each.key)) ?? [])
				.sort((a, b) => a - b)
				.flatMap((at) => {
					const root = savedRoots[at];
					return root === undefined ? [] : closureIn(final)(root).cascade;
				});
			const added: Candidate[] = [];
			const addedIds = new Set<string>();
			for (const each of [
				...reached.filter(
					(candidate) =>
						!before.has(id(candidate.key)) ||
						roots.has(id(candidate.key)) ||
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
	};

	// `extra` are saved rows that become roots of their own; one in `ahead` keeps its own
	// delete, which goes first, though another cascade takes it. One in `own` was reached
	// only through a struck create and is never folded: a held delete that takes it sends
	// it first instead, so a Restore of that delete leaves it deleted.
	const settle = (
		extra: readonly Candidate[],
		ahead: ReadonlySet<string> = new Set(),
		own: ReadonlySet<string> = new Set(),
	) => {
		const savedRoots: Node[] = [
			...chosenSaved,
			...[...uncovered, ...extra].map((each) => ({
				key: each.key,
				names: each.names,
			})),
		];
		// The rows as Save leaves them: the reverts made, the removed creates gone, and
		// each saved root's own edits gone, as its delete drops them.
		const roots = rootIds(savedRoots);
		const final = rowsOf(
			{
				...changed,
				entries: changed.entries.filter(
					(entry) => entry.op === "delete" || !roots.has(id(entry)),
				),
			},
			graph,
		);
		const widened = widen(savedRoots, final);
		const taken = new Set(
			widened.flatMap((each) => each.added.map((added) => id(added.key))),
		);
		const folded = new Set([...taken].filter((at) => !own.has(at)));
		const first = new Set([
			...ahead,
			...[...taken].filter((at) => own.has(at)),
		]);
		const kept = keep(
			savedRoots
				.filter((node) => !folded.has(id(node.key)))
				.map(closureIn(final)),
			first,
		);
		return { savedRoots, final, widened, folded, kept, ahead: first };
	};

	// The batch as the server runs it: the struck creates left out, then each delete in
	// turn, its cascade over the rows still there. A delete whose root an earlier one
	// removed joins that one. A row the plan lists is recorded under every delete whose
	// cascade could take it once the others are restored, not only the one that removes
	// it first, so a Restore of the row takes each back. A saved row the plan lists that
	// a delete's cascade reaches only through a struck create is stranded, with the roots
	// of the deletes that listed it: a Restore of another delete that removes it would
	// leave it struck where no cascade takes it. One another delete removes is `ahead`.
	const simulate = ({
		savedRoots,
		final,
		widened,
		kept,
		ahead,
	}: ReturnType<typeof settle>) => {
		const widenedBy = new Map(
			widened.map((each) => [id(each.key), each.referrers]),
		);
		const newOp = ({ node, cascade }: Closure) => ({
			node,
			cascade: cascade.length > 0,
			referrers: cascade.map((each) => each.key),
			stored: undefined,
		});
		const ops = [
			...kept.filter(({ node }) => ahead.has(id(node.key))).map(newOp),
			...draft.entries.flatMap((entry) => {
				if (entry.op !== "delete") return [];
				const referrers = widenedBy.get(id(entry));
				return [
					{
						node: {
							key: { type: entry.type, name: entry.name },
							names: [entry.name],
						},
						cascade: referrers !== undefined || entry.cascade,
						referrers: [...(referrers ?? entry.referrers)],
						stored: entry.referrers.length,
					},
				];
			}),
			...kept.filter(({ node }) => !ahead.has(id(node.key))).map(newOp),
		];
		const struck = new Set(
			ops.flatMap((op) => (op.cascade ? op.referrers.map(id) : [])),
		);
		const server = without(
			final,
			new Set(
				final.candidates
					.filter((each) => each.created && struck.has(id(each.key)))
					.map((each) => id(each.key)),
			),
		);
		const listed = new Map<string, Candidate>();
		const listedBy = new Map<string, EntryKey[]>();
		const list = (each: Candidate, by: EntryKey) => {
			const at = id(each.key);
			listed.set(at, each);
			const roots = listedBy.get(at);
			if (roots === undefined) listedBy.set(at, [by]);
			else roots.push(by);
		};
		for (const { node, cascade } of kept)
			for (const each of cascade) list(each, node.key);
		for (const { key, added } of widened)
			for (const each of added) list(each, key);
		const removedBy = new Map<string, number>();
		const mergedInto = new Map<number, number>();
		ops.forEach((op, at) => {
			const by = removedBy.get(id(op.node.key));
			if (by !== undefined) {
				mergedInto.set(at, by);
				return;
			}
			removedBy.set(id(op.node.key), at);
			if (!op.cascade) return;
			// A held delete runs only through rows it holds or the plan lists: one an
			// earlier edit pointed back at it can move off again, and must not merge
			// another delete into it.
			const holds =
				op.stored === undefined ? undefined : new Set(op.referrers.map(id));
			const passed = {
				has: (row: string) =>
					removedBy.has(row) ||
					(holds !== undefined && !holds.has(row) && !listed.has(row)),
			};
			for (const each of cascadeOf(op.node, server, passed)) {
				removedBy.set(id(each.key), at);
			}
		});
		// Beside each list, its ids: a cascade of thousands checks each row once.
		const recorded = ops.map((op) => ({
			keys: [...op.referrers],
			ids: new Set(op.referrers.map(id)),
		}));
		const record = (at: number, key: EntryKey) => {
			const into = recorded[at];
			const op = ops[at];
			const each = id(key);
			if (
				into === undefined ||
				op === undefined ||
				each === id(op.node.key) ||
				into.ids.has(each)
			)
				return;
			into.ids.add(each);
			into.keys.push(key);
		};
		for (const [at, each] of listed) {
			const by = removedBy.get(at);
			if (by !== undefined) record(by, each.key);
		}
		const through = new Set<string>();
		ops.forEach((op, at) => {
			if (!op.cascade) return;
			const sent = new Set(
				cascadeOf(op.node, server).map((each) => id(each.key)),
			);
			for (const each of cascadeOf(op.node, final)) {
				const row = id(each.key);
				if (!listed.has(row)) continue;
				record(at, each.key);
				if (!each.created && !sent.has(row)) through.add(row);
			}
		});
		const roots = rootIds(savedRoots);
		for (const [at, by] of mergedInto) {
			const op = ops[at];
			if (op === undefined) continue;
			record(by, op.node.key);
			if (op.cascade)
				for (const key of recorded[at]?.keys ?? []) record(by, key);
		}
		return {
			ops: ops.map((op, at) => ({
				...op,
				referrers: recorded[at]?.keys ?? [],
				grew: (recorded[at]?.keys.length ?? 0) > (op.stored ?? 0),
				merged: mergedInto.has(at),
			})),
			stranded: [...listed.values()].flatMap((each) => {
				const at = id(each.key);
				return each.created ||
					roots.has(at) ||
					(removedBy.has(at) && !through.has(at))
					? []
					: [
							{
								candidate: each,
								by: listedBy.get(at) ?? [],
								ahead: removedBy.has(at),
								struck: through.has(at),
							},
						];
			}),
		};
	};

	let stranded: {
		candidate: Candidate;
		by: EntryKey[];
		ahead: boolean;
		struck: boolean;
	}[] = [];
	const strandedRoots = () => stranded.map((each) => each.candidate);
	const strandedIds = (which: "ahead" | "struck") =>
		new Set(
			stranded.flatMap((each) => (each[which] ? [id(each.candidate.key)] : [])),
		);
	const resettle = () =>
		settle(strandedRoots(), strandedIds("ahead"), strandedIds("struck"));
	let settled = resettle();
	let batch = simulate(settled);
	for (;;) {
		const known = new Set(stranded.map((each) => id(each.candidate.key)));
		const fresh = batch.stranded.filter(
			(each) => !known.has(id(each.candidate.key)),
		);
		if (fresh.length === 0) break;
		stranded = [...stranded, ...fresh];
		settled = resettle();
		batch = simulate(settled);
	}
	const { savedRoots, final, widened, folded, kept, ahead } = settled;
	const strandedBy = new Map(
		stranded.map((each) => [id(each.candidate.key), each.by]),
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
	// A row a held delete takes refers to that delete's component through the fields
	// Save leaves naming it; a field a revert moves there no longer names a target.
	const held = new Map<string, Map<string, string[]>>();
	for (const { node, added } of widened) {
		const addedIds = new Set(added.map((each) => id(each.key)));
		for (const { candidate, attribute, required } of referencesTo(
			final,
			node,
		)) {
			const at = id(candidate.key);
			if (!required || !addedIds.has(at)) continue;
			const targets = held.get(at) ?? new Map<string, string[]>();
			held.set(at, targets);
			const attributes = targets.get(node.key.name) ?? [];
			targets.set(node.key.name, attributes);
			if (!attributes.includes(attribute)) attributes.push(attribute);
		}
	}
	const taken = [
		...rows.candidates.filter((each) => removed.has(id(each.key))),
		...uncovered,
		...kept.flatMap((closure) => closure.cascade),
		...widened.flatMap((each) => each.added),
		...strandedRoots(),
	];
	for (const candidate of taken) {
		const at = id(candidate.key);
		if (
			listed.has(at) ||
			(deletedBy(draft, candidate.key) !== undefined && !removed.has(at))
		) {
			continue;
		}
		listed.add(at);
		const refersTo = [...(held.get(at) ?? [])].map(([name, attributes]) => ({
			name,
			attributes,
		}));
		const heldFields = new Set(refersTo.flatMap((each) => each.attributes));
		planned.push({
			...candidate.key,
			shown: shown(candidate.key),
			target: false,
			attributes: (binding.get(at) ?? []).filter(
				(attribute) => !heldFields.has(attribute),
			),
			...(refersTo.length > 0 && { refersTo }),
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

	const heldOps = batch.ops.filter((op) => op.stored !== undefined);
	const newOps = batch.ops.filter((op) => op.stored === undefined);
	return {
		deletes: newOps
			.filter((op) => !op.merged)
			.map(({ node, cascade, referrers }) => {
				const by = strandedBy.get(id(node.key));
				return {
					key: node.key,
					cascade,
					referrers,
					...(by !== undefined && by.length > 0 && { restoredWith: by }),
					...(ahead.has(id(node.key)) && { ahead: true }),
				};
			}),
		created: [...removed.values()],
		reverts,
		widened: heldOps
			.filter((op) => !op.merged && op.grew)
			.map(({ node, referrers }) => ({ key: node.key, referrers })),
		merged: heldOps.filter((op) => op.merged).map(({ node }) => node.key),
		folded: [
			...savedRoots
				.filter((node) => folded.has(id(node.key)))
				.map(({ key }) => key),
			...newOps.filter((op) => op.merged).map(({ node }) => node.key),
		],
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
	// One pass over the entries for each type, however many rows it reverts.
	const byType = new Map<string, { name: string; field: string }[]>();
	for (const { key, attributes } of reverts) {
		const list = byType.get(key.type) ?? [];
		byType.set(key.type, list);
		for (const field of attributes) list.push({ name: key.name, field });
	}
	let next = draft;
	for (const [type, fields] of byType) {
		if (fields.length > 0) next = revertFields(next, type, fields);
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

/**
 * Asks nothing: it removes only the creates it was given, and leaves nothing naming
 * nothing.
 */
export const isQuiet = (plan: DeletePlan) =>
	plan.deletes.length === 0 &&
	plan.widened.length === 0 &&
	plan.rows.every((row) => row.target || row.unsaved) &&
	plan.advisory.length === 0;

/**
 * `revertName` takes back a rename of a saved root, with its references, before the
 * delete replaces its entry; the delete is sent under the saved name. A plan that
 * changes no entry answers `draft` itself, so writing it records no Undo step.
 */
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
	const merged = new Set(plan.merged.map(id));
	// A create the plan removes leaves every delete that struck it, so a later row of its
	// name is not born struck.
	const created = new Set(plan.created.map(id));
	const kept = next.entries.flatMap((entry): DraftEntry[] => {
		if (entry.op !== "delete") return gone.has(id(entry)) ? [] : [entry];
		if (merged.has(id(entry))) return [];
		const referrers = widened.get(id(entry)) ?? entry.referrers;
		const left = referrers.filter((each) => !created.has(id(each)));
		if (left.length === entry.referrers.length && !widened.has(id(entry)))
			return [entry];
		return [
			{
				...entry,
				cascade: entry.cascade || widened.has(id(entry)),
				referrers: left,
			},
		];
	});
	const made = (ahead: boolean) =>
		plan.deletes
			.filter((each) => (each.ahead ?? false) === ahead)
			.map(
				({ key, cascade, referrers, restoredWith }): DraftEntry => ({
					op: "delete",
					...key,
					cascade,
					referrers: referrers.map(({ type, name }) => ({ type, name })),
					...(restoredWith !== undefined && {
						restoredWith: restoredWith.map(({ type, name }) => ({
							type,
							name,
						})),
					}),
				}),
			);
	// The batch sends the deletes in the draft's order.
	const first = kept.findIndex((entry) => entry.op === "delete");
	const at = first === -1 ? kept.length : first;
	const entries = [
		...kept.slice(0, at),
		...made(true),
		...kept.slice(at),
		...made(false),
	];
	return entries.length === draft.entries.length &&
		entries.every((entry, index) => entry === draft.entries[index])
		? draft
		: { ...next, entries };
}
