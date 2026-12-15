import type { WorkflowCallNode } from "@tz-ps-conductor/sdk/generated/model/workflowCallNode";
import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import {
	NETWORK_TYPE,
	RESERVED_IN_FUNCTION,
	STEP_ID,
} from "@/features/workflows/constants";
import {
	listReads,
	readReference,
	renameOutputReads,
} from "@/features/workflows/values";

export type Branch = "steps" | "body" | "then" | "otherwise";

/** A list of nodes: the workflow's own, a function's, or one of a frame's. `function` names the function that holds it. */
export interface BlockRef {
	owner: string | null;
	branch: Branch;
	function?: string;
}

/** A place in a block, counted over the nodes the canvas draws. */
export interface Place {
	block: BlockRef;
	index: number;
}

export type IdNode = Exclude<WorkflowNode, WorkflowFinishedWhenNode>;

export const ROOT: BlockRef = { owner: null, branch: "steps" };

export const functionBlock = (name: string): BlockRef => ({
	function: name,
	owner: null,
	branch: "steps",
});

const readFunctionList = (form: WorkflowForm): readonly WorkflowFunction[] =>
	form.functions ?? [];

// The name of the call's function's first parameter, when it is a `Network`.
const findFirstNetworkName = (
	form: WorkflowForm,
	node: WorkflowCallNode,
): string | undefined => {
	const [first] =
		readFunctionList(form).find((held) => held.name === node.function)
			?.parameters ?? [];
	return first?.type === NETWORK_TYPE ? first.name : undefined;
};

/**
 * The name under which a call gives its function's first `Network` in `arguments`
 * rather than by `input`.
 */
export function findNamedCallInput(
	form: WorkflowForm,
	node: WorkflowCallNode,
): string | undefined {
	const first = findFirstNetworkName(form, node);
	return node.input === undefined &&
		first !== undefined &&
		Object.hasOwn(node.arguments ?? {}, first)
		? first
		: undefined;
}

/** What a call gives its function's first `Network`, by `input` or by name. */
export function readCallInput(
	form: WorkflowForm,
	node: WorkflowCallNode,
): WorkflowValue | undefined {
	const named = findNamedCallInput(form, node);
	return named === undefined ? node.input : node.arguments?.[named];
}

/**
 * Whether the call reads by position what flows in: its function takes a `Network`
 * first, and the call gives it by neither `input` nor its name in `arguments`.
 */
export function readsCallByPosition(
	form: WorkflowForm,
	node: WorkflowCallNode,
): boolean {
	return (
		node.input === undefined &&
		findFirstNetworkName(form, node) !== undefined &&
		findNamedCallInput(form, node) === undefined
	);
}

export function hasId(node: WorkflowNode): node is IdNode {
	return node.kind !== "finished_when";
}

/** The nodes the canvas draws in a block: all but a loop's finished-when test. */
export function listShown(nodes: readonly WorkflowNode[]): IdNode[] {
	return nodes.filter(hasId);
}

export function listBlocks(node: WorkflowNode): [Branch, WorkflowNode[]][] {
	switch (node.kind) {
		case "loop_until":
		case "for_each":
			return [["body", node.body]];
		case "condition":
			return [
				["then", node.then],
				["otherwise", node.otherwise],
			];
		default:
			return [];
	}
}

function walk(
	nodes: readonly WorkflowNode[],
	block: BlockRef,
	visit: (node: IdNode, block: BlockRef, index: number) => void,
) {
	listShown(nodes).forEach((node, index) => {
		visit(node, block, index);
		for (const [branch, inner] of listBlocks(node))
			walk(
				inner,
				{
					owner: node.id,
					branch,
					...(block.function !== undefined && { function: block.function }),
				},
				visit,
			);
	});
}

// The workflow's own nodes first, then each function's.
function walkForm(
	form: WorkflowForm,
	visit: (node: IdNode, block: BlockRef, index: number) => void,
) {
	walk(form.steps, ROOT, visit);
	for (const held of readFunctionList(form))
		walk(held.steps, functionBlock(held.name), visit);
}

export function findNode(form: WorkflowForm, id: string): IdNode | undefined {
	let found: IdNode | undefined;
	walkForm(form, (node) => {
		if (found === undefined && node.id === id) found = node;
	});
	return found;
}

export function findPlace(form: WorkflowForm, id: string): Place | undefined {
	let found: Place | undefined;
	walkForm(form, (node, block, index) => {
		if (found === undefined && node.id === id) found = { block, index };
	});
	return found;
}

export const functionOf = (
	form: WorkflowForm,
	id: string,
): string | undefined => findPlace(form, id)?.block.function;

/** Every node of the form, the workflow's in the order the canvas draws them, then each function's. */
export function listNodes(form: WorkflowForm): IdNode[] {
	const nodes: IdNode[] = [];
	walkForm(form, (node) => {
		nodes.push(node);
	});
	return nodes;
}

export const listIds = (form: WorkflowForm): string[] =>
	listNodes(form).map((node) => node.id);

/** The frames around a node, the innermost first. */
export function listOwners(form: WorkflowForm, id: string): string[] {
	const owners: string[] = [];
	for (
		let owner = findPlace(form, id)?.block.owner;
		owner != null;
		owner = findPlace(form, owner)?.block.owner
	)
		owners.push(owner);
	return owners;
}

/** How many steps a frame holds, its inner frames' steps included. */
export function countSteps(node: WorkflowNode): number {
	return listBlocks(node).reduce(
		(total, [, nodes]) =>
			total +
			listShown(nodes).reduce(
				(held, inner) => held + (inner.kind === "step" ? 1 : countSteps(inner)),
				0,
			),
		0,
	);
}

// Every value of the form a read can sit in: the workflow's nodes, and each function's
// nodes and result.
const listValues = (form: WorkflowForm): unknown[] => [
	form.steps,
	...readFunctionList(form).flatMap((held) => [held.steps, held.result]),
];

export const isStepId = (id: string) => STEP_ID.test(id);

/**
 * The ids a new node may not take: every node's, every id a `$output` still names, and
 * in a function's `block`, the folders a call keeps its own objects in.
 */
export function listTakenIds(
	form: WorkflowForm,
	block?: BlockRef,
): Set<string> {
	const taken = new Set(listIds(form));
	for (const read of listReads(listValues(form)))
		if (read.kind === "output") taken.add(read.step);
	if (block?.function !== undefined)
		for (const id of RESERVED_IN_FUNCTION) taken.add(id);
	return taken;
}

const pythonName = (id: string) => id.replaceAll("-", "_");

export type NameHolder =
	| { kind: "input"; name: string }
	| { kind: "workflow" }
	| { kind: "node"; id: string }
	| { kind: "pass" }
	| { kind: "previous"; loop: string }
	| { kind: "function"; name: string }
	| { kind: "parameter"; name: string; function: string };

export interface NameClash {
	name: string;
	holder: NameHolder;
}

const holdFunctionNames = (
	form: WorkflowForm,
	held: Map<string, NameHolder>,
) => {
	for (const { name, parameters } of readFunctionList(form)) {
		held.set(pythonName(name), { kind: "function", name });
		for (const parameter of parameters)
			held.set(parameter.name, {
				kind: "parameter",
				name: parameter.name,
				function: name,
			});
	}
};

const isLoop = (kind: IdNode["kind"]) =>
	kind === "loop_until" || kind === "for_each";

function listGeneratedNames(id: string, kind: IdNode["kind"]): string[] {
	const name = pythonName(id);
	return isLoop(kind) ? [`${name}_output`, `${name}_pass`] : [`${name}_output`];
}

// Each step a loop's finished-when tests read from the pass before, with the field read.
function listPreviousReads(
	value: unknown,
): { step: string; attributes: string[] }[] {
	if (Array.isArray(value)) return value.flatMap(listPreviousReads);
	if (typeof value !== "object" || value === null) return [];
	if ("$previous" in value) {
		const read = readReference(value.$previous);
		return read?.kind === "output" ? [read] : [];
	}
	return Object.values(value).flatMap(listPreviousReads);
}

/** The id of the node the generated module gives `name`, a Python name, for its output or its pass. */
export const findNodeGenerating = (
	form: WorkflowForm,
	name: string,
): string | undefined =>
	listNodes(form).find((node) =>
		listGeneratedNames(node.id, node.kind).includes(name),
	)?.id;

const previousName = (step: string, attributes: readonly string[]) =>
	[`previous_${pythonName(step)}`, ...attributes].join("_");

const listIntroducedNames = (
	id: string,
	kind: IdNode["kind"],
	previous: readonly (readonly string[])[],
) => [
	...listGeneratedNames(id, kind),
	...previous.map((attributes) => previousName(id, attributes)),
];

/**
 * The name the generated module would give a node `id` of `kind` that something else
 * already holds, as the server's `validate_module_names` rules. `self` is the node being
 * renamed: its own names do not count, and a loop test's read of it takes `id`.
 * `previous` lists the fields a loop test not yet in the form reads of `id` from the
 * pass before.
 */
export function findNameClash(
	form: WorkflowForm,
	id: string,
	kind: IdNode["kind"],
	self?: string,
	previous: readonly (readonly string[])[] = [],
): NameClash | undefined {
	const held = new Map<string, NameHolder>();
	held.set(pythonName(form.name), { kind: "workflow" });
	for (const variable of form.variables)
		held.set(variable.name, { kind: "input", name: variable.name });
	holdFunctionNames(form, held);
	let hasLoopUntil = kind === "loop_until";
	const introduced = listIntroducedNames(id, kind, previous);
	walkForm(form, (node) => {
		if (node.kind === "loop_until") {
			hasLoopUntil = true;
			for (const read of listPreviousReads(listFinishedWhen(node))) {
				const name = previousName(
					read.step === self ? id : read.step,
					read.attributes,
				);
				if (read.step === self) introduced.push(name);
				else held.set(name, { kind: "previous", loop: node.id });
			}
		}
		if (node.id === self) return;
		for (const name of listGeneratedNames(node.id, node.kind))
			held.set(name, { kind: "node", id: node.id });
	});
	if (hasLoopUntil) held.set("current_pass", { kind: "pass" });
	for (const name of introduced) {
		const holder = held.get(name);
		if (holder !== undefined) return { name, holder };
	}
	return undefined;
}

/**
 * A free node id built from a step name or an id, past any number it ends in. Free means
 * no node holds it, no `$output` names it, and the generated module has its names free,
 * `previous` as `findNameClash` takes it, and none of them is in `reserved`: the names
 * the other new nodes of one change already take.
 * @example buildNodeId(form, "workflow.update_component") // "update-component", or "update-component-2"
 */
export function buildNodeId(
	form: WorkflowForm,
	base: string,
	taken: ReadonlySet<string> = listTakenIds(form),
	kind: IdNode["kind"] = "step",
	previous: readonly (readonly string[])[] = [],
	reserved: ReadonlySet<string> = new Set(),
): string {
	const word = (base.split(".").at(-1) ?? base)
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replace(/^[^a-z]+/, "")
		.replace(/-+$/, "")
		.replace(/-\d+$/, "");
	const stem = isStepId(word) ? word : "step";
	const isFree = (id: string) =>
		!taken.has(id) &&
		!listIntroducedNames(id, kind, previous).some((name) =>
			reserved.has(name),
		) &&
		findNameClash(form, id, kind, undefined, previous) === undefined;
	if (isFree(stem)) return stem;
	for (let count = 2; ; count += 1) {
		const next = `${stem}-${count}`;
		if (isFree(next)) return next;
	}
}

// The names the generated module gives every frame of a kind, whatever its id: its
// body's parameters and the functions it imports.
const FRAME_NAMES: Record<IdNode["kind"], readonly string[]> = {
	step: [],
	loop_until: [
		"loop_input",
		"current_pass",
		"loop_until",
		"Finished",
		"NextPass",
	],
	for_each: ["loop_input", "loop_item", "for_each"],
	condition: [],
	call: ["run_function"],
};

/**
 * The name a new frame of `kind` needs, whatever its id, that the workflow, an input, a
 * function's parameter or a node's own names already hold, as the server's
 * `validate_module_names` rules. A name a frame of the form already needs is not new, so
 * it does not count.
 */
export function findFrameNameClash(
	form: WorkflowForm,
	kind: IdNode["kind"],
): NameClash | undefined {
	const needed = new Set<string>();
	const held = new Map<string, NameHolder>([
		[pythonName(form.name), { kind: "workflow" }],
	]);
	for (const variable of form.variables)
		held.set(variable.name, { kind: "input", name: variable.name });
	holdFunctionNames(form, held);
	walkForm(form, (node) => {
		for (const name of FRAME_NAMES[node.kind]) needed.add(name);
		for (const name of listGeneratedNames(node.id, node.kind))
			held.set(name, { kind: "node", id: node.id });
	});
	for (const name of FRAME_NAMES[kind]) {
		const holder = held.get(name);
		if (holder !== undefined && !needed.has(name)) return { name, holder };
	}
	return undefined;
}

/** A loop's finished-when tests, in the order a pass runs them. */
export function listFinishedWhen(
	node: WorkflowLoopUntilNode,
): WorkflowFinishedWhenNode[] {
	return node.body.filter(
		(held): held is WorkflowFinishedWhenNode => held.kind === "finished_when",
	);
}

// Biome reads a `then` key as a thenable; the form names a condition's first branch so.
const THEN = "then";

function withBlock(
	node: WorkflowNode,
	branch: Branch,
	nodes: WorkflowNode[],
): WorkflowNode {
	if (
		branch === "body" &&
		(node.kind === "loop_until" || node.kind === "for_each")
	)
		return { ...node, body: nodes };
	if (branch === "then" && node.kind === "condition")
		return { ...node, [THEN]: nodes };
	if (branch === "otherwise" && node.kind === "condition")
		return { ...node, otherwise: nodes };
	return node;
}

export function mapNodes(
	nodes: readonly WorkflowNode[],
	change: (node: WorkflowNode) => WorkflowNode,
): WorkflowNode[] {
	return nodes.map((node) => {
		let changed = change(node);
		for (const [branch, inner] of listBlocks(changed))
			changed = withBlock(changed, branch, mapNodes(inner, change));
		return changed;
	});
}

const mapForm = (
	form: WorkflowForm,
	change: (node: WorkflowNode) => WorkflowNode,
): WorkflowForm => ({
	...form,
	steps: mapNodes(form.steps, change),
	...(form.functions !== undefined && {
		functions: form.functions.map((held) => ({
			...held,
			steps: mapNodes(held.steps, change),
		})),
	}),
});

// The form with the steps of the function `name` changed; the same form when it has none.
function changeFunctionSteps(
	form: WorkflowForm,
	name: string,
	change: (nodes: WorkflowNode[]) => WorkflowNode[],
): WorkflowForm {
	if (form.functions === undefined) return form;
	return {
		...form,
		functions: form.functions.map((held) =>
			held.name === name ? { ...held, steps: change(held.steps) } : held,
		),
	};
}

export function updateNode(
	form: WorkflowForm,
	id: string,
	change: (node: IdNode) => WorkflowNode,
): WorkflowForm {
	return mapForm(form, (node) =>
		hasId(node) && node.id === id ? change(node) : node,
	);
}

export function getBlock(form: WorkflowForm, block: BlockRef): WorkflowNode[] {
	if (block.owner === null)
		return block.function === undefined
			? form.steps
			: (readFunctionList(form).find((held) => held.name === block.function)
					?.steps ?? []);
	const owner = findNode(form, block.owner);
	return owner === undefined
		? []
		: (listBlocks(owner).find(([branch]) => branch === block.branch)?.[1] ??
				[]);
}

function changeBlock(
	form: WorkflowForm,
	block: BlockRef,
	change: (nodes: WorkflowNode[]) => WorkflowNode[],
): WorkflowForm {
	if (block.owner === null)
		return block.function === undefined
			? { ...form, steps: change(form.steps) }
			: changeFunctionSteps(form, block.function, change);
	return updateNode(form, block.owner, (node) =>
		withBlock(node, block.branch, change(getBlock(form, block))),
	);
}

// A loop's finished-when test runs where it sits in the body, so it keeps its place
// after the node it followed, whatever moves around it. When that node has left the
// body, it follows the nearest node before it that is still there, else it goes first.
function rebuild(
	shown: IdNode[],
	nodes: readonly WorkflowNode[],
): WorkflowNode[] {
	let rebuilt: WorkflowNode[] = shown;
	nodes.forEach((test, at) => {
		if (hasId(test)) return;
		const anchor =
			nodes
				.slice(0, at)
				.filter(hasId)
				.reverse()
				.map((before) =>
					rebuilt.findIndex((node) => hasId(node) && node.id === before.id),
				)
				.find((index) => index !== -1) ?? -1;
		let index = anchor + 1;
		while (rebuilt[index]?.kind === "finished_when") index += 1;
		rebuilt = [...rebuilt.slice(0, index), test, ...rebuilt.slice(index)];
	});
	return rebuilt;
}

export function insertNode(
	form: WorkflowForm,
	place: Place,
	node: IdNode,
): WorkflowForm {
	return changeBlock(form, place.block, (nodes) => {
		const shown = listShown(nodes);
		const at = Math.max(0, Math.min(place.index, shown.length));
		return rebuild([...shown.slice(0, at), node, ...shown.slice(at)], nodes);
	});
}

/** Takes a node out and leaves every read of it as it was, as a move does. */
export function takeOut(form: WorkflowForm, id: string): WorkflowForm {
	const place = findPlace(form, id);
	if (place === undefined) return form;
	return changeBlock(form, place.block, (nodes) =>
		rebuild(
			listShown(nodes).filter((node) => node.id !== id),
			nodes,
		),
	);
}

/** Puts `nodes` in place of the node `id`; a loop's test that followed it follows the last of them. */
export function replaceNode(
	form: WorkflowForm,
	id: string,
	nodes: readonly IdNode[],
): WorkflowForm {
	const place = findPlace(form, id);
	if (place === undefined) return form;
	return changeBlock(form, place.block, (held) =>
		held.flatMap((node): WorkflowNode[] =>
			hasId(node) && node.id === id ? [...nodes] : [node],
		),
	);
}

/**
 * Moves a node to a place in any block but one inside itself. `place.index` is counted
 * before the node is taken out.
 */
export function moveTo(
	form: WorkflowForm,
	id: string,
	place: Place,
): WorkflowForm {
	const node = findNode(form, id);
	const from = findPlace(form, id);
	if (node === undefined || from === undefined) return form;
	const inside = new Set<string>();
	walk([node], ROOT, (held) => {
		inside.add(held.id);
	});
	if (place.block.owner !== null && inside.has(place.block.owner)) return form;
	if (place.block.function !== from.block.function) return form;
	const isSameBlock =
		from.block.owner === place.block.owner &&
		from.block.branch === place.block.branch &&
		from.block.function === place.block.function;
	if (
		isSameBlock &&
		(place.index === from.index || place.index === from.index + 1)
	)
		return form;
	if (!isSameBlock) return insertNode(takeOut(form, id), place, node);
	const index = from.index < place.index ? place.index - 1 : place.index;
	return changeBlock(form, place.block, (nodes) => {
		const others = listShown(nodes).filter((held) => held.id !== id);
		return rebuild(
			[...others.slice(0, index), node, ...others.slice(index)],
			nodes,
		);
	});
}

/** Where a node dropped on a gap goes: after the node `after`, or first when null. */
export interface Gap {
	block: BlockRef;
	after: string | null;
}

/** The place a gap stands for in `form`; undefined once its block or its node above is gone. */
export function resolveGap(form: WorkflowForm, gap: Gap): Place | undefined {
	const { owner, branch } = gap.block;
	if (
		gap.block.function !== undefined &&
		!readFunctionList(form).some((held) => held.name === gap.block.function)
	)
		return undefined;
	if (owner !== null) {
		const frame = findNode(form, owner);
		if (
			frame === undefined ||
			!listBlocks(frame).some(([held]) => held === branch) ||
			functionOf(form, owner) !== gap.block.function
		)
			return undefined;
	}
	if (gap.after === null) return { block: gap.block, index: 0 };
	const index = listShown(getBlock(form, gap.block)).findIndex(
		(node) => node.id === gap.after,
	);
	return index === -1 ? undefined : { block: gap.block, index: index + 1 };
}

/**
 * The next gap up or down from the node `id`, in the order the canvas draws them, as
 * Move up and Move down take it: past a step beside it, into the nearest block of a
 * frame beside it, across to an If's other branch, or out of its block past its frame.
 * Undefined at the ends of the workflow and of a function, whose edge no move crosses.
 */
export function findMoveGap(
	form: WorkflowForm,
	id: string,
	delta: -1 | 1,
): Gap | undefined {
	const place = findPlace(form, id);
	if (place === undefined) return undefined;
	const { block, index } = place;
	const shown = listShown(getBlock(form, block));
	const beside = shown[index + delta];
	if (beside !== undefined) {
		const blocks = listBlocks(beside);
		const inner = delta === -1 ? blocks.at(-1) : blocks[0];
		if (inner === undefined)
			return {
				block,
				after: delta === -1 ? (shown[index - 2]?.id ?? null) : beside.id,
			};
		const [branch, nodes] = inner;
		return {
			block: { ...block, owner: beside.id, branch },
			after: delta === -1 ? (listShown(nodes).at(-1)?.id ?? null) : null,
		};
	}
	if (block.owner === null) return undefined;
	const frame = findNode(form, block.owner);
	const branches = frame === undefined ? [] : listBlocks(frame);
	const across =
		branches[branches.findIndex(([branch]) => branch === block.branch) + delta];
	if (across !== undefined) {
		const [branch, nodes] = across;
		return {
			block: { ...block, branch },
			after: delta === -1 ? (listShown(nodes).at(-1)?.id ?? null) : null,
		};
	}
	const outer = findPlace(form, block.owner);
	if (outer === undefined) return undefined;
	return {
		block: outer.block,
		after:
			delta === -1
				? (listShown(getBlock(form, outer.block))[outer.index - 1]?.id ?? null)
				: block.owner,
	};
}

/** The form with the node `id` moved to `gap`; the same form when that moves nothing. */
export function moveToGap(
	form: WorkflowForm,
	id: string,
	gap: Gap,
): WorkflowForm {
	const place = resolveGap(form, gap);
	return place === undefined ? form : moveTo(form, id, place);
}

/** Renames a node and points every `$output` that read it at the new id. */
export function renameNode(
	form: WorkflowForm,
	from: string,
	to: string,
): WorkflowForm {
	const renamed = updateNode(form, from, (node) => ({ ...node, id: to }));
	return {
		...renamed,
		steps: renameOutputReads(renamed.steps, from, to),
		...(renamed.functions !== undefined && {
			functions: renamed.functions.map((held) => ({
				...held,
				steps: renameOutputReads(held.steps, from, to),
				result: renameOutputReads(held.result, from, to),
			})),
		}),
	};
}

/**
 * Copies a node, and every node it holds, under ids the form has free, with the reads
 * inside the copy pointed at the copy's own nodes, and puts it after the one copied.
 */
export function duplicateNode(
	form: WorkflowForm,
	id: string,
): { form: WorkflowForm; id: string | undefined } {
	const node = findNode(form, id);
	const place = findPlace(form, id);
	if (node === undefined || place === undefined) return { form, id: undefined };
	const taken = listTakenIds(form, place.block);
	const previous = new Map<string, string[][]>();
	walk([node], ROOT, (held) => {
		if (held.kind !== "loop_until") return;
		for (const read of listPreviousReads(listFinishedWhen(held)))
			previous.set(read.step, [
				...(previous.get(read.step) ?? []),
				read.attributes,
			]);
	});
	const names = new Map<string, string>();
	const reserved = new Set<string>();
	walk([node], ROOT, (held) => {
		const reads = previous.get(held.id) ?? [];
		const next = buildNodeId(form, held.id, taken, held.kind, reads, reserved);
		taken.add(next);
		for (const name of listIntroducedNames(next, held.kind, reads))
			reserved.add(name);
		names.set(held.id, next);
	});
	let copy: WorkflowNode = structuredClone(node);
	for (const [old, next] of names) copy = renameOutputReads(copy, old, next);
	const [renamed] = mapNodes([copy], (held) =>
		hasId(held) ? { ...held, id: names.get(held.id) ?? held.id } : held,
	);
	if (renamed === undefined || !hasId(renamed)) return { form, id: undefined };
	return {
		form: insertNode(form, { ...place, index: place.index + 1 }, renamed),
		id: renamed.id,
	};
}

export type FrameKind = "loop_until" | "for_each" | "condition";

export type FrameField =
	| "max_passes"
	| "on_limit"
	| "items"
	| "start"
	| "condition";

const FRAME_STEMS: Record<FrameKind, string> = {
	loop_until: "loop",
	for_each: "each",
	condition: "branch",
};

export function buildFrameNode(form: WorkflowForm, kind: FrameKind): IdNode {
	const id = buildNodeId(form, FRAME_STEMS[kind], undefined, kind);
	switch (kind) {
		case "loop_until":
			return { kind, id, max_passes: 10, on_limit: "stop", body: [] };
		case "for_each":
			return { kind, id, items: null, body: [] };
		case "condition":
			return { kind, id, condition: null, [THEN]: [], otherwise: [] };
	}
}

/** Sets a frame's header value. An undefined `start` removes it; a field the frame lacks changes nothing. */
export function setFrameField(
	form: WorkflowForm,
	id: string,
	field: FrameField,
	value: WorkflowValue | undefined,
): WorkflowForm {
	return updateNode(form, id, (node) => {
		if (node.kind === "loop_until") {
			if (field === "max_passes") return { ...node, max_passes: value ?? null };
			if (field === "on_limit" && (value === "stop" || value === "continue"))
				return { ...node, on_limit: value };
		}
		if (node.kind === "for_each") {
			if (field === "items") return { ...node, items: value ?? null };
			if (field === "start") {
				const { start: _, ...rest } = node;
				return value === undefined ? rest : { ...rest, start: value };
			}
		}
		if (node.kind === "condition" && field === "condition")
			return { ...node, condition: value ?? null };
		return node;
	});
}

interface PlacedTest {
	test: WorkflowFinishedWhenNode;
	// How many of the body's shown nodes run before it.
	after: number;
}

function readTests(body: readonly WorkflowNode[]): PlacedTest[] {
	let after = 0;
	const tests: PlacedTest[] = [];
	for (const node of body) {
		if (hasId(node)) after += 1;
		else tests.push({ test: node, after });
	}
	return tests;
}

function writeTests(
	shown: readonly IdNode[],
	tests: readonly PlacedTest[],
): WorkflowNode[] {
	const at = (index: number) =>
		tests.filter((each) => each.after === index).map((each) => each.test);
	return [
		...shown.flatMap((node, index) => [...at(index), node]),
		...tests
			.filter((each) => each.after >= shown.length)
			.map((each) => each.test),
	];
}

const EMPTY_TEST: WorkflowFinishedWhenNode = {
	kind: "finished_when",
	condition: null,
	value: null,
};

/**
 * Changes a loop's `index`th test, and moves it down to right after the last node of the
 * body it reads, where that node runs after it; an edit never moves a test up. The tests
 * keep their order, so a later one moves down with it. `index` one past the last test
 * adds one.
 */
export function setFinishedWhen(
	form: WorkflowForm,
	loopId: string,
	index: number,
	patch: Partial<Pick<WorkflowFinishedWhenNode, "condition" | "value">>,
): WorkflowForm {
	return updateNode(form, loopId, (node) => {
		if (node.kind !== "loop_until") return node;
		const shown = listShown(node.body);
		const tests = readTests(node.body);
		if (index > tests.length) return node;
		const held = tests[index] ?? { test: EMPTY_TEST, after: shown.length };
		const test = { ...held.test, ...patch };
		const reads = new Set(
			listReads([test.condition, test.value]).flatMap((read) =>
				read.kind === "output" ? [read.step] : [],
			),
		);
		const last = shown.reduce(
			(found, held, at) => (reads.has(held.id) ? at : found),
			-1,
		);
		let floor = 0;
		const placed = [
			...tests.slice(0, index),
			held,
			...tests.slice(index + 1),
		].map((each, at) => {
			const after = at === index ? Math.max(held.after, last + 1) : each.after;
			floor = Math.max(after, floor);
			return { test: at === index ? test : each.test, after: floor };
		});
		return { ...node, body: writeTests(shown, placed) };
	});
}

/** Adds a test with nothing in it at the end of a loop's body. */
export function addFinishedWhen(
	form: WorkflowForm,
	loopId: string,
): WorkflowForm {
	return updateNode(form, loopId, (node) =>
		node.kind === "loop_until"
			? { ...node, body: [...node.body, EMPTY_TEST] }
			: node,
	);
}

/** Removes a loop's `index`th test; a loop's only test stays. */
export function removeFinishedWhen(
	form: WorkflowForm,
	loopId: string,
	index: number,
): WorkflowForm {
	return updateNode(form, loopId, (node) => {
		if (node.kind !== "loop_until") return node;
		const tests = readTests(node.body);
		if (tests.length <= 1 || index >= tests.length) return node;
		return {
			...node,
			body: writeTests(
				listShown(node.body),
				tests.filter((_, at) => at !== index),
			),
		};
	});
}

export const SAVE_STEP = "workflow.save";

/** The two ways a Save step names where it writes; the server takes exactly one. */
export const SAVE_TARGETS: readonly string[] = [
	"as_new_version_of",
	"as_new_network",
];

/**
 * Sets a step's input or one of its keywords; undefined removes it. A variadic first
 * parameter, which the form holds under its name in `keywords`, stays there. Setting a
 * Save step's target removes the other.
 */
export function setArgument(
	form: WorkflowForm,
	id: string,
	name: string,
	value: WorkflowValue | undefined,
	isInput: boolean,
): WorkflowForm {
	return updateNode(form, id, (node) => {
		if (node.kind !== "step") return node;
		const isHeldByName =
			isInput &&
			node.input === undefined &&
			node.keywords?.[name] !== undefined;
		if (isInput && !isHeldByName) {
			const { input: _, keywords: held, ...rest } = node;
			const { [name]: __, ...others } = held ?? {};
			const withKeywords =
				Object.keys(others).length > 0 ? { ...rest, keywords: others } : rest;
			return value === undefined
				? withKeywords
				: { ...withKeywords, input: value };
		}
		const keywords = { ...node.keywords };
		if (value === undefined) delete keywords[name];
		else keywords[name] = value;
		if (node.step === SAVE_STEP && SAVE_TARGETS.includes(name) && value != null)
			for (const other of SAVE_TARGETS)
				if (other !== name) delete keywords[other];
		const { keywords: __, ...rest } = node;
		return Object.keys(keywords).length > 0 ? { ...rest, keywords } : rest;
	});
}

export type StepRemoval = { form: WorkflowForm } | { blockedBy: string };

/**
 * Whether `node` reads what flows into it. A condition hands what flows in to the first
 * node of each branch, and an empty branch gives it on.
 */
export function readsPreviousIn(
	form: WorkflowForm,
	node: WorkflowNode,
	readsPrevious: (node: WorkflowStepNode) => boolean,
): boolean {
	switch (node.kind) {
		case "step":
			return node.input === undefined && readsPrevious(node);
		case "call":
			return readsCallByPosition(form, node);
		case "for_each":
			return node.start == null;
		case "condition":
			return [node.then, node.otherwise].some((branch) => {
				const [first] = branch;
				return (
					first === undefined || readsPreviousIn(form, first, readsPrevious)
				);
			});
		default:
			return true;
	}
}

/**
 * The form without the node `id` and everything it holds. The node after it that read it by naming no input,
 * a step for which `readsPrevious` holds, a for each with no start, or a call of a
 * function that takes a network first, now names it, so
 * the read is shown as needing a source rather than moving to the node before. A loop
 * after it, or a condition with a branch that reads it, reads it with no value to name
 * it in, so the step stays and `blockedBy` names that node.
 */
export function removeNode(
	form: WorkflowForm,
	id: string,
	readsPrevious: (node: WorkflowStepNode) => boolean,
): StepRemoval {
	let blockedBy: string | undefined;
	const named = { $output: id };
	const without = (nodes: readonly WorkflowNode[]): WorkflowNode[] => {
		const at = nodes.findIndex((node) => hasId(node) && node.id === id);
		const inner = nodes.map((node): WorkflowNode => {
			switch (node.kind) {
				case "loop_until":
				case "for_each":
					return { ...node, body: without(node.body) };
				case "condition":
					return {
						...node,
						[THEN]: without(node.then),
						otherwise: without(node.otherwise),
					};
				default:
					return node;
			}
		});
		if (at === -1) return inner;
		const next = nodes.findIndex((node, index) => index > at && hasId(node));
		const reader = inner[next];
		if (reader !== undefined) {
			if (reader.kind === "step" && reader.input === undefined) {
				if (readsPrevious(reader)) inner[next] = { ...reader, input: named };
			} else if (reader.kind === "call") {
				if (readsCallByPosition(form, reader))
					inner[next] = { ...reader, input: named };
			} else if (reader.kind === "for_each" && reader.start == null)
				inner[next] = { ...reader, start: named };
			else if (
				reader.kind === "loop_until" ||
				(reader.kind === "condition" &&
					readsPreviousIn(form, reader, readsPrevious))
			)
				blockedBy = reader.id;
		}
		return inner.filter((_, index) => index !== at);
	};
	const steps = without(form.steps);
	const functions = form.functions?.map((held) => ({
		...held,
		steps: without(held.steps),
	}));
	return blockedBy === undefined
		? {
				form: {
					...form,
					steps,
					...(functions !== undefined && { functions }),
				},
			}
		: { blockedBy };
}

export function setVariables(
	form: WorkflowForm,
	change: (variables: WorkflowVariable[]) => WorkflowVariable[],
): WorkflowForm {
	return { ...form, variables: change(form.variables) };
}

/**
 * The form with each input's default replaced by the value a run started with. A network's
 * pinned version is left out, as a default names none.
 */
export function withRunValues(
	form: WorkflowForm,
	values: Readonly<Record<string, unknown>>,
): WorkflowForm {
	return setVariables(form, (variables) =>
		variables.map((variable) => {
			if (!Object.hasOwn(values, variable.name)) return variable;
			const value = values[variable.name];
			if (
				variable.type === "NetworkRef" &&
				typeof value === "object" &&
				value !== null &&
				"project" in value &&
				"name" in value
			)
				return {
					...variable,
					default: {
						project: value.project,
						name: value.name,
					} as WorkflowValue,
				};
			return { ...variable, default: value as WorkflowValue };
		}),
	);
}

/** An explicit `default: null` is a default of None, not a missing default. */
export const hasDefault = (variable: WorkflowVariable) =>
	Object.hasOwn(variable, "default");

/**
 * The inputs with every one that has no default before every one that has, each part in
 * its own order, as the server requires.
 */
export const withRequiredFirst = (
	variables: readonly WorkflowVariable[],
): WorkflowVariable[] => [
	...variables.filter((variable) => !hasDefault(variable)),
	...variables.filter(hasDefault),
];

function renameVarReads<T>(value: T, from: string, to: string): T {
	if (Array.isArray(value))
		return value.map((item) => renameVarReads(item, from, to)) as T;
	if (typeof value !== "object" || value === null) return value;
	const read = readReference(value);
	if (read?.kind === "var")
		return (read.name === from ? { $var: to } : value) as T;
	return Object.fromEntries(
		Object.entries(value).map(([key, field]) => [
			key,
			renameVarReads(field, from, to),
		]),
	) as T;
}

/** Renames an input and points every `$var` that read it at the new name. */
export function renameVariable(
	form: WorkflowForm,
	from: string,
	to: string,
): WorkflowForm {
	return {
		...form,
		variables: form.variables.map((variable) =>
			variable.name === from ? { ...variable, name: to } : variable,
		),
		steps: renameVarReads(form.steps, from, to),
	};
}

/**
 * Renames a step's keyword where it stands, keeping the order of the others. Changes
 * nothing when `to` is one of `reserved` or a keyword the step holds already.
 */
export function renameKeyword(
	form: WorkflowForm,
	id: string,
	from: string,
	to: string,
	reserved: Iterable<string> = [],
): WorkflowForm {
	return updateNode(form, id, (node) =>
		node.kind !== "step" ||
		node.keywords === undefined ||
		Object.hasOwn(node.keywords, to) ||
		[...reserved].includes(to)
			? node
			: {
					...node,
					keywords: Object.fromEntries(
						Object.entries(node.keywords).map(([name, value]) => [
							name === from ? to : name,
							value,
						]),
					),
				},
	);
}
