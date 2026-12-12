import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";

export type Branch = "steps" | "body" | "then" | "otherwise";

/** A list of nodes: the workflow's own, or one of a frame's. */
export interface BlockRef {
	owner: string | null;
	branch: Branch;
}

export type IdNode = Exclude<WorkflowNode, WorkflowFinishedWhenNode>;

export type FrameKind = "loop_until" | "for_each" | "condition";

// The form names a condition's first branch `then`, which a lint reads as a thenable.
export const THEN = "then";

export const ROOT: BlockRef = { owner: null, branch: "steps" };

export function hasId(node: WorkflowNode): node is IdNode {
	return node.kind !== "finished_when";
}

/** The nodes the canvas draws in a block: all but a loop's finished-when test. */
export function listShown(nodes: readonly WorkflowNode[]): IdNode[] {
	return nodes.filter(hasId);
}

export function listBlocks(node: WorkflowNode): [Branch, WorkflowNode[]][] {
	switch (node.kind) {
		case "loop_until":
		case "for_each":
			return [["body", node.body]];
		case "condition":
			return [
				["then", node.then],
				["otherwise", node.otherwise],
			];
		default:
			return [];
	}
}

function walk(nodes: readonly WorkflowNode[], visit: (node: IdNode) => void) {
	for (const node of listShown(nodes)) {
		visit(node);
		for (const [, inner] of listBlocks(node)) walk(inner, visit);
	}
}

export function findNode(form: WorkflowForm, id: string): IdNode | undefined {
	let found: IdNode | undefined;
	walk(form.steps, (node) => {
		if (found === undefined && node.id === id) found = node;
	});
	return found;
}

/** A loop's finished-when tests, in the order a pass runs them. */
export function listFinishedWhen(
	node: WorkflowLoopUntilNode,
): WorkflowFinishedWhenNode[] {
	return node.body.filter(
		(held): held is WorkflowFinishedWhenNode => held.kind === "finished_when",
	);
}
