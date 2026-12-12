import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { getListWorkflowStepsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";

// The server reads its steps once per process, so the list moves only on a restart.
export function stepListQueryOptions() {
	return getListWorkflowStepsQueryOptions({
		query: { staleTime: Number.POSITIVE_INFINITY },
	});
}

export function findField(
	type: WorkflowStepValueType | undefined,
	name: string,
): WorkflowStepValueType | undefined {
	return type?.fields?.find((field) => field.name === name)?.type;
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
