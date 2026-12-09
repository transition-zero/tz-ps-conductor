import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	listOutputReads,
	renameOutputReads,
} from "@/features/workflows/values";

export type Branch = "steps" | "body" | "then" | "otherwise";

/** A list of nodes: the workflow's own, or one of a frame's. */
export interface BlockRef {
	owner: string | null;
	branch: Branch;
}

/** A place in a block, counted over the nodes the canvas draws. */
export interface Place {
	block: BlockRef;
	index: number;
}

export type IdNode = Exclude<WorkflowNode, WorkflowFinishedWhenNode>;

export type FrameKind = "loop_until" | "for_each" | "condition";

/** Every frame the canvas draws. The step browser offers only a `FrameKind`. */
export type DrawnFrameKind = FrameKind | "branches";

const STEP_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

// The form names a condition's first branch `then`, which a lint reads as a thenable.
export const THEN = "then";

export const ROOT: BlockRef = { owner: null, branch: "steps" };

/** A parameter of a workflow's function, typed as a variable is, or `Network`. */
export interface WorkflowFunctionParameter {
	name: string;
	type: string;
	default?: WorkflowValue;
}

/**
 * Steps a workflow defines once and calls from many places. Its steps read its
 * parameters as `{"$param": name}`, and its first step, naming no input, reads the
 * first parameter, as a loop body's first step reads the loop input.
 */
export interface WorkflowFunction {
	id: string;
	name: string;
	parameters: WorkflowFunctionParameter[];
	steps: WorkflowNode[];
	result: WorkflowValue | null;
}

// A function's steps are a block the canvas owns as `fn:<id>`, whichever call shows them.
export const FUNCTION_OWNER = "fn:";

export function readFunctions(form: WorkflowForm): WorkflowFunction[] {
	return (form as { functions?: WorkflowFunction[] }).functions ?? [];
}

/** The form with these functions; one with none carries no `functions` at all. */
export function withFunctions(
	form: WorkflowForm,
	functions: readonly WorkflowFunction[],
): WorkflowForm {
	const { functions: _, ...rest } = form as WorkflowForm & {
		functions?: WorkflowFunction[];
	};
	return functions.length === 0
		? rest
		: ({ ...rest, functions: [...functions] } as WorkflowForm);
}

function changeFunctions(
	form: WorkflowForm,
	change: (held: WorkflowFunction) => WorkflowFunction,
): WorkflowForm {
	const functions = readFunctions(form);
	return functions.length === 0
		? form
		: withFunctions(form, functions.map(change));
}

export function isStepId(id: string): boolean {
	return STEP_ID.test(id);
}

export function hasId(node: WorkflowNode): node is IdNode {
	return node.kind !== "finished_when";
}

/** The nodes the canvas draws in a block: all but a loop's finished-when test. */
export function listShown(nodes: readonly WorkflowNode[]): IdNode[] {
	return nodes.filter(hasId);
}

/** How many steps a frame holds, its inner frames' steps included. */
export function countSteps(node: WorkflowNode): number {
	return listBlocks(node).reduce(
		(total, [, nodes]) =>
			total +
			nodes.reduce(
				(held, inner) => held + (inner.kind === "step" ? 1 : countSteps(inner)),
				0,
			),
		0,
	);
}

export function listBlocks(node: WorkflowNode): [Branch, WorkflowNode[]][] {
	switch (node.kind) {
		case "loop_until":
		case "for_each":
		case "branches":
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

function mapNodes(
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

function walk(
	nodes: readonly WorkflowNode[],
	block: BlockRef,
	visit: (node: WorkflowNode, block: BlockRef, index: number) => void,
) {
	listShown(nodes).forEach((node, index) => {
		visit(node, block, index);
		for (const [branch, inner] of listBlocks(node))
			walk(inner, { owner: node.id, branch }, visit);
	});
}

function walkForm(
	form: WorkflowForm,
	visit: (node: WorkflowNode, block: BlockRef, index: number) => void,
) {
	walk(form.steps, ROOT, visit);
	for (const held of readFunctions(form))
		walk(
			held.steps,
			{ owner: `${FUNCTION_OWNER}${held.id}`, branch: "body" },
			visit,
		);
}

function mapForm(
	form: WorkflowForm,
	change: (node: WorkflowNode) => WorkflowNode,
): WorkflowForm {
	return changeFunctions(
		{ ...form, steps: mapNodes(form.steps, change) },
		(held) => ({ ...held, steps: mapNodes(held.steps, change) }),
	);
}

export function findNode(form: WorkflowForm, id: string): IdNode | undefined {
	let found: IdNode | undefined;
	walkForm(form, (node) => {
		if (hasId(node) && node.id === id) found = node;
	});
	return found;
}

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

/** The ids of every loop, for-each and If in the form. */
export function listFrameIds(form: WorkflowForm): string[] {
	return listIds(form).filter((id) => findNode(form, id)?.kind !== "step");
}

export function findPlace(form: WorkflowForm, id: string): Place | undefined {
	let found: Place | undefined;
	walkForm(form, (node, block, index) => {
		if (hasId(node) && node.id === id) found = { block, index };
	});
	return found;
}

/** Every id of the form, in the order the canvas draws them. */
export function listIds(form: WorkflowForm): string[] {
	const ids: string[] = [];
	walkForm(form, (node) => {
		if (hasId(node)) ids.push(node.id);
	});
	return ids;
}

/**
 * A free step id built from a step name or a word.
 * @example buildNodeId(form, "workflow.update_constraint") // "update-constraint", or "update-constraint-2"
 */
export function buildNodeId(
	form: WorkflowForm,
	base: string,
	taken: ReadonlySet<string> = new Set(listIds(form)),
): string {
	const word = (base.split(".").at(-1) ?? base)
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replace(/^[^a-z]+/, "")
		.replace(/-+$/, "");
	const stem = isStepId(word) ? word : "step";
	if (!taken.has(stem)) return stem;
	for (let count = 2; ; count += 1) {
		const next = `${stem}-${count}`;
		if (!taken.has(next)) return next;
	}
}

export function getBlock(form: WorkflowForm, block: BlockRef): WorkflowNode[] {
	if (block.owner === null) return form.steps;
	if (block.owner.startsWith(FUNCTION_OWNER))
		return (
			readFunctions(form).find(
				(held) => `${FUNCTION_OWNER}${held.id}` === block.owner,
			)?.steps ?? []
		);
	const owner = findNode(form, block.owner);
	if (owner === undefined) return [];
	return (
		listBlocks(owner).find(([branch]) => branch === block.branch)?.[1] ?? []
	);
}

function changeBlock(
	form: WorkflowForm,
	block: BlockRef,
	change: (nodes: WorkflowNode[]) => WorkflowNode[],
): WorkflowForm {
	if (block.owner === null) return { ...form, steps: change(form.steps) };
	if (block.owner.startsWith(FUNCTION_OWNER))
		return changeFunctions(form, (held) =>
			`${FUNCTION_OWNER}${held.id}` === block.owner
				? { ...held, steps: change(held.steps) }
				: held,
		);
	return mapForm(form, (node) =>
		hasId(node) && node.id === block.owner
			? withBlock(node, block.branch, change(getBlockOf(node, block.branch)))
			: node,
	);
}

function getBlockOf(node: WorkflowNode, branch: Branch): WorkflowNode[] {
	return listBlocks(node).find(([held]) => held === branch)?.[1] ?? [];
}

// A loop's finished-when test stays last in its body, whatever moves around it.
// A loop's finished-when test runs where it sits in the body, so it keeps its place
// after the node it followed, whatever moves around it.
function rebuild(
	shown: IdNode[],
	nodes: readonly WorkflowNode[],
): WorkflowNode[] {
	const test = nodes.find((node) => !hasId(node));
	if (test === undefined) return shown;
	const at = nodes.indexOf(test);
	const before = nodes.slice(0, at).filter(hasId).at(-1);
	const anchor =
		before === undefined
			? -1
			: shown.findIndex((node) => node.id === before.id);
	const index =
		anchor === -1 && before !== undefined ? shown.length : anchor + 1;
	return [...shown.slice(0, index), test, ...shown.slice(index)];
}

/** Puts a loop's test right after the last node of the body that it reads. */
function placeTest(
	shown: IdNode[],
	test: WorkflowFinishedWhenNode,
): WorkflowNode[] {
	const reads = new Set([
		...listOutputReads(test.condition),
		...listOutputReads(test.value),
	]);
	const read = shown.map((node, index) => (reads.has(node.id) ? index + 1 : 0));
	const index = Math.max(0, ...read) || shown.length;
	return [...shown.slice(0, index), test, ...shown.slice(index)];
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

export function removeNode(form: WorkflowForm, id: string): WorkflowForm {
	const place = findPlace(form, id);
	if (place === undefined) return form;
	return changeBlock(form, place.block, (nodes) =>
		rebuild(
			listShown(nodes).filter((node) => node.id !== id),
			nodes,
		),
	);
}

export function moveNode(
	form: WorkflowForm,
	id: string,
	delta: -1 | 1,
): WorkflowForm {
	const place = findPlace(form, id);
	if (place === undefined) return form;
	return changeBlock(form, place.block, (nodes) => {
		const shown = listShown(nodes);
		const target = place.index + delta;
		const moving = shown[place.index];
		const other = shown[target];
		if (moving === undefined || other === undefined) return nodes;
		const swapped = [...shown];
		swapped[target] = moving;
		swapped[place.index] = other;
		return rebuild(swapped, nodes);
	});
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

/** Renames a node and points every `$output` that read it at the new id. */
export function renameNode(
	form: WorkflowForm,
	from: string,
	to: string,
): WorkflowForm {
	const renamed = updateNode(form, from, (node) => ({ ...node, id: to }));
	return changeFunctions(
		{ ...renamed, steps: renameOutputReads(renamed.steps, from, to) },
		(held) => ({
			...held,
			steps: renameOutputReads(held.steps, from, to),
			result: renameOutputReads(held.result, from, to),
		}),
	);
}

/** Copies a node, and every node it holds, under new ids, and puts it after the one copied. */
export function duplicateNode(
	form: WorkflowForm,
	id: string,
): { form: WorkflowForm; id: string | undefined } {
	const node = findNode(form, id);
	const place = findPlace(form, id);
	if (node === undefined || place === undefined) return { form, id: undefined };
	return insertCopy(form, node, { ...place, index: place.index + 1 });
}

/** Inserts a copy of a node, and every node it holds, under ids the form has free. */
export function insertCopy(
	form: WorkflowForm,
	node: IdNode,
	place: Place,
): { form: WorkflowForm; id: string | undefined } {
	const taken = new Set(listIds(form));
	const names = new Map<string, string>();
	walk([node], ROOT, (held) => {
		if (!hasId(held)) return;
		const next = buildNodeId(form, held.id, taken);
		taken.add(next);
		names.set(held.id, next);
	});
	let copy = structuredClone(node) as WorkflowNode;
	for (const [from, to] of names) copy = renameOutputReads(copy, from, to);
	const [renamed] = mapNodes([copy], (held) =>
		hasId(held) ? { ...held, id: names.get(held.id) ?? held.id } : held,
	);
	if (renamed === undefined || !hasId(renamed)) return { form, id: undefined };
	return { form: insertNode(form, place, renamed), id: renamed.id };
}

/** Sets a node's `input` or one of its keywords; `undefined` removes it. */
export function setArgument(
	form: WorkflowForm,
	id: string,
	name: string,
	value: WorkflowValue | undefined,
	isInput: boolean,
): WorkflowForm {
	return updateNode(form, id, (node) => {
		if (node.kind !== "step") return node;
		if (isInput) {
			const { input: _, ...rest } = node;
			return value === undefined ? rest : { ...node, input: value };
		}
		const keywords = { ...node.keywords };
		if (value === undefined) delete keywords[name];
		else keywords[name] = value;
		const { keywords: __, ...rest } = node;
		return Object.keys(keywords).length > 0 ? { ...rest, keywords } : rest;
	});
}

export function readFinishedWhen(
	node: WorkflowNode,
): WorkflowFinishedWhenNode | undefined {
	return node.kind === "loop_until"
		? node.body.find(
				(held): held is WorkflowFinishedWhenNode =>
					held.kind === "finished_when",
			)
		: undefined;
}

export function setFinishedWhen(
	form: WorkflowForm,
	loopId: string,
	patch: Partial<Pick<WorkflowFinishedWhenNode, "condition" | "value">>,
): WorkflowForm {
	return updateNode(form, loopId, (node) => {
		if (node.kind !== "loop_until") return node;
		const held = readFinishedWhen(node) ?? {
			kind: "finished_when",
			condition: null,
			value: null,
		};
		return {
			...node,
			body: placeTest(listShown(node.body), { ...held, ...patch }),
		};
	});
}

export function buildFrameNode(form: WorkflowForm, kind: FrameKind): IdNode {
	switch (kind) {
		case "loop_until":
			return {
				kind,
				id: buildNodeId(form, "loop"),
				max_passes: 10,
				on_limit: "stop",
				body: [],
			};
		case "for_each":
			return {
				kind,
				id: buildNodeId(form, "each"),
				// The server takes a reference to a list, such as List years' output.
				items: null,
				body: [],
			};
		case "condition":
			return {
				kind,
				id: buildNodeId(form, "if"),
				condition: null,
				[THEN]: [],
				otherwise: [],
			};
	}
}

/** Puts a node inside a new loop, or in the Then of a new If, that stands where it stood. */
export function wrapIn(
	form: WorkflowForm,
	id: string,
	kind: FrameKind,
): { form: WorkflowForm; id: string | undefined } {
	const node = findNode(form, id);
	const place = findPlace(form, id);
	if (node === undefined || place === undefined) return { form, id: undefined };
	const frame = buildFrameNode(form, kind);
	const wrapped: IdNode =
		frame.kind === "condition"
			? { ...frame, [THEN]: [node] }
			: frame.kind === "loop_until" || frame.kind === "for_each"
				? { ...frame, body: [node] }
				: frame;
	return {
		form: insertNode(removeNode(form, id), place, wrapped),
		id: frame.id,
	};
}

/** Moves a node to a place in any block, other than one inside itself. */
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
		if (hasId(held)) inside.add(held.id);
	});
	if (place.block.owner !== null && inside.has(place.block.owner)) return form;
	const isSameBlock =
		from.block.owner === place.block.owner &&
		from.block.branch === place.block.branch;
	const index =
		isSameBlock && from.index < place.index ? place.index - 1 : place.index;
	return insertNode(removeNode(form, id), { ...place, index }, node);
}
