import type { WorkflowCallNode } from "@tz-ps-conductor/sdk/generated/model/workflowCallNode";
import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowForEachNode } from "@tz-ps-conductor/sdk/generated/model/workflowForEachNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import {
	type BlockRef,
	functionBlock,
	listBlocks,
	listShown,
	ROOT,
} from "@/features/workflows/form";
import { findFunction } from "@/features/workflows/functions";
import { joinPath } from "@/features/workflows/run-keys";
import { findStep } from "@/features/workflows/steps";

interface ItemBase {
	id: string;
	/** The use path of this drawing of the node. */
	path: string;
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

/** `body` is undefined for a call of a function the form lacks, or of one already on its path. */
export interface ColumnCall extends ItemBase {
	kind: "call";
	node: WorkflowCallNode;
	fn: WorkflowFunction | undefined;
	body: ColumnBlock | undefined;
}

/** `prefix` is the path of the calls around the block, ending in `/`, or empty. */
export interface ColumnBlock {
	ref: BlockRef;
	prefix: string;
	items: ColumnItem[];
}

export type ColumnItem = ColumnStep | ColumnFrame | ColumnCall;

/**
 * The form as the canvas draws it: one column of steps, frames and calls, each in its
 * block. `calling` names the functions whose calls hold the column.
 */
export function buildColumn(
	form: WorkflowForm,
	steps?: readonly WorkflowStepDescription[],
	prefix = "",
	calling: readonly string[] = [],
): ColumnItem[] {
	return buildBlock(form, form.steps, ROOT, steps, prefix, calling).items;
}

/** A function's body as its own frame draws it, where each step's path is its bare id. */
export function buildFunctionColumn(
	form: WorkflowForm,
	name: string,
	steps?: readonly WorkflowStepDescription[],
): ColumnBlock {
	return buildBlock(
		form,
		findFunction(form, name)?.steps ?? [],
		functionBlock(name),
		steps,
		"",
		[name],
	);
}

function buildBlock(
	form: WorkflowForm,
	nodes: readonly WorkflowNode[],
	ref: BlockRef,
	steps: readonly WorkflowStepDescription[] | undefined,
	prefix: string,
	calling: readonly string[],
): ColumnBlock {
	const items = listShown(nodes).flatMap((node): ColumnItem[] => {
		const base = { id: node.id, path: joinPath(prefix, node.id) };
		if (node.kind === "step")
			return [
				{ ...base, kind: "step", node, step: findStep(steps, node.step) },
			];
		if (node.kind === "call") {
			const fn = findFunction(form, node.function);
			const body =
				fn === undefined || calling.includes(fn.name)
					? undefined
					: buildBlock(
							form,
							fn.steps,
							functionBlock(fn.name),
							steps,
							`${base.path}/`,
							[...calling, fn.name],
						);
			return [{ ...base, kind: "call", node, fn, body }];
		}
		const blocks = listBlocks(node).map(([branch, inside]) =>
			buildBlock(
				form,
				inside,
				{
					owner: node.id,
					branch,
					...(ref.function !== undefined && { function: ref.function }),
				},
				steps,
				prefix,
				calling,
			),
		);
		return [{ ...base, kind: node.kind, node, blocks }];
	});
	return { ref, prefix, items };
}

/** Every frame and call the column draws, with those inside each, by use path. */
export function listFoldable(
	items: readonly ColumnItem[],
): { path: string; isCall: boolean }[] {
	return items.flatMap((item) => {
		if (item.kind === "step") return [];
		if (item.kind === "call")
			return [
				{ path: item.path, isCall: true },
				...listFoldable(item.body?.items ?? []),
			];
		return [
			{ path: item.path, isCall: false },
			...item.blocks.flatMap((block) => listFoldable(block.items)),
		];
	});
}
