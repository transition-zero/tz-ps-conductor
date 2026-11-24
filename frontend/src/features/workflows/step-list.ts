import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import {
	getListWorkflowStepsQueryOptions,
	getListWorkflowStepsSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";

// The step registry is read once per server process, so the list moves only on a restart.
const KEEP_UNTIL_A_RELOAD = { query: { staleTime: Number.POSITIVE_INFINITY } };

// The group of a step that names none.
export const OTHER_GROUP = "Other";

export interface StepGroup {
	name: string;
	steps: WorkflowStepDescription[];
}

export function stepListQueryOptions() {
	return getListWorkflowStepsQueryOptions(KEEP_UNTIL_A_RELOAD);
}

export function stepListSuspenseQueryOptions() {
	return getListWorkflowStepsSuspenseQueryOptions(KEEP_UNTIL_A_RELOAD);
}

export function stepLabel(step: WorkflowStepDescription): string {
	return step.label ?? step.name;
}

// Two steps may carry one label, so the name tells them apart where that happens.
export function isLabelShared(
	step: WorkflowStepDescription,
	steps: readonly WorkflowStepDescription[],
): boolean {
	return steps.filter((held) => stepLabel(held) === stepLabel(step)).length > 1;
}

// By group name, each group's steps in the order the server listed them.
export function groupSteps(
	steps: readonly WorkflowStepDescription[],
): StepGroup[] {
	const byName = new Map<string, WorkflowStepDescription[]>();
	for (const step of steps) {
		const name = step.group ?? OTHER_GROUP;
		byName.set(name, [...(byName.get(name) ?? []), step]);
	}
	return [...byName]
		.map(([name, held]) => ({ name, steps: held }))
		.sort(compareGroups);
}

// Other last, whether the server listed it first or not.
function compareGroups(left: StepGroup, right: StepGroup): number {
	if ((left.name === OTHER_GROUP) !== (right.name === OTHER_GROUP)) {
		return left.name === OTHER_GROUP ? 1 : -1;
	}
	return left.name.localeCompare(right.name);
}
