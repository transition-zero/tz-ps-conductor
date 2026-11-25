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
	type Branch,
	FUNCTION_OWNER,
	listBlocks,
	listShown,
	ROOT,
	readFunctions,
} from "@/features/workflows/form";
import {
	FUNCTION_STEP,
	readParameterType,
} from "@/features/workflows/functions";
import {
	type FlowType,
	findField,
	findInputParameter,
	findStep,
	readFlowType,
} from "@/features/workflows/steps";
import { readReference } from "@/features/workflows/values";

/** What a value may read where a node sits. */
export interface Scope {
	outputs: ScopeOutput[];
	loops: ScopeLoop[];
	// A function's parameters, where its steps sit.
	params?: { name: string; type: WorkflowStepValueType }[];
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
	// What flows into the node from the one above it, which colours the wire.
	takes: WorkflowStepValueType | undefined;
	gives: WorkflowStepValueType;
	scope: Scope;
	// The loops around the node, the outer first.
	loops: string[];
}

export interface ColumnStep extends ItemBase {
	kind: "step";
	node: WorkflowStepNode;
	step: WorkflowStepDescription | undefined;
	// A call's function: its steps, which every call of it shares.
	body?: ColumnBlock;
	calls?: string;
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

const NETWORK: WorkflowStepValueType = { kind: "network", is_optional: false };
const NEUTRAL: WorkflowStepValueType = { kind: "unknown", is_optional: false };

/**
 * The form as the canvas draws it: one column of steps and frames, each knowing what
 * flows into it, what it gives, and what its values may read.
 */
export function buildColumn(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
): ColumnItem[] {
	return buildBlock(
		form.steps,
		ROOT,
		undefined,
		{ outputs: [], loops: [] },
		[],
		steps,
		{ form, open: new Set() },
	).items;
}

interface Calls {
	form: WorkflowForm;
	// The functions being laid out around this block, so a function calling itself stops.
	open: ReadonlySet<string>;
}

function buildBlock(
	nodes: readonly WorkflowNode[],
	ref: BlockRef,
	takes: WorkflowStepValueType | undefined,
	outer: Scope,
	loops: string[],
	steps: readonly WorkflowStepDescription[] | undefined,
	calls: Calls,
): ColumnBlock {
	const items: ColumnItem[] = [];
	let flowing = takes;
	let scope = outer;
	listShown(nodes).forEach((node, index) => {
		const base = {
			id: node.id,
			block: ref,
			index,
			takes: flowing,
			scope,
			loops,
		};
		let item: ColumnItem;
		if (node.kind === "step") {
			const step = findStep(steps, node.step);
			const gives = step?.output ?? NEUTRAL;
			const reads = readInputType(node, step, flowing, scope);
			const wants = findInputParameter(step)?.type;
			const isMismatched =
				wants !== undefined &&
				reads !== undefined &&
				wants.kind === "network" &&
				reads.kind !== "network" &&
				reads.kind !== "unknown";
			const called = node.step.startsWith(FUNCTION_STEP)
				? readFunctions(calls.form).find(
						(held) => `${FUNCTION_STEP}${held.id}` === node.step,
					)
				: undefined;
			const body =
				called === undefined || calls.open.has(called.id)
					? undefined
					: buildBlock(
							called.steps,
							{ owner: `${FUNCTION_OWNER}${called.id}`, branch: "body" },
							called.parameters[0]?.type === "Network" ? NETWORK : undefined,
							{
								outputs: [],
								loops: [],
								params: called.parameters.map((parameter) => ({
									name: parameter.name,
									type: readParameterType(parameter.type),
								})),
							},
							[],
							steps,
							{ ...calls, open: new Set([...calls.open, called.id]) },
						);
			item = {
				...base,
				takes: reads,
				kind: "step",
				node,
				step,
				gives,
				isMismatched,
				...(body !== undefined && { body, calls: called?.id }),
			};
		} else if (node.kind === "call") {
			// The editor turns each call into a step before it lays the workflow out.
			return;
		} else {
			// A loop over a list may name what its first pass reads, apart from the list.
			const start =
				node.kind === "for_each" ? readReference(node.start) : undefined;
			const gives =
				start?.kind === "output"
					? (scope.outputs.find((output) => output.id === start.step)?.type ??
						NETWORK)
					: (flowing ?? NETWORK);
			const inner: Scope = {
				...scope,
				loops:
					node.kind === "condition"
						? scope.loops
						: [...scope.loops, { id: node.id, kind: node.kind }],
			};
			const innerLoops =
				node.kind === "condition" ? loops : [...loops, node.id];
			const blocks = listBlocks(node).map(([branch, inside]) =>
				buildBlock(
					inside,
					{ owner: node.id, branch: branch as Branch },
					node.kind === "condition" ? flowing : gives,
					inner,
					innerLoops,
					steps,
					calls,
				),
			);
			item = { ...base, kind: node.kind, node, blocks, gives };
			// What a frame's body gives is in scope after it, as a condition's branches are.
			const held = blocks.flatMap((block) => listOutputs(block.items));
			scope = { ...scope, outputs: [...scope.outputs, ...held] };
		}
		items.push(item);
		scope = {
			...scope,
			outputs: [...scope.outputs, { id: node.id, type: item.gives }],
		};
		flowing = item.gives;
	});
	return { ref, takes, items };
}

function listOutputs(items: readonly ColumnItem[]): ScopeOutput[] {
	return items.flatMap((item) => [
		{ id: item.id, type: item.gives },
		...(item.kind === "step"
			? []
			: item.blocks.flatMap((block) => listOutputs(block.items))),
	]);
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
		const held = scope.outputs.find((output) => output.id === reference.step);
		const [field] = reference.attributes;
		return field === undefined ? held?.type : findField(held?.type, field);
	}
	if (reference?.kind === "loop_input") return NETWORK;
	if (reference?.kind === "param")
		return scope.params?.find((held) => held.name === reference.name)?.type;
	return findInputParameter(step)?.type;
}

/** The colour of the wire into an item, from what flows into it. */
export function readWireType(item: ColumnItem): FlowType {
	return item.takes === undefined ? "neutral" : readFlowType(item.takes);
}

/** Every item of a column in the order the canvas draws them, frames before their insides. */
export function flattenColumn(items: readonly ColumnItem[]): ColumnItem[] {
	return items.flatMap((item) => [
		item,
		...(item.kind === "step"
			? flattenColumn(item.body?.items ?? [])
			: flattenColumn(item.blocks.flatMap((block) => block.items))),
	]);
}
