import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	findNode,
	hasId,
	listBlocks,
	listNodes,
	listOwners,
} from "@/features/workflows/form";
import { findFunction } from "@/features/workflows/functions";

const sortKeys = (_: string, value: unknown): unknown =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? Object.fromEntries(
				Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
			)
		: value;

interface Entry {
	id: string;
	parent: string | null;
	signature: string;
}

// The function a call calls, and every function that one calls, each once.
function listCalled(form: WorkflowForm, name: string): WorkflowFunction[] {
	const found: WorkflowFunction[] = [];
	const visit = (held: string) => {
		const fn = findFunction(form, held);
		if (fn === undefined || found.includes(fn)) return;
		found.push(fn);
		for (const node of listNodes({ ...form, steps: fn.steps, functions: [] }))
			if (node.kind === "call") visit(node.function);
	};
	visit(name);
	return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// A frame's signature leaves out its nodes, which have entries of their own, but keeps
// a loop's finished-when test and the step it follows, which the canvas draws on the frame.
// A call's keeps every function it reaches, whose steps have no entries of their own.
function flatten(
	form: WorkflowForm,
	nodes: readonly WorkflowNode[],
	parent: string | null = null,
): Entry[] {
	return nodes.flatMap((node) => {
		if (!hasId(node)) return [];
		const own: Record<string, unknown> = { ...node };
		if (node.kind === "call") own.$functions = listCalled(form, node.function);
		for (const [branch, inside] of listBlocks(node))
			own[branch] = inside.flatMap((held, at) =>
				hasId(held)
					? []
					: [
							{
								test: held,
								after: inside.slice(0, at).filter(hasId).at(-1)?.id ?? null,
							},
						],
			);
		return [
			{ id: node.id, parent, signature: JSON.stringify(own, sortKeys) },
			...listBlocks(node).flatMap(([branch, inside]) =>
				flatten(form, inside, `${node.id}/${branch}`),
			),
		];
	});
}

const outermostLoop = (form: WorkflowForm, id: string) =>
	listOwners(form, id)
		.filter((owner) => {
			const kind = findNode(form, owner)?.kind;
			return kind === "loop_until" || kind === "for_each";
		})
		.at(-1);

/**
 * The nodes of the draft whose output in a run of `ran` is out of date, each with the
 * first edit at or above it. A node is out of date when it, or a node the run ran
 * before it, differs, moved or was removed in the draft. An edit inside a loop, where
 * it was or where it is, puts the whole of the outermost loop around it out of date,
 * since each pass runs the body again.
 * @example findStaleSteps(draft, ran).get("save") // "raise"
 */
export function findStaleSteps(
	draft: WorkflowForm,
	ran: WorkflowForm,
): Map<string, string> {
	const before = flatten(ran, ran.steps);
	const after = flatten(draft, draft.steps);
	const ranById = new Map(
		before.map((entry, index) => [entry.id, { entry, index }]),
	);
	const kept = new Set(after.map((entry) => entry.id));
	// A node moved when the node before it, among those both forms hold, is another.
	const shared = (entries: Entry[], held: ReadonlySet<string>) =>
		entries.filter((entry) => held.has(entry.id)).map((entry) => entry.id);
	const ranOrder = shared(before, kept);
	const draftOrder = shared(after, new Set(ranById.keys()));
	const previous = (order: string[], id: string) =>
		order[order.indexOf(id) - 1];
	let first: { from: number; edit: string } | undefined;
	const mark = (from: number, edit: string) => {
		for (const loop of [outermostLoop(draft, edit), outermostLoop(ran, edit)]) {
			const at = after.findIndex((entry) => entry.id === loop);
			if (at !== -1 && at < from) from = at;
		}
		if (from < (first?.from ?? Number.POSITIVE_INFINITY))
			first = { from, edit };
	};
	for (const [at, entry] of after.entries()) {
		const held = ranById.get(entry.id);
		const removed =
			held === undefined
				? undefined
				: before.slice(0, held.index).find((old) => !kept.has(old.id));
		if (removed !== undefined) mark(at, removed.id);
		if (
			held === undefined ||
			held.entry.signature !== entry.signature ||
			held.entry.parent !== entry.parent ||
			previous(ranOrder, entry.id) !== previous(draftOrder, entry.id)
		)
			mark(at, entry.id);
	}
	for (const entry of before)
		if (!kept.has(entry.id)) mark(Number.POSITIVE_INFINITY, entry.id);
	if (first === undefined) return new Map();
	const { from, edit } = first;
	return new Map(after.slice(from).map((entry) => [entry.id, edit]));
}

/** Out of date as `findStaleSteps` gives it, for the use `path`: a node inside a call is as its outermost call is. */
export const staleOf = (
	stale: ReadonlyMap<string, string>,
	path: string,
): string | undefined => stale.get(path.split("/")[0] ?? path);
