import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { readReference } from "@/features/workflows/values";

export type Branch = "steps" | "body" | "then" | "otherwise";

/** A list of nodes: the workflow's own, or one of a frame's. */
export interface BlockRef {
	owner: string | null;
	branch: Branch;
}

export type IdNode = Exclude<WorkflowNode, WorkflowFinishedWhenNode>;

export const ROOT: BlockRef = { owner: null, branch: "steps" };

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

function walk(nodes: readonly WorkflowNode[], visit: (node: IdNode) => void) {
	for (const node of listShown(nodes)) {
		visit(node);
		for (const [, inner] of listBlocks(node)) walk(inner, visit);
	}
}

export function findNode(form: WorkflowForm, id: string): IdNode | undefined {
	let found: IdNode | undefined;
	walk(form.steps, (node) => {
		if (found === undefined && node.id === id) found = node;
	});
	return found;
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

function mapNodes(
	nodes: readonly WorkflowNode[],
	change: (node: WorkflowNode) => WorkflowNode,
): WorkflowNode[] {
	return nodes.map((node) => {
		const changed = change(node);
		switch (changed.kind) {
			case "loop_until":
			case "for_each":
				return { ...changed, body: mapNodes(changed.body, change) };
			case "condition":
				return {
					...changed,
					[THEN]: mapNodes(changed.then, change),
					otherwise: mapNodes(changed.otherwise, change),
				};
			default:
				return changed;
		}
	});
}

const mapForm = (
	form: WorkflowForm,
	change: (node: WorkflowNode) => WorkflowNode,
): WorkflowForm => ({ ...form, steps: mapNodes(form.steps, change) });

export function updateNode(
	form: WorkflowForm,
	id: string,
	change: (node: IdNode) => WorkflowNode,
): WorkflowForm {
	return mapForm(form, (node) =>
		hasId(node) && node.id === id ? change(node) : node,
	);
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

// A condition hands what flows in to the first node of each branch, and an empty branch
// gives it on.
function readsPreviousIn(
	node: WorkflowNode,
	readsPrevious: (node: WorkflowStepNode) => boolean,
): boolean {
	switch (node.kind) {
		case "step":
			return node.input === undefined && readsPrevious(node);
		case "for_each":
			return node.start == null;
		case "condition":
			return [node.then, node.otherwise].some((branch) => {
				const [first] = branch;
				return first === undefined || readsPreviousIn(first, readsPrevious);
			});
		default:
			return true;
	}
}

/**
 * The form without the step `id`. The node after it that read it by naming no input,
 * a step for which `readsPrevious` holds or a for each with no start, now names it, so
 * the read is shown as needing a source rather than moving to the node before. A loop
 * after it, or a condition with a branch that reads it, reads it with no value to name
 * it in, so the step stays and `blockedBy` names that node.
 */
export function removeStep(
	form: WorkflowForm,
	id: string,
	readsPrevious: (node: WorkflowStepNode) => boolean,
): StepRemoval {
	let blockedBy: string | undefined;
	const named = { $output: id };
	const without = (nodes: readonly WorkflowNode[]): WorkflowNode[] => {
		const at = nodes.findIndex(
			(node) => node.kind === "step" && node.id === id,
		);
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
			} else if (reader.kind === "for_each" && reader.start == null)
				inner[next] = { ...reader, start: named };
			else if (
				reader.kind === "loop_until" ||
				(reader.kind === "condition" && readsPreviousIn(reader, readsPrevious))
			)
				blockedBy = reader.id;
		}
		return inner.filter((_, index) => index !== at);
	};
	const steps = without(form.steps);
	return blockedBy === undefined ? { form: { ...form, steps } } : { blockedBy };
}

export function setVariables(
	form: WorkflowForm,
	change: (variables: WorkflowVariable[]) => WorkflowVariable[],
): WorkflowForm {
	return { ...form, variables: change(form.variables) };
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
