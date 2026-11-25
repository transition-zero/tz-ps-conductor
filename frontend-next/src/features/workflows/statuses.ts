import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";

/** The shown pass of each loop around a node, the outer first, and the key prefix they make. */
export interface PassPlace {
	passes: number[];
	prefix: string;
}

export const TOP: PassPlace = { passes: [], prefix: "" };

export function isRunLive(
	run: Pick<WorkflowRun, "status"> | undefined,
): boolean {
	return run?.status === "queued" || run?.status === "running";
}

/**
 * Whether a selection's key is this node's use: the same calls around it, whichever
 * pass each loop shows. A key of none is any use.
 */
export function isSameUse(selected: string | undefined, key: string): boolean {
	if (selected === undefined) return true;
	const named = (held: string) =>
		held
			.split("/")
			.filter((part) => !/^\d+$/.test(part))
			.join("/");
	return named(selected) === named(key);
}

export function buildStepKey(place: PassPlace, id: string): string {
	return `${place.prefix}${id}`;
}

/** Where a call's steps sit: under the call's own key, with no pass of their own. */
export function enterCall(place: PassPlace, callId: string): PassPlace {
	return { passes: place.passes, prefix: `${place.prefix}${callId}/` };
}

export function enterPass(
	place: PassPlace,
	loopId: string,
	pass: number,
): PassPlace {
	return {
		passes: [...place.passes, pass],
		prefix: `${place.prefix}${loopId}/${pass}/`,
	};
}

export function findRunNode(
	nodes: WorkflowRunNodes | undefined,
	stepId: string,
	place: PassPlace,
): WorkflowRunNode | undefined {
	return nodes?.nodes.find(
		(node) =>
			node.step_id === stepId &&
			node.passes.length === place.passes.length &&
			node.passes.every((pass, index) => pass === place.passes[index]),
	);
}

export function listLoopPasses(
	nodes: WorkflowRunNodes | undefined,
	loopKey: string,
): WorkflowRunPass[] {
	return nodes?.passes.filter((pass) => pass.loop_key === loopKey) ?? [];
}

export function readPassNumber(pass: WorkflowRunPass): number {
	return pass.passes.at(-1) ?? 1;
}

/** The pass a loop shows: the one picked, while the run has it, else the newest. */
export function choosePass(
	passes: readonly WorkflowRunPass[],
	picked: number | undefined,
): number {
	const numbers = passes.map(readPassNumber);
	if (picked !== undefined && numbers.includes(picked)) return picked;
	return numbers.at(-1) ?? 1;
}

/** Whether a step in this status kept an output a preview can read. */
export function hasOutput(status: NodeStatus | undefined): boolean {
	return (
		status === "succeeded" ||
		status === "infeasible" ||
		status === "reused" ||
		status === "not_converged"
	);
}
