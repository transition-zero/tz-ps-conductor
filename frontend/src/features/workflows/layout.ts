import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowForEachNode } from "@tz-ps-conductor/sdk/generated/model/workflowForEachNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import {
	type BlockRef,
	listBlocks,
	listShown,
	ROOT,
} from "@/features/workflows/form";
import { findStep } from "@/features/workflows/steps";

interface ItemBase {
	id: string;
}

export interface ColumnStep extends ItemBase {
	kind: "step";
	node: WorkflowStepNode;
	step: WorkflowStepDescription | undefined;
}

export interface ColumnFrame extends ItemBase {
	kind: "loop_until" | "for_each" | "condition";
	node: WorkflowLoopUntilNode | WorkflowForEachNode | WorkflowConditionNode;
	blocks: ColumnBlock[];
}

export interface ColumnBlock {
	ref: BlockRef;
	items: ColumnItem[];
}

export type ColumnItem = ColumnStep | ColumnFrame;

/** The form as the canvas draws it: one column of steps and frames, each in its block. */
export function buildColumn(
	form: WorkflowForm,
	steps?: readonly WorkflowStepDescription[],
): ColumnItem[] {
	return buildBlock(form.steps, ROOT, steps).items;
}

function buildBlock(
	nodes: readonly WorkflowNode[],
	ref: BlockRef,
	steps: readonly WorkflowStepDescription[] | undefined,
): ColumnBlock {
	const items = listShown(nodes).flatMap((node): ColumnItem[] => {
		const base = { id: node.id };
		if (node.kind === "step")
			return [
				{ ...base, kind: "step", node, step: findStep(steps, node.step) },
			];
		if (node.kind === "call") return [];
		const blocks = listBlocks(node).map(([branch, inside]) =>
			buildBlock(inside, { owner: node.id, branch }, steps),
		);
		return [{ ...base, kind: node.kind, node, blocks }];
	});
	return { ref, items };
}
