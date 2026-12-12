import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowForEachNode } from "@tz-ps-conductor/sdk/generated/model/workflowForEachNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import {
	type BlockRef,
	listBlocks,
	listShown,
	ROOT,
} from "@/features/workflows/form";
import {
	findField,
	findInputParameter,
	findStep,
} from "@/features/workflows/steps";
import { readReference } from "@/features/workflows/values";

/**
 * What a value may read where a node sits. The outputs are a chain, latest first, that
 * every later node's scope extends rather than copies.
 */
export interface Scope {
	outputs: ScopeOutputs | undefined;
	loops: readonly ScopeLoop[];
}

export interface ScopeOutputs {
	output: ScopeOutput;
	earlier: ScopeOutputs | undefined;
}

export interface ScopeOutput {
	id: string;
	type: WorkflowStepValueType;
}

export interface ScopeLoop {
	id: string;
	kind: "loop_until" | "for_each";
}

interface ItemBase {
	id: string;
	block: BlockRef;
	index: number;
	// What flows into the node from the one above it.
	takes: WorkflowStepValueType | undefined;
	gives: WorkflowStepValueType;
	scope: Scope;
	// The loops around the node, the outer first.
	loops: readonly string[];
}

export interface ColumnStep extends ItemBase {
	kind: "step";
	node: WorkflowStepNode;
	step: WorkflowStepDescription | undefined;
	// What the step reads is not what its first parameter takes, as a number into Save.
	isMismatched: boolean;
}

export interface ColumnFrame extends ItemBase {
	kind: "loop_until" | "for_each" | "condition";
	node: WorkflowLoopUntilNode | WorkflowForEachNode | WorkflowConditionNode;
	blocks: ColumnBlock[];
}

export interface ColumnBlock {
	ref: BlockRef;
	takes: WorkflowStepValueType | undefined;
	items: ColumnItem[];
}

export type ColumnItem = ColumnStep | ColumnFrame;

const NETWORK: WorkflowStepValueType = { kind: "network", is_nullable: false };
const UNKNOWN: WorkflowStepValueType = { kind: "unknown", is_nullable: false };

/**
 * The form as the canvas draws it: one column of steps and frames, each knowing what
 * flows into it, what it gives, and what its values may read.
 */
export function buildColumn(
	form: WorkflowForm,
	steps?: readonly WorkflowStepDescription[],
): ColumnItem[] {
	return buildBlock(
		form.steps,
		ROOT,
		undefined,
		{ outputs: undefined, loops: [] },
		[],
		steps,
	).items;
}

function buildBlock(
	nodes: readonly WorkflowNode[],
	ref: BlockRef,
	takes: WorkflowStepValueType | undefined,
	outer: Scope,
	loops: readonly string[],
	steps: readonly WorkflowStepDescription[] | undefined,
): ColumnBlock {
	const items: ColumnItem[] = [];
	let flowing = takes;
	let scope = outer;
	listShown(nodes).forEach((node, index) => {
		const base = { id: node.id, block: ref, index, scope, loops };
		let item: ColumnItem;
		if (node.kind === "step") {
			const step = findStep(steps, node.step);
			const reads = readInputType(node, step, flowing, scope);
			const wants = findInputParameter(step)?.type;
			const isMismatched =
				wants?.kind === "network" &&
				reads !== undefined &&
				reads.kind !== "network" &&
				reads.kind !== "unknown";
			item = {
				...base,
				kind: "step",
				node,
				step,
				takes: reads,
				gives: step?.output ?? UNKNOWN,
				isMismatched,
			};
		} else {
			// A loop over a list may name what its first pass reads, apart from the list.
			const start =
				node.kind === "for_each" ? readReference(node.start) : undefined;
			const gives =
				start?.kind === "output"
					? (findScopeOutput(scope, start.step)?.type ?? NETWORK)
					: (flowing ?? NETWORK);
			const inner: Scope =
				node.kind === "condition"
					? scope
					: {
							...scope,
							loops: [...scope.loops, { id: node.id, kind: node.kind }],
						};
			const innerLoops =
				node.kind === "condition" ? loops : [...loops, node.id];
			const blocks = listBlocks(node).map(([branch, inside]) =>
				buildBlock(
					inside,
					{ owner: node.id, branch },
					node.kind === "condition" ? flowing : gives,
					inner,
					innerLoops,
					steps,
				),
			);
			item = { ...base, kind: node.kind, node, blocks, takes: flowing, gives };
			// What a frame's body gives is in scope after it, as a condition's branches are.
			for (const block of blocks) scope = addOutputs(scope, block.items);
		}
		items.push(item);
		scope = addOutput(scope, { id: node.id, type: item.gives });
		flowing = item.gives;
	});
	return { ref, takes, items };
}

const addOutput = (scope: Scope, output: ScopeOutput): Scope => ({
	...scope,
	outputs: { output, earlier: scope.outputs },
});

function addOutputs(scope: Scope, items: readonly ColumnItem[]): Scope {
	let added = scope;
	for (const item of items) {
		added = addOutput(added, { id: item.id, type: item.gives });
		if (item.kind !== "step")
			for (const block of item.blocks) added = addOutputs(added, block.items);
	}
	return added;
}

function findScopeOutput(scope: Scope, id: string): ScopeOutput | undefined {
	for (let link = scope.outputs; link !== undefined; link = link.earlier)
		if (link.output.id === id) return link.output;
	return undefined;
}

/** A scope's outputs, the earliest first. */
export function listScopeOutputs(scope: Scope): ScopeOutput[] {
	const outputs: ScopeOutput[] = [];
	for (let link = scope.outputs; link !== undefined; link = link.earlier)
		outputs.unshift(link.output);
	return outputs;
}

// A node that names its input reads that, not what the node above gives.
function readInputType(
	node: WorkflowStepNode,
	step: WorkflowStepDescription | undefined,
	flowing: WorkflowStepValueType | undefined,
	scope: Scope,
): WorkflowStepValueType | undefined {
	if (node.input === undefined || node.input === null) return flowing;
	const reference = readReference(node.input);
	if (reference?.kind === "output") {
		const held = findScopeOutput(scope, reference.step);
		const [field] = reference.attributes;
		return field === undefined ? held?.type : findField(held?.type, field);
	}
	if (reference?.kind === "loop_input") return NETWORK;
	return findInputParameter(step)?.type;
}
