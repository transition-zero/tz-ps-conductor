import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import {
	findNode,
	functionOf,
	type IdNode,
	listNodes,
	listOwners,
} from "@/features/workflows/form";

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
 * A use path: the ids of the calls around a node, then its own id.
 * @example splitPath("top-up/add-gas-change") // { calls: ["top-up"], id: "add-gas-change" }
 */
export function splitPath(path: string): { calls: string[]; id: string } {
	const parts = path.split("/");
	return { calls: parts.slice(0, -1), id: parts.at(-1) ?? path };
}

/** `prefix` is empty or ends in `/`. */
export const joinPath = (prefix: string, id: string) => `${prefix}${id}`;

const isNumber = (part: string) => /^\d+$/.test(part);

/**
 * The use path of a step key: its ids less each loop's, which a pass number follows.
 * @example pathOfKey("top-up-loop/2/top-up/add-gas-change") // "top-up/add-gas-change"
 */
export function pathOfKey(key: string): string {
	const parts = key.split("/");
	if (isNumber(parts.at(-1) ?? ""))
		return pathOfKey(parts.slice(0, -1).join("/"));
	return parts
		.filter((part, at) => !isNumber(part) && !isNumber(parts[at + 1] ?? ""))
		.join("/");
}

/**
 * A step key or use path as the run menus say it: a call's level is a `›`, a loop's pass
 * stays in the key.
 * @example labelOfKey("top-up-loop/2/top-up/add-gas-change") // "top-up-loop/2/top-up › add-gas-change"
 */
export const labelOfKey = (key: string) =>
	key
		.split("/")
		.reduce(
			(label, part, at, parts) =>
				at === 0
					? part
					: `${label}${isNumber(part) || isNumber(parts[at - 1] ?? "") ? "/" : " › "}${part}`,
			"",
		);

/**
 * The node a path names, when each call on it calls a function whose body holds the
 * next part. A bare id names any node, a function's step in its own frame among them.
 */
export function findPathNode(
	form: WorkflowForm,
	path: string,
): IdNode | undefined {
	const parts = path.split("/");
	for (const [at, part] of parts.entries()) {
		if (at === parts.length - 1) return findNode(form, part);
		const call = findNode(form, part);
		const next = parts[at + 1] ?? "";
		if (call?.kind !== "call" || functionOf(form, next) !== call.function)
			return undefined;
	}
	return undefined;
}

/** Whether a path names one drawing of a node in the workflow, not a function's step in its own frame. */
export const isUse = (form: WorkflowForm, path: string) =>
	findPathNode(form, path) !== undefined &&
	functionOf(form, path.split("/")[0] ?? path) === undefined;

/**
 * The frames and calls a use path is drawn inside, outermost first, each by its own path.
 * @example listPathOwners(TOP_UP_GAS, "top-up/add-gas-change") // top-up-loop, then the call top-up
 */
export function listPathOwners(
	form: WorkflowForm,
	path: string,
): { path: string; isCall: boolean }[] {
	const owners: { path: string; isCall: boolean }[] = [];
	let prefix = "";
	const parts = path.split("/");
	for (const [at, part] of parts.entries()) {
		for (const owner of listOwners(form, part).reverse())
			owners.push({ path: joinPath(prefix, owner), isCall: false });
		if (at === parts.length - 1) break;
		owners.push({ path: joinPath(prefix, part), isCall: true });
		prefix = `${prefix}${part}/`;
	}
	return owners;
}

const isLoopKind = (kind: IdNode["kind"] | undefined) =>
	kind === "loop_until" || kind === "for_each";

function placeOf(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	path: string,
	picked: PickedPasses,
): { key: string; loops: TargetLoop[] } | undefined {
	if (!isUse(form, path)) return undefined;
	let prefix = "";
	const loops: TargetLoop[] = [];
	const parts = path.split("/");
	for (const [at, part] of parts.entries()) {
		for (const owner of listOwners(form, part).reverse()) {
			if (!isLoopKind(findNode(form, owner)?.kind)) continue;
			const pass = shownPass(nodes, `${prefix}${owner}`, picked);
			prefix = `${prefix}${owner}/${pass}/`;
			loops.push({ id: owner, pass });
		}
		if (at < parts.length - 1) prefix = `${prefix}${part}/`;
	}
	return { key: `${prefix}${parts.at(-1) ?? path}`, loops };
}

/**
 * Where the use `path` sits in a run: each loop or for-each around it, and around each
 * call on the path, adds its id and shown pass to its key, a call its id, a condition
 * nothing. A function's step in its own frame has no place.
 */
export function nodePlaceOf(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	path: string,
	picked: PickedPasses = {},
): { key: string; passes: number[] } | undefined {
	const place = placeOf(form, nodes, path, picked);
	return place === undefined
		? undefined
		: { key: place.key, passes: place.loops.map((loop) => loop.pass) };
}

/**
 * The key a run gives the use `path`, and the pass of each loop around it. A condition
 * has none, since the server keeps no record of it.
 * @example stepKeyOf(RAISE_GAS, nodes, "solve") // { key: "raise-loop/3/solve", passes: [3] }
 */
export function stepKeyOf(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	path: string,
	picked: PickedPasses = {},
): { key: string; passes: number[] } | undefined {
	return findPathNode(form, path)?.kind === "condition"
		? undefined
		: nodePlaceOf(form, nodes, path, picked);
}

/** The form whose loops place the use `path` in the run: the run's version when it holds it. */
export const placingForm = (
	form: WorkflowForm,
	ran: WorkflowForm | null,
	path: string,
) => (ran !== null && isUse(ran, path) ? ran : form);

export interface TargetLoop {
	id: string;
	pass: number;
}

/**
 * Where a run to or from the use `path` of the draft goes, with each loop around it in
 * the draft. A pick names a pass where the run's version held the loop, so a loop the
 * draft holds elsewhere takes its newest pass there, or 1 where the run has none.
 * @example findRunTarget(RAISE_GAS, nodes, "solve", { "raise-loop": 2 })?.key // "raise-loop/2/solve"
 */
export function findRunTarget(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	path: string,
	picked: PickedPasses = {},
): { key: string; loops: TargetLoop[] } | undefined {
	return findPathNode(form, path)?.kind === "condition"
		? undefined
		: placeOf(form, nodes, path, picked);
}

export const findRunNode = (
	nodes: WorkflowRunNodes | undefined,
	key: string,
): WorkflowRunNode | undefined =>
	nodes?.nodes.find((node) => node.step_key === key);

/** Whether a run can stop after or start from the use `path`: a step, a call, a loop or a for-each. */
export const isRunTarget = (form: WorkflowForm, path: string) =>
	stepKeyOf(form, undefined, path) !== undefined;

/**
 * Whether a node ended with an output: it succeeded, was reused, or ended infeasible,
 * or, for a call, its function's loop ended without converging, unless that loop stops
 * the run at its pass limit (`isStopped`), where the call gives nothing.
 */
export const hasOutput = (
	status: NodeStatus | undefined,
	kind: IdNode["kind"] | undefined,
	isStopped = false,
) =>
	status === "succeeded" ||
	status === "reused" ||
	status === "infeasible" ||
	(kind === "call" && status === "not_converged" && !isStopped);

/**
 * Whether the call at `key`, drawn at the use `path`, holds a loop that ended at its pass
 * limit and stops the run there, in its function or in a function that one calls.
 */
export function holdsStoppedLoop(
	form: WorkflowForm,
	nodes: WorkflowRunNodes | undefined,
	path: string,
	key: string,
): boolean {
	const call = findPathNode(form, path);
	if (call?.kind !== "call") return false;
	const stopping = new Set<string>();
	const seen = new Set<string>();
	const visit = (name: string) => {
		const held = form.functions?.find((each) => each.name === name);
		if (held === undefined || seen.has(name)) return;
		seen.add(name);
		for (const node of listNodes({
			...form,
			steps: held.steps,
			functions: [],
		})) {
			if (node.kind === "loop_until" && node.on_limit === "stop")
				stopping.add(node.id);
			if (node.kind === "call") visit(node.function);
		}
	};
	visit(call.function);
	return (nodes?.nodes ?? []).some((node) => {
		const { id, isPass } = splitStepKey(node.step_key);
		return (
			node.step_key.startsWith(`${key}/`) &&
			node.status === "not_converged" &&
			!isPass &&
			stopping.has(id)
		);
	});
}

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
