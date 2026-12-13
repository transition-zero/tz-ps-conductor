import type { WorkflowCallNode } from "@tz-ps-conductor/sdk/generated/model/workflowCallNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowFunctionParameter } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionParameter";
import type { WorkflowFunctionSignature } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionSignature";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	NETWORK_TYPE,
	NEW_FUNCTION_NAME,
	NEW_PARAMETER_NAME,
	NEW_PARAMETER_TYPE,
	PYTHON_KEYWORDS,
	VARIABLE_NAME,
	WORKFLOW_NAME,
} from "@/features/workflows/constants";
import {
	buildNodeId,
	insertNode,
	listNodes,
	listTakenIds,
	type Place,
	type StepRemoval,
	updateNode,
} from "@/features/workflows/form";
import { findFlowingAt } from "@/features/workflows/scope";
import { type Blocked, keepLowerReading } from "@/features/workflows/steps";
import { listReads } from "@/features/workflows/values";

export const readFunctions = (form: WorkflowForm): WorkflowFunction[] =>
	form.functions ?? [];

/** The form holding `functions`; with no `functions` key once the list is empty. */
export function withFunctions(
	form: WorkflowForm,
	functions: WorkflowFunction[],
): WorkflowForm {
	if (functions.length > 0) return { ...form, functions };
	const { functions: _, ...rest } = form;
	return rest;
}

export const findFunction = (
	form: WorkflowForm,
	name: string,
): WorkflowFunction | undefined =>
	readFunctions(form).find((held) => held.name === name);

const listCallNodes = (form: WorkflowForm, name?: string) =>
	listNodes(form).filter(
		(node): node is WorkflowCallNode =>
			node.kind === "call" && (name === undefined || node.function === name),
	);

/** The ids of the calls of `name`, the workflow's in canvas order, then those inside functions. */
export const listCalls = (form: WorkflowForm, name: string): string[] =>
	listCallNodes(form, name).map((node) => node.id);

export const isFunctionName = (name: string): boolean =>
	WORKFLOW_NAME.test(name) && !PYTHON_KEYWORDS.has(name.replaceAll("-", "_"));

/** `id` is the keyword the generated call of a function takes for itself. */
export const isParameterName = (name: string): boolean =>
	VARIABLE_NAME.test(name) && !PYTHON_KEYWORDS.has(name) && name !== "id";

/**
 * The names a function cannot take, since each becomes the same Python name as one: the
 * workflow's, an input's, a loop's pass function and the other functions'.
 */
export function listTakenFunctionNames(
	form: WorkflowForm,
	except?: string,
): Set<string> {
	const loops = listNodes(form).filter(
		(node) => node.kind === "loop_until" || node.kind === "for_each",
	);
	return new Set(
		[
			form.name,
			...form.variables.map((variable) => variable.name.replaceAll("_", "-")),
			...loops.map((loop) => `${loop.id}-pass`),
			...readFunctions(form).map((held) => held.name),
		].filter((name) => name !== except),
	);
}

export function suggestFunctionName(
	form: WorkflowForm,
	base: string = NEW_FUNCTION_NAME,
): string {
	const taken = listTakenFunctionNames(form);
	const isFree = (name: string) => isFunctionName(name) && !taken.has(name);
	if (isFree(base)) return base;
	for (let count = 2; ; count += 1) {
		const next = `${base}-${count}`;
		if (isFree(next)) return next;
	}
}

// The functions `name` calls, directly or through another.
function listCalled(form: WorkflowForm, name: string): Set<string> {
	const called = new Set<string>();
	const visit = (held: string) => {
		const found = findFunction(form, held);
		if (found === undefined) return;
		for (const call of listCallNodes({
			...form,
			steps: found.steps,
			functions: [],
		}))
			if (!called.has(call.function)) {
				called.add(call.function);
				visit(call.function);
			}
	};
	visit(name);
	return called;
}

/** The functions a call inside the function `inside` may call: none that is it, or that calls it. */
export const listCallableFunctions = (
	form: WorkflowForm,
	inside?: string,
): WorkflowFunction[] =>
	readFunctions(form).filter(
		(held) =>
			inside === undefined ||
			(held.name !== inside && !listCalled(form, held.name).has(inside)),
	);

/**
 * The form with a call of `name` at `place`, reading by position what flows in, and
 * giving no argument, so the check names each one a call must give. The node below
 * keeps reading what it read (`keepLowerReading`).
 */
export function insertCall(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	name: string,
	signatures: ReadonlyMap<string, WorkflowFunctionSignature>,
): { form: WorkflowForm; id: string } | Blocked {
	const id = buildNodeId(form, name, listTakenIds(form, place.block));
	const next = insertNode(form, place, { kind: "call", id, function: name });
	const kept = keepLowerReading(
		form,
		next,
		steps,
		place,
		signatures.get(name)?.output,
	);
	return "blockedBy" in kept ? kept : { form: kept, id };
}

const NETWORK_PARAMETER: WorkflowFunctionParameter = {
	name: "net",
	type: NETWORK_TYPE,
};

const buildFunction = (
	name: string,
	parameters: WorkflowFunctionParameter[],
): WorkflowFunction => {
	const [first] = parameters;
	return {
		name,
		parameters,
		steps: [],
		result: first === undefined ? null : { $param: first.name },
	};
};

/**
 * The form with a new function and a call of it at `place`. The function takes and
 * gives back the network that flows in there, else takes nothing and gives nothing.
 */
export function insertNewFunction(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
): { form: WorkflowForm; id: string; name: string } {
	const name = suggestFunctionName(form);
	const { type } = findFlowingAt(form, steps, place);
	const added = withFunctions(form, [
		...readFunctions(form),
		buildFunction(name, type?.kind === "network" ? [NETWORK_PARAMETER] : []),
	]);
	const id = buildNodeId(added, name, listTakenIds(added, place.block));
	return {
		form: insertNode(added, place, { kind: "call", id, function: name }),
		id,
		name,
	};
}

/** The form with a new function that takes a network and gives it back. */
export function addFunction(form: WorkflowForm): {
	form: WorkflowForm;
	name: string;
} {
	const name = suggestFunctionName(form);
	return {
		form: withFunctions(form, [
			...readFunctions(form),
			buildFunction(name, [NETWORK_PARAMETER]),
		]),
		name,
	};
}

function changeFunction(
	form: WorkflowForm,
	name: string,
	change: (held: WorkflowFunction) => WorkflowFunction,
): WorkflowForm {
	return withFunctions(
		form,
		readFunctions(form).map((held) =>
			held.name === name ? change(held) : held,
		),
	);
}

function changeCalls(
	form: WorkflowForm,
	name: string,
	change: (node: WorkflowCallNode) => WorkflowCallNode,
): WorkflowForm {
	return listCalls(form, name).reduce(
		(changed, id) =>
			updateNode(changed, id, (node) =>
				node.kind === "call" ? change(node) : node,
			),
		form,
	);
}

/** Renames a function and points every call of it at the new name. */
export const renameFunction = (
	form: WorkflowForm,
	from: string,
	to: string,
): WorkflowForm =>
	changeFunction(
		changeCalls(form, from, (node) => ({ ...node, function: to })),
		from,
		(held) => ({ ...held, name: to }),
	);

const withArguments = (
	node: WorkflowCallNode,
	given: NonNullable<WorkflowCallNode["arguments"]>,
): WorkflowCallNode => {
	const { arguments: _, ...rest } = node;
	return Object.keys(given).length > 0 ? { ...rest, arguments: given } : rest;
};

const withoutInput = (node: WorkflowCallNode): WorkflowCallNode => {
	const { input: _, ...rest } = node;
	return rest;
};

const findInputParameter = (held: WorkflowFunction | undefined) => {
	const [first] = held?.parameters ?? [];
	return first?.type === NETWORK_TYPE ? first.name : undefined;
};

// The parameters with every one that has no default before every one that has, each
// part in its own order, as Python requires.
const withRequiredFirst = (
	parameters: readonly WorkflowFunctionParameter[],
): WorkflowFunctionParameter[] => [
	...parameters.filter((parameter) => !Object.hasOwn(parameter, "default")),
	...parameters.filter((parameter) => Object.hasOwn(parameter, "default")),
];

/**
 * Changes the function `name`, then keeps each call of it as the server reads it back: a
 * call drops its `input` once the parameter it gave is no longer the first `Network`, and
 * gives a new first `Network` parameter's argument as its `input`.
 */
function changeSignature(
	form: WorkflowForm,
	name: string,
	change: (held: WorkflowFunction) => WorkflowFunction,
): WorkflowForm {
	const before = findInputParameter(findFunction(form, name));
	const changed = changeFunction(form, name, change);
	const after = findInputParameter(findFunction(changed, name));
	if (before === after) return changed;
	return changeCalls(changed, name, (node) => {
		const call = before === undefined ? node : withoutInput(node);
		if (after === undefined || call.arguments?.[after] === undefined)
			return call;
		const { [after]: input, ...others } = call.arguments;
		return { ...withArguments(call, others), input };
	});
}

/** Adds a parameter under a free name before the first one with a default. */
export const addParameter = (form: WorkflowForm, fn: string): WorkflowForm =>
	changeSignature(form, fn, (held) => {
		const taken = new Set(held.parameters.map((parameter) => parameter.name));
		let name = NEW_PARAMETER_NAME;
		for (let count = 2; taken.has(name); count += 1)
			name = `${NEW_PARAMETER_NAME}_${count}`;
		return {
			...held,
			parameters: withRequiredFirst([
				...held.parameters,
				{ name, type: NEW_PARAMETER_TYPE },
			]),
		};
	});

type ValueObject = { [key: string]: unknown };

const isValueObject = (value: unknown): value is ValueObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isParamRead = (value: unknown, name: string) =>
	isValueObject(value) &&
	value.$param === name &&
	Object.keys(value).length === 1;

function renameParamReads<T>(value: T, from: string, to: string): T {
	if (Array.isArray(value))
		return value.map((item) => renameParamReads(item, from, to)) as T;
	if (!isValueObject(value)) return value;
	if (isParamRead(value, from)) return { $param: to } as T;
	return Object.fromEntries(
		Object.entries(value).map(([key, field]) => [
			key,
			renameParamReads(field, from, to),
		]),
	) as T;
}

function readsParam(value: unknown, name: string): boolean {
	if (Array.isArray(value)) return value.some((item) => readsParam(item, name));
	if (!isValueObject(value)) return false;
	return (
		isParamRead(value, name) ||
		Object.values(value).some((field) => readsParam(field, name))
	);
}

/** Renames a parameter, every `$param` read of it, and every call's argument of it. */
export function renameParameter(
	form: WorkflowForm,
	fn: string,
	from: string,
	to: string,
): WorkflowForm {
	const renamed = changeFunction(form, fn, (held) => ({
		...held,
		parameters: held.parameters.map((parameter) =>
			parameter.name === from ? { ...parameter, name: to } : parameter,
		),
		steps: renameParamReads(held.steps, from, to),
		result: renameParamReads(held.result, from, to),
	}));
	return changeCalls(renamed, fn, (node) =>
		node.arguments === undefined || !Object.hasOwn(node.arguments, from)
			? node
			: withArguments(
					node,
					Object.fromEntries(
						Object.entries(node.arguments).map(([name, value]) => [
							name === from ? to : name,
							value,
						]),
					),
				),
	);
}

/** Retypes a parameter; a `Network` takes no default. */
export const setParameterType = (
	form: WorkflowForm,
	fn: string,
	name: string,
	type: string,
): WorkflowForm =>
	changeSignature(form, fn, (held) => ({
		...held,
		parameters: withRequiredFirst(
			held.parameters.map((parameter) => {
				if (parameter.name !== name) return parameter;
				const { default: _, ...rest } = parameter;
				return type === NETWORK_TYPE
					? { ...rest, type }
					: { ...parameter, type };
			}),
		),
	}));

/** Sets or, with undefined, clears a parameter's default, moving it after the required ones or back among them. */
export const setParameterDefault = (
	form: WorkflowForm,
	fn: string,
	name: string,
	value: WorkflowValue | undefined,
): WorkflowForm =>
	changeSignature(form, fn, (held) => ({
		...held,
		parameters: withRequiredFirst(
			held.parameters.map((parameter) => {
				if (parameter.name !== name) return parameter;
				const { default: _, ...rest } = parameter;
				return value === undefined ? rest : { ...rest, default: value };
			}),
		),
	}));

// A frame's nodes, which the walk visits as nodes of their own.
const BRANCHES: ReadonlySet<string> = new Set(["body", "then", "otherwise"]);

/**
 * Removes a parameter and each call's value for it. `blockedBy` names the first step of
 * the function that reads it, or the function when only its result does.
 */
export function removeParameter(
	form: WorkflowForm,
	fn: string,
	name: string,
): StepRemoval {
	const held = findFunction(form, fn);
	if (held === undefined) return { form };
	const reader = listNodes({ ...form, steps: held.steps, functions: [] }).find(
		(node) =>
			Object.entries(node).some(
				([key, value]) => !BRANCHES.has(key) && readsParam(value, name),
			),
	);
	if (reader !== undefined) return { blockedBy: reader.id };
	if (readsParam(held.result, name)) return { blockedBy: fn };
	const dropped = changeCalls(form, fn, (node) => {
		if (node.arguments === undefined || !Object.hasOwn(node.arguments, name))
			return node;
		const { [name]: _, ...others } = node.arguments;
		return withArguments(node, others);
	});
	return {
		form: changeSignature(dropped, fn, (changed) => ({
			...changed,
			parameters: changed.parameters.filter(
				(parameter) => parameter.name !== name,
			),
		})),
	};
}

export const setResult = (
	form: WorkflowForm,
	fn: string,
	value: WorkflowValue | null,
): WorkflowForm =>
	changeFunction(form, fn, (held) => ({ ...held, result: value }));

/** Removes a function no call uses; `blockedBy` names the first call of it. */
export function removeFunction(form: WorkflowForm, name: string): StepRemoval {
	const [first] = listCalls(form, name);
	if (first !== undefined) return { blockedBy: first };
	return {
		form: withFunctions(
			form,
			readFunctions(form).filter((held) => held.name !== name),
		),
	};
}

/** Sets a call's argument; undefined removes it. */
export const setCallArgument = (
	form: WorkflowForm,
	callId: string,
	name: string,
	value: WorkflowValue | undefined,
): WorkflowForm =>
	updateNode(form, callId, (node) => {
		if (node.kind !== "call") return node;
		const { [name]: _, ...others } = node.arguments ?? {};
		return withArguments(
			node,
			value === undefined ? others : { ...node.arguments, [name]: value },
		);
	});

/** Sets what a call's first `Network` parameter reads; undefined reads what flows in. */
export const setCallInput = (
	form: WorkflowForm,
	callId: string,
	value: WorkflowValue | undefined,
): WorkflowForm =>
	updateNode(form, callId, (node) => {
		if (node.kind !== "call") return node;
		return value === undefined ? withoutInput(node) : { ...node, input: value };
	});

/** The function whose result reads what the node `id` gives. */
export const findResultReader = (
	form: WorkflowForm,
	id: string,
): string | undefined =>
	readFunctions(form).find((held) =>
		listReads(held.result).some(
			(reference) => reference.kind === "output" && reference.step === id,
		),
	)?.name;
