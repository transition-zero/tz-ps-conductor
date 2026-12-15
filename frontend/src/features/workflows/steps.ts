import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowFunctionSignature } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionSignature";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListWorkflowStepsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { NETWORK_TYPE } from "@/features/workflows/constants";
import {
	buildFrameNode,
	buildNodeId,
	duplicateNode,
	type FrameKind,
	findFrameNameClash,
	findNode,
	findPlace,
	getBlock,
	type IdNode,
	insertNode,
	listFinishedWhen,
	listIds,
	listOwners,
	listShown,
	listTakenIds,
	type NameClash,
	type Place,
	readCallInput,
	readsCallByPosition,
	SAVE_STEP,
	setArgument,
	setFinishedWhen,
	updateNode,
} from "@/features/workflows/form";
import {
	findFlowingAt,
	findIfTestBreak,
	findScope,
	findStopTestBreak,
	isFitting,
	isIfKept,
	isLoopKept,
	isLoopKeyword,
	referenceType,
	type Scope,
	type Signatures,
} from "@/features/workflows/scope";
import { type Reference, readReference } from "@/features/workflows/values";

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

const SOLVE_STEP = "workflow.solve";

export type PickerEntry =
	| { kind: "step"; step: WorkflowStepDescription }
	| { kind: "frame"; frame: FrameKind }
	| {
			kind: "function";
			fn: WorkflowFunction;
			signature: WorkflowFunctionSignature | undefined;
	  }
	| { kind: "new-function" };

export interface PickerFunctions {
	callable: readonly {
		fn: WorkflowFunction;
		signature: WorkflowFunctionSignature | undefined;
	}[];
	// Absent inside a function, whose steps cannot add one.
	newLabel?: string;
	// A function's body, where the server refuses a Load.
	isInFunction?: true;
}

export interface PickerGroup {
	// Null for the steps the catalog gives no group, shown as "Other", for Functions and
	// for Flow.
	name: string | null;
	// The loops and the If, which the catalog does not list.
	isFlow?: true;
	isFunctions?: true;
	entries: PickerEntry[];
}

const FRAME_KINDS: readonly FrameKind[] = [
	"loop_until",
	"for_each",
	"condition",
];

/**
 * The steps a search finds, those this editor can add grouped by their group in
 * alphabetical order with the ungrouped last, apart from those it cannot. In an empty
 * workflow Load and its group come first. The callable functions and New function, found
 * by name, follow as the Functions group, then the frames, found by `frameLabels`, as
 * the Flow group. Inside a function a Load is `barred`, not grouped.
 */
export function listPickerSteps(
	steps: readonly WorkflowStepDescription[],
	query: string,
	isEmpty: boolean,
	frameLabels: Readonly<Record<FrameKind, string>>,
	functions: PickerFunctions = { callable: [] },
): {
	groups: PickerGroup[];
	unaddable: WorkflowStepDescription[];
	barred: WorkflowStepDescription[];
} {
	const wanted = query.trim().toLowerCase();
	const found = steps.filter(
		(step) =>
			wanted === "" ||
			`${stepLabel(step)}\n${step.name}\n${step.group ?? ""}`
				.toLowerCase()
				.includes(wanted),
	);
	const barred = functions.isInFunction
		? found.filter((step) => step.is_editable && step.name === LOAD_STEP)
		: [];
	const byGroup = new Map<string | null, WorkflowStepDescription[]>();
	for (const step of found.filter(
		(held) => held.is_editable && !barred.includes(held),
	))
		byGroup.set(step.group, [...(byGroup.get(step.group) ?? []), step]);
	const sorted = [...byGroup]
		.map(([name, held]) => ({ name, steps: held }))
		.sort((left, right) =>
			left.name === null || right.name === null
				? Number(left.name === null) - Number(right.name === null)
				: left.name.localeCompare(right.name),
		);
	if (isEmpty) {
		const at = sorted.findIndex((group) =>
			group.steps.some((step) => step.name === LOAD_STEP),
		);
		const [held] = at === -1 ? [] : sorted.splice(at, 1);
		if (held !== undefined)
			sorted.unshift({
				...held,
				steps: [
					...held.steps.filter((step) => step.name === LOAD_STEP),
					...held.steps.filter((step) => step.name !== LOAD_STEP),
				],
			});
	}
	const groups: PickerGroup[] = sorted.map(({ name, steps: held }) => ({
		name,
		entries: held.map((step) => ({ kind: "step", step })),
	}));
	const isFound = (text: string) =>
		wanted === "" || text.toLowerCase().includes(wanted);
	const functionEntries: PickerEntry[] = [
		...functions.callable
			.filter(({ fn }) => isFound(fn.name))
			.map(({ fn, signature }) => ({
				kind: "function" as const,
				fn,
				signature,
			})),
		...(functions.newLabel !== undefined && isFound(functions.newLabel)
			? [{ kind: "new-function" as const }]
			: []),
	];
	if (functionEntries.length > 0)
		groups.push({ name: null, isFunctions: true, entries: functionEntries });
	const frames = FRAME_KINDS.filter(
		(kind) => wanted === "" || frameLabels[kind].toLowerCase().includes(wanted),
	);
	if (frames.length > 0)
		groups.push({
			name: null,
			isFlow: true,
			entries: frames.map((frame) => ({ kind: "frame", frame })),
		});
	return {
		groups,
		unaddable: found.filter((step) => !step.is_editable),
		barred,
	};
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
	return input === undefined ? undefined : matchType(type, input.type);
}

/** How a value of `type` fills `wants`: itself (`{}`), the field named `via`, else undefined. */
export function matchType(
	type: WorkflowStepValueType,
	wants: WorkflowStepValueType,
): { via?: string } | undefined {
	if (isFitting(type, wants)) return {};
	const field = type.fields?.find((held) => isFitting(held.type, wants));
	return field === undefined ? undefined : { via: field.name };
}

function buildDefaults(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	step: WorkflowStepDescription,
	place: Place,
	{
		type: flowing,
		scope,
	}: { type: WorkflowStepValueType | undefined; scope: Scope },
): Partial<WorkflowStepNode> {
	const network = form.variables.find(
		(variable) =>
			variable.type === "NetworkRef" && !isLoopKeyword(scope, variable.name),
	);
	if (step.name === LOAD_STEP && network !== undefined)
		return { input: { $var: network.name } };
	if (step.name === SAVE_STEP) {
		const target = findSavedNetwork(form, steps, step, place, flowing);
		if (target !== undefined && !isLoopKeyword(scope, target))
			return { keywords: { as_new_version_of: { $var: target } } };
	}
	if (
		step.name === SOLVE_STEP &&
		place.block.owner !== null &&
		findNode(form, place.block.owner)?.kind === "loop_until"
	)
		return { keywords: { on_infeasible: "continue" } };
	return {};
}

// The network input what flows into a Save at `place` traces back to, read whole or by
// the field the Save takes.
function findSavedNetwork(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	step: WorkflowStepDescription,
	place: Place,
	flowing: WorkflowStepValueType | undefined,
): string | undefined {
	const read = nameFlowing(form, place);
	const match = flowing === undefined ? undefined : matchInput(step, flowing);
	if (read === undefined || !("$output" in read) || match === undefined)
		return undefined;
	const via = match.via;
	return findLoadedNetwork(
		form,
		steps,
		{
			kind: "output",
			step: read.$output,
			attributes: via === undefined ? [] : [via],
		},
		via === undefined
			? flowing
			: flowing?.fields?.find((field) => field.name === via)?.type,
		findInputParameter(step),
	);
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

/**
 * What a node reading by position at `place` reads, named: the node above, else the
 * loop's input at a loop body's start, else what flows into the If at a branch's start,
 * else a function's first parameter at its body's start, where that is a `Network`.
 */
export function nameFlowing(
	form: WorkflowForm,
	place: Place,
):
	| { $output: string }
	| { $loop_input: Record<string, never> }
	| { $param: string }
	| undefined {
	const above = listShown(getBlock(form, place.block))[place.index - 1];
	if (above !== undefined) return { $output: above.id };
	if (place.block.owner === null) {
		const first = form.functions?.find(
			(held) => held.name === place.block.function,
		)?.parameters[0];
		return first?.type === NETWORK_TYPE ? { $param: first.name } : undefined;
	}
	if (findNode(form, place.block.owner)?.kind !== "condition")
		return { $loop_input: {} };
	const owner = findPlace(form, place.block.owner);
	return owner === undefined ? undefined : nameFlowing(form, owner);
}

// The network input a read traces back to through steps' outputs, by name or by
// position, to a Load of a network input. A cycle, or a hop whose read is out of the
// reader's scope or is not what it takes, traces to none.
function findLoadedNetwork(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	read: Reference | undefined,
	type: WorkflowStepValueType | undefined,
	wants: WorkflowStepParameter | undefined,
	visited: ReadonlySet<string> = new Set(),
): string | undefined {
	if (
		read?.kind !== "output" ||
		visited.has(read.step) ||
		wants === undefined ||
		!isFitting(type, wants.type)
	)
		return undefined;
	const node = findNode(form, read.step);
	if (node?.kind !== "step") return undefined;
	const parameter = findInputParameter(findStep(steps, node.step));
	if (node.step === LOAD_STEP) {
		const loaded = readReference(
			parameter === undefined ? node.input : readInputValue(node, parameter),
		);
		return loaded?.kind === "var" &&
			form.variables.some(
				(variable) =>
					variable.name === loaded.name && variable.type === "NetworkRef",
			)
			? loaded.name
			: undefined;
	}
	const place = findPlace(form, node.id);
	const value = readsByPosition(node, steps)
		? place === undefined
			? undefined
			: nameFlowing(form, place)
		: parameter === undefined
			? undefined
			: readInputValue(node, parameter);
	const next = readReference(value);
	const scope = findScope(form, steps, node.id);
	return findLoadedNetwork(
		form,
		steps,
		next,
		scope === undefined
			? undefined
			: referenceType(next, scope, form.variables),
		parameter,
		new Set(visited).add(read.step),
	);
}

// The frames that start from what flows into `node`: itself, or one first in a loop's
// body or in a branch, at any depth. A for each with a start of its own starts from that.
function listReachedFrames(node: IdNode | undefined): IdNode[] {
	switch (node?.kind) {
		case "loop_until":
			return [node, ...listReachedFrames(listShown(node.body)[0])];
		case "for_each":
			return node.start == null
				? [node, ...listReachedFrames(listShown(node.body)[0])]
				: [];
		case "condition":
			return [
				node,
				...[node.then, node.otherwise].flatMap((branch) =>
					listReachedFrames(listShown(branch)[0]),
				),
			];
		default:
			return [];
	}
}

/**
 * Why a change is refused: the first step of the frame `blockedBy` would read what it
 * does not take, the loop `blockedBy` would start from what its passes do not give, the
 * branches of the If `blockedBy` would give different types, or a step that reads the
 * frame `blockedBy`, by position or by name, would read what it does not take.
 */
export interface Blocked {
	blockedBy: string;
	reason: "reads" | "carries" | "branches" | "follows";
}

const NETWORK: WorkflowStepValueType = { kind: "network", is_nullable: false };

// Whether each step or call first in a block of the frame `id` that reads by position
// takes what flows into it.
function isReadKept(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	id: string,
	signatures?: Signatures,
): boolean {
	const node = findNode(form, id);
	const branches =
		node?.kind === "condition"
			? (["then", "otherwise"] as const)
			: (["body"] as const);
	return branches.every((branch) => {
		const block = { owner: id, branch };
		const first = listShown(getBlock(form, block))[0];
		const wants =
			first?.kind === "step" && readsByPosition(first, steps)
				? findInputParameter(findStep(steps, first.step))?.type
				: first?.kind === "call" && readsCallByPosition(form, first)
					? NETWORK
					: undefined;
		if (wants === undefined) return true;
		const { type } = findFlowingAt(
			form,
			steps,
			{ block, index: 0 },
			signatures,
		);
		return type === undefined || isFitting(type, wants);
	});
}

function findFrameBreak(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	id: string,
	signatures?: Signatures,
): Blocked["reason"] | undefined {
	if (!isReadKept(form, steps, id, signatures)) return "reads";
	if (!isLoopKept(form, steps, id, signatures)) return "carries";
	if (!isIfKept(form, steps, id, signatures)) return "branches";
	return undefined;
}

// The first of `frames` in `next` that the server's check keeps in `form` and refuses in
// `next`. A frame of a copy is judged in `form` by the frame it copies, which
// `original` names.
function findBroken(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	frames: readonly string[],
	original: (id: string) => string = (id) => id,
	signatures?: Signatures,
): Blocked | undefined {
	for (const frame of frames) {
		const blockedBy = original(frame);
		if (findFrameBreak(form, steps, blockedBy, signatures) !== undefined)
			continue;
		const reason = findFrameBreak(next, steps, frame, signatures);
		if (reason !== undefined) return { blockedBy, reason };
	}
	return undefined;
}

// Whether the step `id`, or the call `id` reading by position, reads what it takes, or what
// it reads is unknown.
function isInputKept(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	id: string,
	signatures?: Signatures,
): boolean {
	const node = findNode(form, id);
	const place = findPlace(form, id);
	if (place === undefined) return true;
	if (node?.kind === "call") {
		if (!readsCallByPosition(form, node)) {
			const scope = findScope(form, steps, id, signatures);
			const type =
				scope === undefined
					? undefined
					: referenceType(
							readReference(readCallInput(form, node)),
							scope,
							form.variables,
						);
			return type === undefined || isFitting(type, NETWORK);
		}
		const { type } = findFlowingAt(form, steps, place, signatures);
		return type === undefined || isFitting(type, NETWORK);
	}
	if (node?.kind !== "step") return true;
	const wants = findInputParameter(findStep(steps, node.step));
	if (wants === undefined) return true;
	const scope = readsByPosition(node, steps)
		? undefined
		: findScope(form, steps, id, signatures);
	const type =
		scope === undefined
			? findFlowingAt(form, steps, place, signatures).type
			: referenceType(
					readReference(readInputValue(node, wants)),
					scope,
					form.variables,
				);
	return type === undefined || isFitting(type, wants.type);
}

// The frame whose output the step `id` reads: the one above it when it, or a call, reads by
// position, else the one a step's input names.
function findReadFrame(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	id: string,
): string | undefined {
	const node = findNode(form, id);
	const place = findPlace(form, id);
	if (place === undefined) return undefined;
	if (node?.kind === "call") {
		const named = readReference(readCallInput(form, node));
		const read = readsCallByPosition(form, node)
			? listShown(getBlock(form, place.block))[place.index - 1]?.id
			: named?.kind === "output"
				? named.step
				: undefined;
		const frame = read === undefined ? undefined : findNode(form, read);
		return frame === undefined || frame.kind === "step" ? undefined : frame.id;
	}
	if (node?.kind !== "step") return undefined;
	const wants = findInputParameter(findStep(steps, node.step));
	const named =
		wants === undefined
			? undefined
			: readReference(readInputValue(node, wants));
	const read = readsByPosition(node, steps)
		? listShown(getBlock(form, place.block))[place.index - 1]?.id
		: named?.kind === "output"
			? named.step
			: undefined;
	const frame = read === undefined ? undefined : findNode(form, read);
	return frame === undefined || frame.kind === "step" ? undefined : frame.id;
}

// The first frame outside `around` in `next` whose output a step reads, by position or by
// name, taking it in `form` and not in `next`. `original` is as `findBroken` takes it.
function findFollowerBroken(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	around: readonly string[],
	original: (id: string) => string,
	signatures?: Signatures,
): Blocked | undefined {
	for (const id of listIds(next)) {
		const frame = findReadFrame(next, steps, id);
		if (
			frame === undefined ||
			around.includes(frame) ||
			findNode(form, original(id)) === undefined
		)
			continue;
		if (
			isInputKept(form, steps, original(id), signatures) &&
			!isInputKept(next, steps, id, signatures)
		)
			return { blockedBy: original(frame), reason: "follows" };
	}
	return undefined;
}

/**
 * Why a frame edit is refused: as `Blocked`, the loop `blockedBy` has a finished-when
 * test, or the If `blockedBy` a condition, that would read or compare what it no longer
 * can.
 */
export type FrameEditBlocked =
	| Blocked
	| { blockedBy: string; reason: "tests" | "condition" };

/**
 * The first frame of `next` that the server's check keeps in `form` and refuses in
 * `next`, as a change to a frame's own values may leave it, then the first loop whose
 * stop test (`findStopTestBreak`), then the first If whose condition
 * (`findIfTestBreak`), breaks in `next`.
 */
export function findFrameEditBreak(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
): FrameEditBlocked | undefined {
	const broken = findBroken(
		form,
		next,
		steps,
		listIds(next).filter((id) => findNode(next, id)?.kind !== "step"),
	);
	if (broken !== undefined) return broken;
	const loop = findStopTestBreak(form, next, steps);
	if (loop !== undefined) return { blockedBy: loop, reason: "tests" };
	const branch = findIfTestBreak(form, next, steps);
	return branch === undefined
		? undefined
		: { blockedBy: branch, reason: "condition" };
}

/**
 * Keeps the node at `place` in `form` reading what it read once a node giving `gives`
 * goes in above it in `next`. A step or a for each that reads by position a value it
 * does not take is pinned to what it read. A loop or an If cannot be pinned, so a change
 * that leaves a frame not around `place` with its first step reading what it does not
 * take, a loop's passes not giving back what it starts from, or an If's branches giving
 * different types, is blocked, unless the server's check already refused that frame; so
 * is one that leaves a step reading, by position or by name, what a frame gives, and not
 * taking it. The frames around `place` are the ones being edited, so the check reports
 * theirs. `original` is as `findBroken` takes it.
 */
export function keepLowerReading(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	gives: WorkflowStepValueType | undefined,
	original: (id: string) => string = (id) => id,
	signatures?: Signatures,
): WorkflowForm | Blocked {
	const lower = listShown(getBlock(form, place.block))[place.index];
	const { type } = findFlowingAt(form, steps, place, signatures);
	const read = nameFlowing(form, place);
	let kept = next;
	switch (lower?.kind) {
		case "step": {
			const wants = findInputParameter(findStep(steps, lower.step));
			if (
				wants !== undefined &&
				readsByPosition(lower, steps) &&
				!isFitting(gives, wants.type) &&
				read !== undefined
			)
				kept = setArgument(next, lower.id, wants.name, read, true);
			break;
		}
		case "call":
			if (
				readsCallByPosition(form, lower) &&
				!isFitting(gives, NETWORK) &&
				read !== undefined
			)
				kept = updateNode(next, lower.id, (node) => ({ ...node, input: read }));
			break;
		case "for_each":
			if (lower.start != null || type === undefined || isFitting(gives, type))
				break;
			if (read === undefined) return { blockedBy: lower.id, reason: "reads" };
			kept = updateNode(next, lower.id, (node) => ({ ...node, start: read }));
			break;
	}
	const reached = listReachedFrames(lower).map((frame) => frame.id);
	const around =
		place.block.owner === null
			? []
			: [place.block.owner, ...listOwners(form, place.block.owner)];
	const frames = [
		...reached,
		...listIds(kept).filter(
			(id) =>
				!reached.includes(id) &&
				!around.includes(id) &&
				findNode(kept, id)?.kind !== "step",
		),
	];
	return (
		findBroken(form, kept, steps, frames, original, signatures) ??
		findFollowerBroken(form, kept, steps, around, original, signatures) ??
		kept
	);
}

/**
 * The form with a new node of `step` at `place`, under an id the form has free. Load
 * reads the workflow's network input, Save writes a new version of the network input its
 * source was loaded from (else none), and a Solve in a loop carries on past
 * an infeasible pass. A step that takes a field of what flows in
 * reads that field of the node above. The node below keeps reading what it read
 * (`keepLowerReading`); `Blocked` names a loop or an If it cannot keep so.
 */
export function insertStep(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	step: WorkflowStepDescription,
	signatures?: Signatures,
): { form: WorkflowForm; id: string } | Blocked {
	const id = buildNodeId(form, step.name, listTakenIds(form, place.block));
	const flowing = findFlowingAt(form, steps, place, signatures);
	const { type } = flowing;
	const defaults = buildDefaults(form, steps, step, place, flowing);
	const read = nameFlowing(form, place);
	const via =
		type === undefined ||
		read === undefined ||
		!("$output" in read) ||
		defaults.input !== undefined
			? undefined
			: matchInput(step, type)?.via;
	const next = insertNode(form, place, {
		kind: "step",
		id,
		step: step.name,
		...(via !== undefined && { input: { ...read, attributes: [via] } }),
		...defaults,
	});
	const kept = keepLowerReading(
		form,
		giveUsualTest(next, place, step, id),
		steps,
		place,
		step.output,
		undefined,
		signatures,
	);
	return "blockedBy" in kept ? kept : { form: kept, id };
}

// A Solve put in the body of a loop whose test is missing or empty becomes what the
// loop tests: it stops once the Solve is feasible, and gives the solved network.
function giveUsualTest(
	form: WorkflowForm,
	place: Place,
	step: WorkflowStepDescription,
	id: string,
): WorkflowForm {
	const loop =
		place.block.owner === null ? undefined : findNode(form, place.block.owner);
	if (step.name !== SOLVE_STEP || loop?.kind !== "loop_until") return form;
	const tests = listFinishedWhen(loop);
	const [first] = tests;
	if (
		tests.length > 1 ||
		(first !== undefined && (first.condition !== null || first.value !== null))
	)
		return form;
	return setFinishedWhen(form, loop.id, 0, {
		condition: { $output: id, attributes: ["is_feasible"] },
		value: { $output: id, attributes: ["network"] },
	});
}

/**
 * The form with a new frame of `kind` at `place`, under an id the form has free. An
 * empty frame gives what flows into it, so the node below reads it as it read the node
 * above (`keepLowerReading`). `clash` names what holds a name the frame needs
 * (`findFrameNameClash`).
 */
export function insertFrame(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	kind: FrameKind,
	signatures?: Signatures,
): { form: WorkflowForm; id: string } | Blocked | { clash: NameClash } {
	const clash = findFrameNameClash(form, kind);
	if (clash !== undefined) return { clash };
	const frame = buildFrameNode(form, kind);
	const { type } = findFlowingAt(form, steps, place, signatures);
	const kept = keepLowerReading(
		form,
		insertNode(form, place, frame),
		steps,
		place,
		type,
		undefined,
		signatures,
	);
	return "blockedBy" in kept ? kept : { form: kept, id: frame.id };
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
		case "call":
			return readsCallByPosition(form, node)
				? updateNode(form, node.id, (held) => ({ ...held, input: read }))
				: form;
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
 * keeps reading as an inserted step's does. A copy is refused where a frame of it breaks
 * that the server's check keeps in the original, with `blockedBy` naming that frame of
 * the original.
 */
export function insertCopy(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	id: string,
	signatures?: Signatures,
): { form: WorkflowForm; id: string } | Blocked | undefined {
	const place = findPlace(form, id);
	const original = findNode(form, id);
	const duplicated = duplicateNode(form, id);
	if (
		place === undefined ||
		original === undefined ||
		duplicated.id === undefined
	)
		return undefined;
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
	const copied = listIds({ ...form, steps: [original], functions: [] });
	const originals = new Map(
		listIds({
			...pinned,
			steps: copy === undefined ? [] : [copy],
			functions: [],
		}).map((held, index) => [held, copied[index] ?? held]),
	);
	const broken = findBroken(
		form,
		pinned,
		steps,
		listReachedFrames(copy).map((frame) => frame.id),
		(held) => originals.get(held) ?? held,
		signatures,
	);
	if (broken !== undefined) return broken;
	const kept = keepLowerReading(
		form,
		pinned,
		steps,
		at,
		findFlowingAt(
			pinned,
			steps,
			{ ...place, index: place.index + 2 },
			signatures,
		).type,
		(held) => originals.get(held) ?? held,
		signatures,
	);
	return "blockedBy" in kept ? kept : { form: kept, id: duplicated.id };
}
