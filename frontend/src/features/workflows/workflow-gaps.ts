import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";

export const NO_VALUE = "no value";

export const NEEDS_A_VALUE = "This step needs a value here before it can run.";

/** A required argument of a step that the draft gives no value. The editor finds these
 * itself, so a node shows what it still needs before the check answers. */
export interface WorkflowGap {
	stepId: string;
	parameter: string;
}

export function listWorkflowGaps(
	form: WorkflowForm,
	descriptions: Readonly<Record<string, WorkflowStepDescription>>,
): WorkflowGap[] {
	return listGapsOfBlock(form.steps, descriptions, false);
}

export function listGapsOfStep(
	gaps: readonly WorkflowGap[],
	stepId: string,
): Set<string> {
	return new Set(
		gaps.filter((gap) => gap.stepId === stepId).map((gap) => gap.parameter),
	);
}

/** `hasInputAbove` is true where the block gives the first node an input of its own, as a
 * loop gives its body the value the pass before answered. */
function listGapsOfBlock(
	nodes: readonly WorkflowNode[],
	descriptions: Readonly<Record<string, WorkflowStepDescription>>,
	hasInputAbove: boolean,
): WorkflowGap[] {
	const gaps: WorkflowGap[] = [];
	let isRead = hasInputAbove;
	for (const node of nodes) {
		if (node.kind === "step") {
			gaps.push(...listGapsOfNode(node, descriptions[node.step], isRead));
		}
		if (node.kind === "loop_until") {
			gaps.push(...listGapsOfBlock(node.body, descriptions, true));
		}
		if (node.kind === "condition") {
			gaps.push(...listGapsOfBlock(node.then, descriptions, true));
			gaps.push(...listGapsOfBlock(node.otherwise, descriptions, true));
		}
		isRead = isRead || node.kind !== "finished_when";
	}
	return gaps;
}

function listGapsOfNode(
	node: WorkflowStepNode,
	description: WorkflowStepDescription | undefined,
	hasInputAbove: boolean,
): WorkflowGap[] {
	if (description === undefined) {
		return [];
	}
	return description.parameters
		.filter(
			(parameter, index) => !isGiven(node, parameter, index, hasInputAbove),
		)
		.map((parameter) => ({ stepId: node.id, parameter: parameter.name }));
}

/** The first parameter takes the step's input, which the node before it gives when the
 * node names none. Every other parameter takes a keyword, and a keyword set to null is a
 * value the modeller cleared. */
function isGiven(
	node: WorkflowStepNode,
	parameter: WorkflowStepParameter,
	index: number,
	hasInputAbove: boolean,
): boolean {
	// A `**` parameter of attribute changes reads as required, and a call that gives it
	// nothing still binds, so it is never a gap.
	if (!parameter.is_required || parameter.type.kind === "attribute_changes") {
		return true;
	}
	if (node.keywords !== undefined && parameter.name in node.keywords) {
		return node.keywords[parameter.name] != null;
	}
	if (index !== 0) {
		return false;
	}
	// An input key the modeller cleared holds null, and a step that reads the node above
	// it holds no input key at all.
	return "input" in node ? node.input != null : hasInputAbove;
}
