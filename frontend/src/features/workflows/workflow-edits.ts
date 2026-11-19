import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";

// A step id, as decision 20 of #956 spells it.
const STEP_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

const DEFAULT_PASSES = 10;

export function isStepId(id: string): boolean {
	return STEP_ID.test(id);
}

// `workflow.update_component` becomes `update-component`.
export function buildStepId(form: WorkflowForm, stepName: string): string {
	const base = toStepId(stepName.split(".").at(-1) ?? stepName);
	const taken = listIds(form.steps);
	if (!taken.has(base)) {
		return base;
	}
	for (let count = 2; ; count += 1) {
		const next = `${base}-${count}`;
		if (!taken.has(next)) {
			return next;
		}
	}
}

export function listIds(nodes: readonly WorkflowNode[]): Set<string> {
	const taken = new Set<string>();
	for (const node of nodes) {
		if (node.kind !== "finished_when") {
			taken.add(node.id);
		}
		for (const held of listIds(listBlocks(node))) {
			taken.add(held);
		}
	}
	return taken;
}

/** The nodes a node holds: a loop's body, or a condition's two branches. */
function listBlocks(node: WorkflowNode): WorkflowNode[] {
	if (node.kind === "loop_until") {
		return [...node.body];
	}
	return node.kind === "condition" ? [...node.then, ...node.otherwise] : [];
}

export function findNode(
	nodes: readonly WorkflowNode[],
	id: string,
): WorkflowNode | undefined {
	for (const node of nodes) {
		if (node.kind !== "finished_when" && node.id === id) {
			return node;
		}
		if (node.kind === "loop_until") {
			const inside = findNode(node.body, id);
			if (inside !== undefined) {
				return inside;
			}
		}
	}
	return undefined;
}

export function buildStepNode(
	form: WorkflowForm,
	stepName: string,
): WorkflowStepNode {
	return { kind: "step", id: buildStepId(form, stepName), step: stepName };
}

export function buildLoopNode(form: WorkflowForm): WorkflowLoopUntilNode {
	return {
		kind: "loop_until",
		id: buildStepId(form, "loop"),
		max_passes: DEFAULT_PASSES,
		on_limit: "stop",
		body: [],
	};
}

/** Adds the node after `afterId`, in the block that holds it, or at the end of a loop when
 * `afterId` names the loop itself. With no `afterId` it goes at the end of the workflow. */
export function addNode(
	form: WorkflowForm,
	node: WorkflowNode,
	afterId?: string,
): WorkflowForm {
	// A graph draws nodes the form does not hold, such as a loop's input, and one of those
	// can be selected. It is no anchor, so the node goes at the end.
	if (afterId === undefined || findNode(form.steps, afterId) === undefined) {
		return { ...form, steps: [...form.steps, node] };
	}
	return { ...form, steps: addToBlock(form.steps, node, afterId) };
}

/** The nodes of one block, in the order the graph now draws them. The dropped node joins
 * that block, leaving whichever block held it, so a drag out of a loop takes the step out
 * of the loop. A node the order does not name keeps its place, and a loop's finished-when
 * test stays last. */
export function orderNodes(
	form: WorkflowForm,
	parentId: string | undefined,
	orderedIds: readonly string[],
): WorkflowForm {
	const moved = orderedIds
		.filter((id) => !holdsBlock(form, parentId, id))
		.map((id) => findNode(form.steps, id))
		.filter((node) => node !== undefined && node.kind !== "finished_when");
	const kept =
		moved.length === 0 ? form.steps : rebuild(form.steps, moved, parentId);
	return {
		...form,
		steps:
			parentId === undefined
				? orderBlock(kept, orderedIds)
				: orderInside(kept, parentId, orderedIds),
	};
}

/** The block that holds the node already, so a node that only moved inside its own block
 * is not taken out and put back. */
function holdsBlock(
	form: WorkflowForm,
	parentId: string | undefined,
	id: string,
): boolean {
	const block =
		parentId === undefined ? form.steps : findBody(form.steps, parentId);
	return block.some((node) => node.kind !== "finished_when" && node.id === id);
}

function findBody(
	nodes: readonly WorkflowNode[],
	parentId: string,
): readonly WorkflowNode[] {
	for (const node of nodes) {
		if (node.kind !== "loop_until") {
			continue;
		}
		if (node.id === parentId) {
			return node.body;
		}
		const held = findBody(node.body, parentId);
		if (held.length > 0) {
			return held;
		}
	}
	return [];
}

/** Every moved node out of the block that held it, then back into the one the drop
 * names. The order that follows puts each where the graph drew it. */
function rebuild(
	nodes: readonly WorkflowNode[],
	moved: readonly WorkflowNode[],
	parentId: string | undefined,
): WorkflowNode[] {
	let held = nodes;
	for (const node of moved) {
		if (node.kind !== "finished_when") {
			held = removeFromBlock(held, node.id);
		}
	}
	return parentId === undefined
		? [...held, ...moved]
		: addToBody(held, parentId, moved);
}

function addToBody(
	nodes: readonly WorkflowNode[],
	parentId: string,
	moved: readonly WorkflowNode[],
): WorkflowNode[] {
	return nodes.map((node) => {
		if (node.kind !== "loop_until") {
			return node;
		}
		return node.id === parentId
			? { ...node, body: [...node.body, ...moved] }
			: { ...node, body: addToBody(node.body, parentId, moved) };
	});
}

function orderBlock(
	nodes: readonly WorkflowNode[],
	orderedIds: readonly string[],
): WorkflowNode[] {
	const rank = new Map(orderedIds.map((id, at) => [id, at]));
	const held = nodes.map((node, at) => ({ node, at }));
	held.sort((left, right) => rankOf(rank, left) - rankOf(rank, right));
	const moved = held
		.map(({ node }) => node)
		.filter((node) => node.kind !== "finished_when");
	const last = nodes.filter((node) => node.kind === "finished_when");
	return [...moved, ...last];
}

function rankOf(
	rank: ReadonlyMap<string, number>,
	held: { node: WorkflowNode; at: number },
): number {
	if (held.node.kind === "finished_when") {
		return held.at;
	}
	return rank.get(held.node.id) ?? held.at;
}

function orderInside(
	nodes: readonly WorkflowNode[],
	parentId: string,
	orderedIds: readonly string[],
): WorkflowNode[] {
	return nodes.map((node) => {
		if (node.kind !== "loop_until") {
			return node;
		}
		return node.id === parentId
			? { ...node, body: orderBlock(node.body, orderedIds) }
			: { ...node, body: orderInside(node.body, parentId, orderedIds) };
	});
}

export function removeNode(form: WorkflowForm, id: string): WorkflowForm {
	return { ...form, steps: removeFromBlock(form.steps, id) };
}

export function changeNode(
	form: WorkflowForm,
	id: string,
	change: (node: WorkflowNode) => WorkflowNode,
): WorkflowForm {
	return { ...form, steps: changeInBlock(form.steps, id, change) };
}

/** A step with no input of its own reads the node before it, so clearing the input takes
 * the key out rather than writing null. */
export function setStepInput(
	form: WorkflowForm,
	id: string,
	value: WorkflowValue | undefined,
): WorkflowForm {
	return changeNode(form, id, (node) => {
		if (node.kind !== "step") {
			return node;
		}
		if (value === undefined) {
			const { input: _dropped, ...rest } = node;
			return rest;
		}
		return { ...node, input: value };
	});
}

export function setKeyword(
	form: WorkflowForm,
	id: string,
	name: string,
	value: WorkflowValue,
): WorkflowForm {
	return changeNode(form, id, (node) =>
		node.kind === "step"
			? { ...node, keywords: { ...node.keywords, [name]: value } }
			: node,
	);
}

/** The entries of a `**` parameter are keywords of their own, so writing them replaces every
 * keyword the step does not declare and leaves the declared ones alone. */
export function setChanges(
	form: WorkflowForm,
	id: string,
	declared: ReadonlySet<string>,
	value: WorkflowValue,
): WorkflowForm {
	const written = (value ?? {}) as Record<string, WorkflowValue>;
	return changeNode(form, id, (node) =>
		node.kind === "step"
			? { ...node, keywords: { ...pickDeclared(node, declared), ...written } }
			: node,
	);
}

function pickDeclared(
	node: WorkflowStepNode,
	declared: ReadonlySet<string>,
): Record<string, WorkflowValue> {
	const held = Object.entries(node.keywords ?? {}).filter(([name]) =>
		declared.has(name),
	);
	return Object.fromEntries(held);
}

export function setFinishedWhen(
	form: WorkflowForm,
	loopId: string,
	condition: WorkflowValue,
	value: WorkflowValue,
): WorkflowForm {
	return changeNode(form, loopId, (node) =>
		node.kind === "loop_until"
			? { ...node, body: withFinishedWhen(node.body, condition, value) }
			: node,
	);
}

function withFinishedWhen(
	body: readonly WorkflowNode[],
	condition: WorkflowValue,
	value: WorkflowValue,
): WorkflowNode[] {
	const test: WorkflowNode = { kind: "finished_when", condition, value };
	const at = body.findIndex((node) => node.kind === "finished_when");
	if (at === -1) {
		return [...body, test];
	}
	return body.map((node, index) => (index === at ? test : node));
}

function addToBlock(
	nodes: readonly WorkflowNode[],
	node: WorkflowNode,
	afterId: string,
): WorkflowNode[] {
	const added: WorkflowNode[] = [];
	for (const held of nodes) {
		added.push(withAdded(held, node, afterId));
		if (held.kind !== "finished_when" && held.id === afterId) {
			// A loop takes the node into its body, so a step picked while a loop is
			// selected joins the pass rather than following the loop.
			if (held.kind !== "loop_until") {
				added.push(node);
			}
		}
	}
	return added;
}

function withAdded(
	held: WorkflowNode,
	node: WorkflowNode,
	afterId: string,
): WorkflowNode {
	if (held.kind !== "loop_until") {
		return held;
	}
	if (held.id === afterId) {
		return { ...held, body: withBodyAdded(held.body, node) };
	}
	return { ...held, body: addToBlock(held.body, node, afterId) };
}

// The finished-when test stays last, so a new step joins the pass before it.
function withBodyAdded(
	body: readonly WorkflowNode[],
	node: WorkflowNode,
): WorkflowNode[] {
	const at = body.findIndex((held) => held.kind === "finished_when");
	return at === -1
		? [...body, node]
		: [...body.slice(0, at), node, ...body.slice(at)];
}

function removeFromBlock(
	nodes: readonly WorkflowNode[],
	id: string,
): WorkflowNode[] {
	return nodes
		.filter((node) => node.kind === "finished_when" || node.id !== id)
		.map((node) =>
			node.kind === "loop_until"
				? { ...node, body: removeFromBlock(node.body, id) }
				: node,
		);
}

function changeInBlock(
	nodes: readonly WorkflowNode[],
	id: string,
	change: (node: WorkflowNode) => WorkflowNode,
): WorkflowNode[] {
	return nodes.map((node) => {
		if (node.kind !== "finished_when" && node.id === id) {
			return change(node);
		}
		return node.kind === "loop_until"
			? { ...node, body: changeInBlock(node.body, id, change) }
			: node;
	});
}

function toStepId(name: string): string {
	const held = name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
	const trimmed = held.replace(/^-+/, "").replace(/-+$/, "");
	return isStepId(trimmed) ? trimmed : "step";
}
