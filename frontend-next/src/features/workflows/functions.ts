import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	buildNodeId,
	findNode,
	findPlace,
	getBlock,
	insertNode,
	listIds,
	listShown,
	readFunctions,
	removeNode,
	updateNode,
	type WorkflowFunction,
	type WorkflowFunctionParameter,
	withFunctions,
} from "@/features/workflows/form";
import type { Scope } from "@/features/workflows/layout";
import { findField, findStep } from "@/features/workflows/steps";
import {
	isValueObject,
	type Reference,
	readReference,
	renameOutputReads,
} from "@/features/workflows/values";

export const FUNCTION_STEP = "function:";

/**
 * Whether the editor offers functions: only against the demo's mock server, since no
 * real server has a node that calls one.
 */
export function isFunctionsEnabled(): boolean {
	return import.meta.env.VITE_WORKFLOW_DEMO === "true";
}

export function readCalledFunction(
	form: WorkflowForm,
	node: WorkflowNode | undefined,
): WorkflowFunction | undefined {
	if (node?.kind !== "step" || !node.step.startsWith(FUNCTION_STEP))
		return undefined;
	const id = node.step.slice(FUNCTION_STEP.length);
	return readFunctions(form).find((held) => held.id === id);
}

const KINDS: Record<string, WorkflowStepValueType["kind"]> = {
	Network: "network",
	NetworkRef: "network_ref",
	float: "number",
	int: "integer",
	bool: "boolean",
	str: "string",
};

export const PARAMETER_TYPES = Object.keys(KINDS);

export function readParameterType(type: string): WorkflowStepValueType {
	return { kind: KINDS[type] ?? "unknown", is_optional: false };
}

function nameType(type: WorkflowStepValueType | undefined): string {
	const found = Object.entries(KINDS).find(([, kind]) => kind === type?.kind);
	return found?.[0] ?? "Network";
}

/** The scope a function's steps read: its parameters, and nothing of the workflow. */
export function buildFunctionScope(held: WorkflowFunction): Scope {
	return {
		outputs: [],
		loops: [],
		params: held.parameters.map((parameter) => ({
			name: parameter.name,
			type: readParameterType(parameter.type),
		})),
	};
}

function readResultType(
	held: WorkflowFunction,
	steps: readonly WorkflowStepDescription[],
	form: WorkflowForm,
): WorkflowStepValueType {
	const reference = readReference(held.result);
	if (reference?.kind !== "output")
		return { kind: "network", is_optional: false };
	const node = findNode(form, reference.step);
	const step = node?.kind === "step" ? findStep(steps, node.step) : undefined;
	let type: WorkflowStepValueType | undefined = step?.output ?? {
		kind: "network",
		is_optional: false,
	};
	for (const attribute of reference.attributes)
		type = findField(type, attribute);
	return type ?? { kind: "unknown", is_optional: false };
}

/** Each function of the form as a step the browser and the canvas can offer. */
export function describeFunctions(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	group: string,
): WorkflowStepDescription[] {
	return readFunctions(form).map((held) => ({
		name: `${FUNCTION_STEP}${held.id}`,
		version: 1,
		label: held.name,
		group,
		description: null,
		package: "workflow",
		is_editable: true,
		parameters: held.parameters.map((parameter, index) => ({
			name: parameter.name,
			type: readParameterType(parameter.type),
			is_required: parameter.default === undefined,
			is_keyword_only: !(index === 0 && parameter.type === "Network"),
			default: parameter.default ?? null,
		})),
		output: readResultType(held, steps, form),
	}));
}

export function countUses(form: WorkflowForm, id: string): number {
	return listIds(form).filter((held) => {
		const node = findNode(form, held);
		return node?.kind === "step" && node.step === `${FUNCTION_STEP}${id}`;
	}).length;
}

export function changeFunction(
	form: WorkflowForm,
	id: string,
	change: (held: WorkflowFunction) => WorkflowFunction,
): WorkflowForm {
	return withFunctions(
		form,
		readFunctions(form).map((held) => (held.id === id ? change(held) : held)),
	);
}

function mapValue(
	value: unknown,
	change: (held: Record<string, unknown>) => unknown,
): unknown {
	if (Array.isArray(value)) return value.map((item) => mapValue(item, change));
	if (!isValueObject(value)) return value;
	const changed = change(value);
	if (changed !== value) return changed;
	return Object.fromEntries(
		Object.entries(value).map(([key, field]) => [key, mapValue(field, change)]),
	);
}

function mapCalls(
	form: WorkflowForm,
	id: string,
	change: (node: WorkflowStepNode) => WorkflowStepNode,
): WorkflowForm {
	let next = form;
	for (const held of listIds(form)) {
		const node = findNode(next, held);
		if (node?.kind === "step" && node.step === `${FUNCTION_STEP}${id}`)
			next = updateNode(next, held, () => change(node));
	}
	return next;
}

/** Renames a parameter, in the function's steps and in every call of it. */
export function renameParameter(
	form: WorkflowForm,
	id: string,
	from: string,
	to: string,
): WorkflowForm {
	const renamed = changeFunction(form, id, (held) => ({
		...held,
		parameters: held.parameters.map((parameter) =>
			parameter.name === from ? { ...parameter, name: to } : parameter,
		),
		steps: mapValue(held.steps, (value) =>
			value.$param === from ? { $param: to } : value,
		) as WorkflowNode[],
	}));
	return mapCalls(renamed, id, (node) => {
		const { [from]: value, ...rest } = node.keywords ?? {};
		return {
			...node,
			keywords: value === undefined ? rest : { ...rest, [to]: value },
		};
	});
}

/** Removes a parameter: calls drop its argument, and what read it reads nothing. */
export function removeParameter(
	form: WorkflowForm,
	id: string,
	name: string,
): WorkflowForm {
	const removed = changeFunction(form, id, (held) => ({
		...held,
		parameters: held.parameters.filter((parameter) => parameter.name !== name),
		steps: mapValue(held.steps, (value) =>
			value.$param === name ? null : value,
		) as WorkflowNode[],
	}));
	return mapCalls(removed, id, (node) => {
		const { [name]: _, ...rest } = node.keywords ?? {};
		return { ...node, keywords: rest };
	});
}

function slug(text: string): string {
	return text
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "_")
		.replace(/^[^a-z]+/, "")
		.replace(/_+$/, "");
}

function nameParameter(reference: Reference, taken: Set<string>): string {
	const base =
		slug(
			reference.kind === "output"
				? [reference.step, ...reference.attributes].join("_")
				: reference.kind === "var"
					? reference.name
					: reference.kind,
		) || "value";
	let name = base;
	for (let count = 2; taken.has(name); count += 1) name = `${base}_${count}`;
	taken.add(name);
	return name;
}

function readReferenceType(
	reference: Reference,
	scope: Scope,
	form: WorkflowForm,
): string {
	switch (reference.kind) {
		case "output": {
			let type = scope.outputs.find(
				(output) => output.id === reference.step,
			)?.type;
			for (const attribute of reference.attributes)
				type = findField(type, attribute);
			return nameType(type);
		}
		case "var":
			return (
				form.variables.find((variable) => variable.name === reference.name)
					?.type ?? "float"
			);
		case "param":
			return nameType(
				scope.params?.find((held) => held.name === reference.name)?.type,
			);
		case "loop_input":
			return "Network";
		default:
			return "int";
	}
}

function renameIds(
	value: unknown,
	names: ReadonlyMap<string, string>,
): unknown {
	if (Array.isArray(value)) return value.map((item) => renameIds(item, names));
	if (!isValueObject(value)) return value;
	const renamed = Object.fromEntries(
		Object.entries(value).map(([key, field]) => [key, renameIds(field, names)]),
	);
	return typeof value.kind === "string" &&
		typeof value.id === "string" &&
		names.has(value.id)
		? { ...renamed, id: names.get(value.id) }
		: renamed;
}

function collectIds(node: WorkflowNode): Set<string> {
	const ids = new Set<string>();
	const visit = (held: unknown) => {
		if (Array.isArray(held)) held.forEach(visit);
		else if (isValueObject(held)) {
			if (
				typeof held.kind === "string" &&
				typeof held.id === "string" &&
				held.kind !== "finished_when"
			)
				ids.add(held.id);
			Object.values(held).forEach(visit);
		}
	};
	visit(node);
	return ids;
}

/**
 * Turns a step or a frame into a function and puts a call of it in its place. What it
 * read from outside becomes a parameter typed from what it read, the one above it the
 * first, and its own output the result.
 */
export function makeFunction(
	form: WorkflowForm,
	id: string,
	scope: Scope,
	takes: WorkflowStepValueType | undefined,
): { form: WorkflowForm; callId: string; functionId: string } | undefined {
	const node = findNode(form, id);
	const place = findPlace(form, id);
	if (node === undefined || place === undefined) return undefined;
	const inside = collectIds(node);
	const taken = new Set<string>();
	const parameters: WorkflowFunctionParameter[] = [];
	const args: Record<string, WorkflowValue> = {};
	const readsAbove =
		takes !== undefined &&
		(node.kind !== "step" || node.input === undefined || node.input === null);
	if (readsAbove) {
		taken.add("net");
		parameters.push({ name: "net", type: "Network" });
	}
	const named = new Map<string, string>();
	const body = mapValue(node, (value) => {
		const reference = readReference(value);
		if (reference === undefined) return value;
		if (reference.kind === "output" && inside.has(reference.step)) return value;
		if (
			node.kind !== "step" &&
			(reference.kind === "loop_input" ||
				reference.kind === "loop_item" ||
				reference.kind === "pass_number")
		)
			return value;
		const key = JSON.stringify(value);
		let name = named.get(key);
		if (name === undefined) {
			name = nameParameter(reference, taken);
			named.set(key, name);
			parameters.push({
				name,
				type: readReferenceType(reference, scope, form),
			});
			args[name] = value as WorkflowValue;
		}
		return { $param: name };
	}) as WorkflowNode;
	const functions = readFunctions(form);
	const functionId = buildNodeId(
		{ ...form, steps: [] },
		node.id,
		new Set(functions.map((held) => held.id)),
	);
	const made: WorkflowFunction = {
		id: functionId,
		name: functionId,
		parameters,
		steps: [body],
		result: { $output: node.id },
	};
	const callId = buildNodeId(form, `${node.id}-call`);
	// A first parameter that is a network is the call's input, as a step's first is.
	const first = parameters[0];
	const input =
		!readsAbove && first?.type === "Network" ? args[first.name] : undefined;
	if (input !== undefined && first !== undefined) delete args[first.name];
	const call: WorkflowStepNode = {
		kind: "step",
		id: callId,
		step: `${FUNCTION_STEP}${functionId}`,
		...(input !== undefined && { input }),
		...(Object.keys(args).length > 0 && { keywords: args }),
	};
	const removed = removeNode(form, id);
	const withCall = insertNode(removed, place, call);
	const pointed = {
		...withCall,
		steps: renameOutputReads(withCall.steps, node.id, callId),
	};
	return {
		form: withFunctions(pointed, [...readFunctions(pointed), made]),
		callId,
		functionId,
	};
}

/** Replaces a call with a copy of its function's steps, its arguments put in. */
export function inlineCall(form: WorkflowForm, callId: string): WorkflowForm {
	const call = findNode(form, callId);
	const held = readCalledFunction(form, call);
	const place = findPlace(form, callId);
	if (call?.kind !== "step" || held === undefined || place === undefined)
		return form;
	const first = held.parameters[0];
	const values: Record<string, unknown> = { ...(call.keywords ?? {}) };
	if (
		first !== undefined &&
		first.type === "Network" &&
		values[first.name] === undefined
	)
		values[first.name] = call.input ?? undefined;
	let nodes = mapValue(held.steps, (value) =>
		typeof value.$param === "string"
			? ((values[value.$param] as WorkflowValue | undefined) ?? null)
			: value,
	) as WorkflowNode[];
	const taken = new Set(listIds(form));
	const names = new Map<string, string>();
	for (const node of nodes)
		for (const inner of collectIds(node)) {
			const next = buildNodeId(form, inner, taken);
			taken.add(next);
			names.set(inner, next);
		}
	for (const [from, to] of names) nodes = renameOutputReads(nodes, from, to);
	nodes = renameIds(nodes, names) as WorkflowNode[];
	let next = removeNode(form, callId);
	listShown(nodes).forEach((node, index) => {
		next = insertNode(next, { ...place, index: place.index + index }, node);
	});
	const result = readReference(held.result);
	const last =
		result?.kind === "output"
			? (names.get(result.step) ?? result.step)
			: undefined;
	return last === undefined
		? next
		: { ...next, steps: renameOutputReads(next.steps, callId, last) };
}

export function removeFunction(form: WorkflowForm, id: string): WorkflowForm {
	return withFunctions(
		form,
		readFunctions(form).filter((held) => held.id !== id),
	);
}

/** The block a function's steps are drawn in, whichever call shows them. */
export function readFunctionBlock(form: WorkflowForm, id: string) {
	return getBlock(form, { owner: `fn:${id}`, branch: "body" });
}

function toCall(node: WorkflowStepNode) {
	const { kind: _, step, keywords, ...rest } = node;
	return {
		...rest,
		kind: "call",
		function: step.slice(FUNCTION_STEP.length),
		arguments: keywords ?? {},
	};
}

function fromCall(node: Record<string, unknown>): WorkflowStepNode {
	const { kind: _, function: called, arguments: args, ...rest } = node;
	const keywords = (args ?? {}) as Record<string, WorkflowValue>;
	return {
		...(rest as { id: string }),
		kind: "step",
		step: `${FUNCTION_STEP}${String(called)}`,
		...(Object.keys(keywords).length > 0 && { keywords }),
	};
}

/**
 * The form as the server takes it: a call is a node of kind `call` naming its function
 * and its arguments. The editor holds it as a step, so every step's control applies.
 */
export function toWireForm(form: WorkflowForm): WorkflowForm {
	if (
		readFunctions(form).length === 0 &&
		!JSON.stringify(form).includes(FUNCTION_STEP)
	)
		return form;
	return mapValue(form, (value) =>
		value.kind === "step" &&
		typeof value.step === "string" &&
		value.step.startsWith(FUNCTION_STEP)
			? toCall(value as unknown as WorkflowStepNode)
			: value,
	) as WorkflowForm;
}

export function fromWireForm<T extends WorkflowForm | null | undefined>(
	form: T,
): T {
	if (form == null || !JSON.stringify(form).includes('"call"')) return form;
	return mapValue(form, (value) =>
		value.kind === "call" ? fromCall(value) : value,
	) as T;
}
