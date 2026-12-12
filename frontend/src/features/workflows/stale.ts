import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { hasId, listBlocks } from "@/features/workflows/form";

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

/**
 * The nodes of the draft whose output in a run of `ran` is out of date, each with the
 * first edit at or above it. A node is out of date when it, or a node the run ran
 * before it, differs or moved in the draft, or a node above it was removed.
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
	const stale = new Map<string, string>();
	let firstEdit: string | undefined;
	for (const entry of after) {
		const held = ranById.get(entry.id);
		if (firstEdit === undefined) {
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
		}
		if (firstEdit !== undefined) stale.set(entry.id, firstEdit);
	}
	return stale;
}
