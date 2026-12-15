import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListWorkflowStepsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";

// The server reads its steps once per process, so the list moves only on a restart.
export function stepListQueryOptions() {
	return getListWorkflowStepsQueryOptions({
		query: { staleTime: Number.POSITIVE_INFINITY },
	});
}

export function stepLabel(step: WorkflowStepDescription): string {
	return step.label ?? step.name.split(".").at(-1) ?? step.name;
}

export function findStep(
	steps: readonly WorkflowStepDescription[] | undefined,
	name: string,
): WorkflowStepDescription | undefined {
	return steps?.find((step) => step.name === name);
}

/** The parameter a node's `input` fills: the step's first positional one. */
export function findInputParameter(
	step: WorkflowStepDescription | undefined,
): WorkflowStepParameter | undefined {
	const first = step?.parameters[0];
	return first !== undefined && !first.is_keyword_only ? first : undefined;
}

/** A keyword the node holds itself: an inherited property such as `constructor` is not one. */
export function readKeyword(
	node: WorkflowStepNode,
	name: string,
): WorkflowValue | undefined {
	return node.keywords !== undefined && Object.hasOwn(node.keywords, name)
		? node.keywords[name]
		: undefined;
}

/**
 * The value of a step's input parameter. The form holds a variadic first parameter's
 * values under its name in `keywords`, with no `input`. An explicit null is a value.
 */
export function readInputValue(
	node: WorkflowStepNode,
	parameter: WorkflowStepParameter,
): WorkflowValue | undefined {
	return node.input !== undefined
		? node.input
		: readKeyword(node, parameter.name);
}
