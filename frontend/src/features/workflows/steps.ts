import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListWorkflowStepsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	buildNodeId,
	findNode,
	getBlock,
	insertNode,
	listShown,
	type Place,
	setArgument,
} from "@/features/workflows/form";
import { findFlowingAt, isFitting } from "@/features/workflows/scope";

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

const LOAD_STEP = "workflow.load";

const SAVE_STEP = "workflow.save";

const SOLVE_STEP = "workflow.solve";

export interface PickerGroup {
	// Null for the steps the catalog gives no group, shown as "Other".
	name: string | null;
	steps: WorkflowStepDescription[];
}

/**
 * The steps a search finds, those this editor can add grouped by their group in
 * alphabetical order with the ungrouped last, apart from those it cannot. In an empty
 * workflow Load and its group come first.
 */
export function listPickerSteps(
	steps: readonly WorkflowStepDescription[],
	query: string,
	isEmpty: boolean,
): { groups: PickerGroup[]; unaddable: WorkflowStepDescription[] } {
	const wanted = query.trim().toLowerCase();
	const found = steps.filter(
		(step) =>
			wanted === "" ||
			`${stepLabel(step)}\n${step.name}\n${step.group ?? ""}`
				.toLowerCase()
				.includes(wanted),
	);
	const byGroup = new Map<string | null, WorkflowStepDescription[]>();
	for (const step of found.filter((held) => held.is_editable))
		byGroup.set(step.group, [...(byGroup.get(step.group) ?? []), step]);
	const groups = [...byGroup]
		.map(([name, held]) => ({ name, steps: held }))
		.sort((left, right) =>
			left.name === null || right.name === null
				? Number(left.name === null) - Number(right.name === null)
				: left.name.localeCompare(right.name),
		);
	if (isEmpty) {
		const at = groups.findIndex((group) =>
			group.steps.some((step) => step.name === LOAD_STEP),
		);
		const [held] = at === -1 ? [] : groups.splice(at, 1);
		if (held !== undefined)
			groups.unshift({
				...held,
				steps: [
					...held.steps.filter((step) => step.name === LOAD_STEP),
					...held.steps.filter((step) => step.name !== LOAD_STEP),
				],
			});
	}
	return { groups, unaddable: found.filter((step) => !step.is_editable) };
}

/**
 * Whether a step's input parameter takes a value of `type`, or a field of it.
 * @example matchInput(change, solveResult) // { via: "network" }
 */
export function matchInput(
	step: WorkflowStepDescription,
	type: WorkflowStepValueType,
): { via?: string } | undefined {
	const input = findInputParameter(step);
	if (input === undefined) return undefined;
	if (isFitting(type, input.type)) return {};
	const field = type.fields?.find((held) => isFitting(held.type, input.type));
	return field === undefined ? undefined : { via: field.name };
}

function buildDefaults(
	form: WorkflowForm,
	step: WorkflowStepDescription,
	place: Place,
): Partial<WorkflowStepNode> {
	const network = form.variables.find(
		(variable) => variable.type === "NetworkRef",
	);
	if (step.name === LOAD_STEP && network !== undefined)
		return { input: { $var: network.name } };
	if (step.name === SAVE_STEP && network !== undefined)
		return { keywords: { as_new_version_of: { $var: network.name } } };
	if (
		step.name === SOLVE_STEP &&
		place.block.owner !== null &&
		findNode(form, place.block.owner)?.kind === "loop_until"
	)
		return { keywords: { on_infeasible: "continue" } };
	return {};
}

/**
 * The form with a new node of `step` at `place`, under an id the form has free. Load
 * reads the workflow's network input, Save writes a new version of it, and a Solve in a
 * loop carries on past an infeasible pass. A step that takes a field of what flows in
 * reads that field of the node above. The step below, where it reads by position a
 * value the new step does not give, is pinned to what it read.
 */
export function insertStep(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	step: WorkflowStepDescription,
): { form: WorkflowForm; id: string } {
	const id = buildNodeId(form, step.name);
	const { type, above } = findFlowingAt(form, steps, place);
	const defaults = buildDefaults(form, step, place);
	const via =
		type === undefined || above === undefined || defaults.input !== undefined
			? undefined
			: matchInput(step, type)?.via;
	let next = insertNode(form, place, {
		kind: "step",
		id,
		step: step.name,
		...(via !== undefined && { input: { $output: above, attributes: [via] } }),
		...defaults,
	});
	const lower = listShown(getBlock(form, place.block))[place.index];
	if (lower?.kind === "step" && lower.input === undefined) {
		const wants = findInputParameter(findStep(steps, lower.step));
		const isInLoop =
			place.block.owner !== null &&
			findNode(form, place.block.owner)?.kind !== "condition";
		const read =
			above !== undefined
				? { $output: above }
				: isInLoop
					? { $loop_input: {} }
					: undefined;
		if (
			wants !== undefined &&
			readKeyword(lower, wants.name) === undefined &&
			!isFitting(step.output, wants.type) &&
			read !== undefined
		)
			next = setArgument(next, lower.id, wants.name, read, true);
	}
	return { form: next, id };
}
