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
	hasId,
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

/** Renames a function, whose id is its name, and points every call of it at the new one. */
export function renameFunction(
	form: WorkflowForm,
	id: string,
	to: string,
): WorkflowForm {
	const renamed = mapCalls(form, id, (node) => ({
		...node,
		step: `${FUNCTION_STEP}${to}`,
	}));
	return changeFunction(renamed, id, (held) => ({ ...held, id: to, name: to }));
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
	const word =
		slug(
			reference.kind === "output"
				? [reference.step, ...reference.attributes].join("_")
				: reference.kind === "var"
					? reference.name
					: reference.kind === "loop_input"
						? "net"
						: reference.kind,
		) || "value";
	const base = isParameterName(word) ? word : `${word}_value`;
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

const PYTHON_KEYWORDS = new Set(
	"False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
		" ",
	),
);

const FUNCTION_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const PARAMETER_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/** Whether the server takes this as a function's name: hyphenated, and no Python keyword. */
export function isFunctionName(name: string): boolean {
	return (
		FUNCTION_NAME.test(name) && !PYTHON_KEYWORDS.has(name.replaceAll("-", "_"))
	);
}

/** Whether the server takes this as a parameter's name; `id` is the call's own keyword. */
export function isParameterName(name: string): boolean {
	return (
		PARAMETER_NAME.test(name) && name !== "id" && !PYTHON_KEYWORDS.has(name)
	);
}

/**
 * The names a function cannot take, since each becomes the same Python name as one: the
 * workflow's own, a loop's pass function, an input, and the other functions.
 */
export function listTakenNames(
	form: WorkflowForm,
	except?: string,
): Set<string> {
	const loops = listIds(form).filter((held) => {
		const node = findNode(form, held);
		return node?.kind === "loop_until" || node?.kind === "for_each";
	});
	return new Set(
		[
			form.name,
			...loops.map((loop) => `${loop}-pass`),
			...form.variables.map((variable) => variable.name.replaceAll("_", "-")),
			...readFunctions(form).map((held) => held.id),
		].filter((name) => name !== except),
	);
}

// A step's id and what it changes, as `raise-gas`, else its kind and what it changes,
// as `change-gas`; a frame's id alone. The first the server would take wins.
function suggestFunctionName(form: WorkflowForm, node: WorkflowNode): string {
	const target =
		node.kind === "step" && typeof node.keywords?.name === "string"
			? slug(node.keywords.name).replaceAll("_", "-")
			: "";
	const id = hasId(node) ? node.id : "function";
	const kind = node.kind === "step" ? (node.step.split(".").at(-1) ?? "") : "";
	const join = (head: string) =>
		target === "" || head.endsWith(target) ? head : `${head}-${target}`;
	const taken = listTakenNames(form);
	const fits = (name: string) => isFunctionName(name) && !taken.has(name);
	const found = [join(id), join(slug(kind).replaceAll("_", "-")), id].find(
		fits,
	);
	if (found !== undefined) return found;
	const base = join(id);
	let name = `${base}-2`;
	for (let count = 3; !fits(name); count += 1) name = `${base}-${count}`;
	return name;
}

/**
 * Turns a step or a frame into a function and puts a call of it in its place, under the
 * node's own id so what read the node reads the call. What it read from outside becomes
 * a parameter typed from what it read, the one above it the first, and its output the
 * result.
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
	const functionId = suggestFunctionName(form, node);
	const word =
		node.kind === "step"
			? (node.step.split(".").at(-1) ?? "step")
			: node.kind === "condition"
				? "if"
				: "loop";
	const innerId = buildNodeId(form, `${functionId}-${word}`);
	const made: WorkflowFunction = {
		id: functionId,
		name: functionId,
		parameters,
		steps: [{ ...body, id: innerId } as WorkflowNode],
		result: { $output: innerId },
	};
	const callId = node.id;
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
	const withCall = insertNode(removeNode(form, id), place, call);
	return {
		form: withFunctions(withCall, [...readFunctions(withCall), made]),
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
