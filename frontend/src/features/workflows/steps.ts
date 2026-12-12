import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListWorkflowStepsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	buildNodeId,
	duplicateNode,
	findNode,
	findPlace,
	getBlock,
	type IdNode,
	insertNode,
	listShown,
	type Place,
	setArgument,
	updateNode,
} from "@/features/workflows/form";
import {
	findFlowingAt,
	isFitting,
	isLoopKept,
} from "@/features/workflows/scope";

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

/** Whether a step reads by position: it names no input and its input parameter has no value. */
export function readsByPosition(
	node: WorkflowStepNode,
	steps: readonly WorkflowStepDescription[] | undefined,
): boolean {
	const first = findInputParameter(findStep(steps, node.step));
	return (
		node.input === undefined &&
		first !== undefined &&
		readKeyword(node, first.name) === undefined
	);
}

// What a node reading by position at `place` reads, named: the node above, else the
// loop's input at a loop body's start, else what flows into the If at a branch's start.
function nameFlowing(
	form: WorkflowForm,
	place: Place,
): WorkflowValue | undefined {
	const above = listShown(getBlock(form, place.block))[place.index - 1];
	if (above !== undefined) return { $output: above.id };
	if (place.block.owner === null) return undefined;
	if (findNode(form, place.block.owner)?.kind !== "condition")
		return { $loop_input: {} };
	const owner = findPlace(form, place.block.owner);
	return owner === undefined ? undefined : nameFlowing(form, owner);
}

// The types the nodes that read a frame's input by position take: the first node of a
// loop's body, or of each branch of an If.
function listFirstWants(
	node: IdNode | undefined,
	steps: readonly WorkflowStepDescription[],
): WorkflowStepValueType[] {
	switch (node?.kind) {
		case "step": {
			const wants = findInputParameter(findStep(steps, node.step));
			return wants !== undefined && readsByPosition(node, steps)
				? [wants.type]
				: [];
		}
		case "loop_until":
			return listFirstWants(listShown(node.body)[0], steps);
		case "for_each":
			return node.start == null
				? listFirstWants(listShown(node.body)[0], steps)
				: [];
		case "condition":
			return [node.then, node.otherwise].flatMap((branch) =>
				listFirstWants(listShown(branch)[0], steps),
			);
		default:
			return [];
	}
}

// The loops that start from what flows into `node`: itself, or one first in its body or
// in a branch, at any depth.
function listReachedLoops(node: IdNode | undefined): string[] {
	switch (node?.kind) {
		case "loop_until":
			return [node.id, ...listReachedLoops(listShown(node.body)[0])];
		case "for_each":
			return node.start == null
				? listReachedLoops(listShown(node.body)[0])
				: [];
		case "condition":
			return [node.then, node.otherwise].flatMap((branch) =>
				listReachedLoops(listShown(branch)[0]),
			);
		default:
			return [];
	}
}

/**
 * Why a change is refused: the first step of the frame `blockedBy` would read what it
 * does not take, or the loop `blockedBy` would start from what its passes do not give.
 */
export interface Blocked {
	blockedBy: string;
	reason: "reads" | "carries";
}

/**
 * Keeps the node at `place` in `form` reading what it read once a node giving `gives`
 * goes in above it in `next`. A step or a for each that reads by position a value it
 * does not take is pinned to what it read. A loop or an If cannot be pinned, so a value
 * its first step does not take, or a loop's passes do not give, blocks the change.
 */
function keepLowerReading(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	gives: WorkflowStepValueType | undefined,
): WorkflowForm | Blocked {
	const lower = listShown(getBlock(form, place.block))[place.index];
	const { type } = findFlowingAt(form, steps, place);
	const read = nameFlowing(form, place);
	if (lower === undefined) return next;
	switch (lower.kind) {
		case "step": {
			const wants = findInputParameter(findStep(steps, lower.step));
			return wants !== undefined &&
				readsByPosition(lower, steps) &&
				!isFitting(gives, wants.type) &&
				read !== undefined
				? setArgument(next, lower.id, wants.name, read, true)
				: next;
		}
		case "for_each":
			if (lower.start != null || type === undefined || isFitting(gives, type))
				return next;
			return read === undefined
				? { blockedBy: lower.id, reason: "reads" }
				: updateNode(next, lower.id, (node) => ({ ...node, start: read }));
		default: {
			if (
				!listFirstWants(lower, steps).every((wants) => isFitting(gives, wants))
			)
				return { blockedBy: lower.id, reason: "reads" };
			const broken = listReachedLoops(lower).find(
				(loop) =>
					isLoopKept(form, steps, loop) && !isLoopKept(next, steps, loop),
			);
			return broken === undefined
				? next
				: { blockedBy: broken, reason: "carries" };
		}
	}
}

/**
 * The form with a new node of `step` at `place`, under an id the form has free. Load
 * reads the workflow's network input, Save writes a new version of it, and a Solve in a
 * loop carries on past an infeasible pass. A step that takes a field of what flows in
 * reads that field of the node above. The node below keeps reading what it read
 * (`keepLowerReading`); `Blocked` names a loop or an If it cannot keep so.
 */
export function insertStep(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	step: WorkflowStepDescription,
): { form: WorkflowForm; id: string } | Blocked {
	const id = buildNodeId(form, step.name);
	const { type, above } = findFlowingAt(form, steps, place);
	const defaults = buildDefaults(form, step, place);
	const via =
		type === undefined || above === undefined || defaults.input !== undefined
			? undefined
			: matchInput(step, type)?.via;
	const next = insertNode(form, place, {
		kind: "step",
		id,
		step: step.name,
		...(via !== undefined && { input: { $output: above, attributes: [via] } }),
		...defaults,
	});
	const kept = keepLowerReading(form, next, steps, place, step.output);
	return "blockedBy" in kept ? kept : { form: kept, id };
}

// Names what flows into the copy `node` wherever it reads by position.
function pinCopy(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	node: IdNode | undefined,
	read: WorkflowValue,
): WorkflowForm {
	switch (node?.kind) {
		case "step": {
			const wants = findInputParameter(findStep(steps, node.step));
			return wants !== undefined && readsByPosition(node, steps)
				? setArgument(form, node.id, wants.name, read, true)
				: form;
		}
		case "for_each":
			return node.start == null
				? updateNode(form, node.id, (held) => ({ ...held, start: read }))
				: form;
		case "condition":
			return [node.then, node.otherwise].reduce(
				(pinned, branch) => pinCopy(pinned, steps, listShown(branch)[0], read),
				form,
			);
		default:
			return form;
	}
}

/**
 * Duplicates the node `id` after itself (`duplicateNode`). Where the original reads by
 * position, the copy reads what flows into the original, named; and the node after it
 * keeps reading as an inserted step's does. A copy that would read by position what the
 * original gives, and not take it, is refused with `blockedBy` naming the original.
 */
export function insertCopy(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	id: string,
): { form: WorkflowForm; id: string } | Blocked | undefined {
	const place = findPlace(form, id);
	const duplicated = duplicateNode(form, id);
	if (place === undefined || duplicated.id === undefined) return undefined;
	const read = nameFlowing(form, place);
	const pinned =
		read === undefined
			? duplicated.form
			: pinCopy(
					duplicated.form,
					steps,
					findNode(duplicated.form, duplicated.id),
					read,
				);
	const copy = findNode(pinned, duplicated.id);
	const at = { ...place, index: place.index + 1 };
	const inflow = findFlowingAt(pinned, steps, at).type;
	if (!listFirstWants(copy, steps).every((wants) => isFitting(inflow, wants)))
		return { blockedBy: id, reason: "reads" };
	if (!listReachedLoops(copy).every((loop) => isLoopKept(pinned, steps, loop)))
		return { blockedBy: id, reason: "carries" };
	const kept = keepLowerReading(
		form,
		pinned,
		steps,
		at,
		findFlowingAt(pinned, steps, { ...place, index: place.index + 2 }).type,
	);
	return "blockedBy" in kept ? kept : { form: kept, id: duplicated.id };
}
