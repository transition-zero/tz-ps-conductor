import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { getListWorkflowStepsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";

export type FlowType =
	| "network"
	| "solve"
	| "number"
	| "ref"
	| "table"
	| "neutral"
	| "bool";

export const OTHER_GROUP = "Other";

// The registry is read once per server process, so the list moves only on a restart.
export function stepListQueryOptions() {
	return getListWorkflowStepsQueryOptions({
		query: { staleTime: Number.POSITIVE_INFINITY },
	});
}

/**
 * The colour family of a value type: what a wire carrying it, and the icon of a step
 * giving it, are drawn in.
 */
export function readFlowType(
	type: WorkflowStepValueType | undefined,
): FlowType {
	switch (type?.kind) {
		case "network":
			return "network";
		case "network_ref":
			return "ref";
		case "integer":
		case "number":
			return "number";
		case "boolean":
			return "bool";
		case "list":
		case "tuple":
		case "mapping":
			return "table";
		case "model":
			return findField(type, "network") !== undefined ? "solve" : "table";
		default:
			return "neutral";
	}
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

export interface StepGroup {
	name: string;
	steps: StepMatch[];
}

export interface StepMatch {
	step: WorkflowStepDescription;
	// The field of the pulled output the step's first parameter reads, as `network` of
	// a solve result, when it does not take the output whole.
	via?: string;
}

function isSameKind(
	left: WorkflowStepValueType,
	right: WorkflowStepValueType,
): boolean {
	return left.kind === right.kind;
}

/**
 * Whether a step's first parameter takes a value of `type`, or a field of it.
 * @example matchInput(solve, { kind: "model", fields: [{ name: "network", ... }] }) // { via: "network" }
 */
export function matchInput(
	step: WorkflowStepDescription,
	type: WorkflowStepValueType,
): { via?: string } | undefined {
	const first = findInputParameter(step);
	if (first === undefined) return undefined;
	if (isSameKind(first.type, type)) return {};
	const field = type.fields?.find((held) => isSameKind(first.type, held.type));
	return field === undefined ? undefined : { via: field.name };
}

/** The steps that match a search and take what flows in, grouped, with Other last. */
export function filterSteps(
	steps: readonly WorkflowStepDescription[],
	query: string,
	takes: WorkflowStepValueType | undefined,
): StepGroup[] {
	const wanted = query.trim().toLowerCase();
	const groups = new Map<string, StepMatch[]>();
	for (const step of steps) {
		const words = `${stepLabel(step)} ${step.name} ${step.group ?? ""}`;
		if (wanted !== "" && !words.toLowerCase().includes(wanted)) continue;
		const match = takes === undefined ? {} : matchInput(step, takes);
		if (match === undefined) continue;
		const group = step.group ?? OTHER_GROUP;
		groups.set(group, [...(groups.get(group) ?? []), { step, ...match }]);
	}
	return [...groups]
		.map(([name, held]) => ({ name, steps: held }))
		.sort((left, right) => {
			if ((left.name === OTHER_GROUP) !== (right.name === OTHER_GROUP))
				return left.name === OTHER_GROUP ? 1 : -1;
			return left.name.localeCompare(right.name);
		});
}
