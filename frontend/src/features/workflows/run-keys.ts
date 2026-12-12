import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import { findNode, listOwners } from "@/features/workflows/form";

export function isRunLive(
	run: { status: WorkflowRunStatus } | undefined,
): boolean {
	return run?.status === "queued" || run?.status === "running";
}

/** The pass a loop shows in a run, keyed by the loop's key. */
export type PickedPasses = Readonly<Record<string, number>>;

export const passNumber = (pass: WorkflowRunPass) => pass.passes.at(-1) ?? 0;

export const listLoopPasses = (
	nodes: WorkflowRunNodes | undefined,
	loopKey: string,
): WorkflowRunPass[] =>
	(nodes?.passes ?? [])
		.filter((pass) => pass.loop_key === loopKey)
		.sort((a, b) => passNumber(a) - passNumber(b));

/**
 * Whether a loop has started a pass. The run lists pass 1 of a loop it has not reached
 * as not started, and of a loop in a branch it did not take as skipped.
 */
export const hasStartedPass = (
	nodes: WorkflowRunNodes | undefined,
	loopKey: string,
) =>
	listLoopPasses(nodes, loopKey).some(
		(pass) => pass.status !== "not_started" && pass.status !== "skipped",
	);

/** The pass a loop shows: the picked one when the run has it, else the newest, else 1. */
export function shownPass(
	nodes: WorkflowRunNodes | undefined,
	loopKey: string,
	picked: PickedPasses,
) {
	const passes = listLoopPasses(nodes, loopKey);
	const pick = picked[loopKey];
	if (pick !== undefined && passes.some((pass) => passNumber(pass) === pick))
		return pick;
	const newest = passes.at(-1);
	return newest === undefined ? 1 : passNumber(newest);
}

/**
 * Where the node `id` sits in a run: each loop or for-each around it adds its id and
 * shown pass to its key, a condition nothing.
 */
export function nodePlaceOf(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	id: string,
	picked: PickedPasses = {},
): { key: string; passes: number[] } | undefined {
	if (findNode(form, id) === undefined) return undefined;
	let prefix = "";
	const passes: number[] = [];
	for (const owner of listOwners(form, id).reverse()) {
		const kind = findNode(form, owner)?.kind;
		if (kind !== "loop_until" && kind !== "for_each") continue;
		const pass = shownPass(nodes, `${prefix}${owner}`, picked);
		prefix = `${prefix}${owner}/${pass}/`;
		passes.push(pass);
	}
	return { key: `${prefix}${id}`, passes };
}

/**
 * The key a run gives the node `id`, and the pass of each loop around it. A condition
 * has none, since the server keeps no record of it.
 * @example stepKeyOf(RAISE_GAS, nodes, "solve") // { key: "raise-loop/3/solve", passes: [3] }
 */
export function stepKeyOf(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	id: string,
	picked: PickedPasses = {},
): { key: string; passes: number[] } | undefined {
	return findNode(form, id)?.kind === "condition"
		? undefined
		: nodePlaceOf(form, nodes, id, picked);
}

/** The form whose loops place the node `id` in the run: the run's version when it holds the node. */
export const placingForm = (
	form: WorkflowForm,
	ran: WorkflowForm | null,
	id: string,
) => (ran !== null && findNode(ran, id) !== undefined ? ran : form);

export interface TargetLoop {
	id: string;
	pass: number;
}

/**
 * Where a run to or from the node `id` of the draft goes, with each loop around it in
 * the draft. A pick names a pass where the run's version held the loop, so a loop the
 * draft holds elsewhere takes its newest pass there, or 1 where the run has none.
 * @example findRunTarget(RAISE_GAS, nodes, "solve", { "raise-loop": 2 })?.key // "raise-loop/2/solve"
 */
export function findRunTarget(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	id: string,
	picked: PickedPasses = {},
): { key: string; loops: TargetLoop[] } | undefined {
	const place = stepKeyOf(form, nodes, id, picked);
	if (place === undefined) return undefined;
	const loops = listOwners(form, id)
		.reverse()
		.filter((owner) => {
			const kind = findNode(form, owner)?.kind;
			return kind === "loop_until" || kind === "for_each";
		})
		.map((owner, at) => ({ id: owner, pass: place.passes[at] ?? 1 }));
	return { key: place.key, loops };
}

export const findRunNode = (
	nodes: WorkflowRunNodes | undefined,
	key: string,
): WorkflowRunNode | undefined =>
	nodes?.nodes.find((node) => node.step_key === key);

/** Whether a run can stop after or start from `id`: a step, a loop or a for-each. */
export const isRunTarget = (form: WorkflowForm, id: string) =>
	stepKeyOf(form, undefined, id) !== undefined;

/** Whether a step ended with an output: it succeeded, was reused, or ended infeasible. */
export const hasOutput = (status: NodeStatus | undefined) =>
	status === "succeeded" || status === "reused" || status === "infeasible";

/**
 * A step key's last id and the pass of each loop around it. A key ending in a pass
 * number is that pass's own entry.
 * @example splitStepKey("years/3/inner/2/solve") // { id: "solve", passes: [3, 2], isPass: false }
 */
export function splitStepKey(key: string): {
	id: string;
	passes: number[];
	isPass: boolean;
} {
	const parts = key.split("/");
	const isPass = /^\d+$/.test(parts.at(-1) ?? "");
	const ids = parts.filter((part) => !/^\d+$/.test(part));
	return {
		id: ids.at(-1) ?? key,
		passes: parts.filter((part) => /^\d+$/.test(part)).map(Number),
		isPass,
	};
}
