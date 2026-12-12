import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	findNode,
	hasId,
	listBlocks,
	listOwners,
} from "@/features/workflows/form";

interface Entry {
	id: string;
	parent: string | null;
	signature: string;
}

// A frame's signature leaves out its nodes, which have entries of their own, but keeps
// a loop's finished-when test, which the canvas draws on the frame.
function flatten(
	nodes: readonly WorkflowNode[],
	parent: string | null = null,
): Entry[] {
	return nodes.flatMap((node) => {
		if (!hasId(node)) return [];
		const own: Record<string, unknown> = { ...node };
		for (const [branch, inside] of listBlocks(node))
			own[branch] = inside.filter((held) => !hasId(held));
		return [
			{ id: node.id, parent, signature: JSON.stringify(own) },
			...listBlocks(node).flatMap(([branch, inside]) =>
				flatten(inside, `${node.id}/${branch}`),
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
 * before it, differs or moved in the draft, or a node above it was removed. An edit
 * inside a loop, where it was or where it is, puts the whole of the outermost loop
 * around it out of date, since each pass runs the body again.
 * @example findStaleSteps(draft, ran).get("save") // "raise"
 */
export function findStaleSteps(
	draft: WorkflowForm,
	ran: WorkflowForm,
): Map<string, string> {
	const before = flatten(ran.steps);
	const after = flatten(draft.steps);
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
	let firstEdit: string | undefined;
	let from = 0;
	for (const [at, entry] of after.entries()) {
		const held = ranById.get(entry.id);
		const removed =
			held === undefined
				? undefined
				: before.slice(0, held.index).find((old) => !kept.has(old.id));
		if (removed !== undefined) firstEdit = removed.id;
		else if (
			held === undefined ||
			held.entry.signature !== entry.signature ||
			held.entry.parent !== entry.parent ||
			previous(ranOrder, entry.id) !== previous(draftOrder, entry.id)
		)
			firstEdit = entry.id;
		if (firstEdit !== undefined) {
			from = at;
			break;
		}
	}
	if (firstEdit === undefined) return new Map();
	for (const loop of [
		outermostLoop(draft, firstEdit),
		outermostLoop(ran, firstEdit),
	]) {
		const at = after.findIndex((entry) => entry.id === loop);
		if (at !== -1 && at < from) from = at;
	}
	const edit = firstEdit;
	return new Map(after.slice(from).map((entry) => [entry.id, edit]));
}
