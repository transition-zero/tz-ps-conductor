import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { hasId, listBlocks, readFunctions } from "@/features/workflows/form";

interface Entry {
	id: string;
	signature: string;
}

// A frame's own signature leaves out its insides, which have entries of their own,
// but keeps a loop's finished-when test, which the canvas draws on the frame.
// A call's signature holds its function, so an edit inside the function dates it.
function flatten(nodes: readonly WorkflowNode[], form: WorkflowForm): Entry[] {
	return nodes.flatMap((node) => {
		if (!hasId(node)) return [];
		const own: Record<string, unknown> = { ...node };
		if (node.kind === "step" && node.step.startsWith("function:"))
			own.function = readFunctions(form).find(
				(held) => `function:${held.id}` === node.step,
			);
		for (const [branch, inside] of listBlocks(node)) {
			own[branch] = inside.filter((held) => !hasId(held));
		}
		return [
			{ id: node.id, signature: JSON.stringify(own) },
			...listBlocks(node).flatMap(([, inside]) => flatten(inside, form)),
		];
	});
}

/**
 * The steps of the draft whose output in a run of `ran` is out of date, each with the
 * first edit at or above it that made it so. A step is out of date when it, or a node
 * the run ran before it, differs in the draft, or a node above it was removed.
 * @example findStaleSteps(draft, run.workflow).get("solve") // "raise"
 */
export function findStaleSteps(
	draft: WorkflowForm,
	ran: WorkflowForm,
): Map<string, string> {
	const before = flatten(ran.steps, ran);
	const after = flatten(draft.steps, draft);
	const ranById = new Map(
		before.map((entry, index) => [entry.id, { entry, index }]),
	);
	const kept = new Set(after.map((entry) => entry.id));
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
			else if (held === undefined || held.entry.signature !== entry.signature)
				firstEdit = entry.id;
		}
		if (firstEdit !== undefined) stale.set(entry.id, firstEdit);
	}
	return stale;
}
