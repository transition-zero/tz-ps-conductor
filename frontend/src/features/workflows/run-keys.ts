import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import { findNode, listOwners } from "@/features/workflows/form";

export function isRunLive(
	run: { status: WorkflowRunStatus } | undefined,
): boolean {
	return run?.status === "queued" || run?.status === "running";
}

/** The pass a loop shows: the newest the run has for it, else pass 1. */
function shownPass(nodes: WorkflowRunNodes | undefined, loopKey: string) {
	return (
		nodes?.passes
			.filter((pass) => pass.loop_key === loopKey)
			.at(-1)
			?.passes.at(-1) ?? 1
	);
}

/**
 * The key of the node `id` in a run, and the pass of each loop around it: each loop or
 * for-each around it adds its id and shown pass, a condition nothing. A condition has
 * no key of its own.
 * @example stepKeyOf(RAISE_GAS, nodes, "solve") // { key: "raise-loop/3/solve", passes: [3] }
 */
export function stepKeyOf(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	id: string,
): { key: string; passes: number[] } | undefined {
	const node = findNode(form, id);
	if (node === undefined || node.kind === "condition") return undefined;
	let prefix = "";
	const passes: number[] = [];
	for (const owner of listOwners(form, id).reverse()) {
		const kind = findNode(form, owner)?.kind;
		if (kind !== "loop_until" && kind !== "for_each") continue;
		const pass = shownPass(nodes, `${prefix}${owner}`);
		prefix = `${prefix}${owner}/${pass}/`;
		passes.push(pass);
	}
	return { key: `${prefix}${id}`, passes };
}

export function findRunNode(
	nodes: WorkflowRunNodes | undefined,
	id: string,
	passes: readonly number[],
): WorkflowRunNode | undefined {
	return nodes?.nodes.find(
		(node) =>
			node.step_id === id &&
			node.passes.length === passes.length &&
			node.passes.every((pass, index) => pass === passes[index]),
	);
}

/** Whether a run can stop after or start from `id`: a step, loop or for-each, since the server keeps no record of a condition. */
export const isRunTarget = (form: WorkflowForm, id: string) =>
	stepKeyOf(form, undefined, id) !== undefined;
