import type { WorkflowCallNode } from "@tz-ps-conductor/sdk/generated/model/workflowCallNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowFunctionParameter } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionParameter";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	LOOP_BODY_NAMES,
	LOOP_FUNCTION_NAMES,
	NETWORK_TYPE,
	NEW_FUNCTION_NAME,
	NEW_PARAMETER_NAME,
	NEW_PARAMETER_TYPE,
	PARAMETER_TYPE_OF_KIND,
	PYTHON_KEYWORDS,
	RESERVED_IN_FUNCTION,
	VARIABLE_NAME,
	WORKFLOW_NAME,
} from "@/features/workflows/constants";
import {
	buildNodeId,
	findFrameNameClash,
	findNameClash,
	findNamedCallInput,
	findNode,
	findPlace,
	functionBlock,
	functionOf,
	getBlock,
	hasId,
	type IdNode,
	insertNode,
	listFinishedWhen,
	listIds,
	listNodes,
	listShown,
	listTakenIds,
	mapNodes,
	type NameClash,
	type Place,
	readsCallByPosition,
	readsPreviousIn,
	replaceNode,
	type StepRemoval,
	updateNode,
} from "@/features/workflows/form";
import {
	describeSignature,
	findFlowingAt,
	findScope,
	parameterType,
	referenceType,
	type Scope,
	type Signatures,
} from "@/features/workflows/scope";
import {
	type Blocked,
	findStep,
	keepLowerReading,
	matchType,
	nameFlowing,
	readsByPosition,
} from "@/features/workflows/steps";
import {
	buildReferenceValue,
	listReads,
	type Reference,
	readReference,
	renameOutputReads,
} from "@/features/workflows/values";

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

/** `name` and every function a call inside it, or inside one of those, names. */
export function listFunctionsWithin(
	form: WorkflowForm,
	name: string,
): string[] {
	const reached = [name];
	for (let at = 0; at < reached.length; at++) {
		for (const node of listCallNodes(form))
			if (
				functionOf(form, node.id) === reached[at] &&
				!reached.includes(node.function)
			)
				reached.push(node.function);
	}
	return reached;
}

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
 * workflow's, an input's, a loop's pass function, the other functions' and any function's
 * parameter.
 */
export function listTakenFunctionNames(
	form: WorkflowForm,
	except?: string,
): Set<string> {
	const loops = listNodes(form).filter(
		(node) => node.kind === "loop_until" || node.kind === "for_each",
	);
	return new Set([
		...[
			form.name,
			...form.variables.map((variable) => variable.name.replaceAll("_", "-")),
			...loops.map((loop) => `${loop.id}-pass`),
			...readFunctions(form).map((held) => held.name),
		].filter((name) => name !== except),
		...readFunctions(form).flatMap((held) =>
			held.parameters.map((parameter) => parameter.name.replaceAll("_", "-")),
		),
	]);
}

export function suggestFunctionName(
	form: WorkflowForm,
	base: string = NEW_FUNCTION_NAME,
	avoid: ReadonlySet<string> = new Set(),
): string {
	const taken = listTakenFunctionNames(form);
	const isFree = (name: string) =>
		isFunctionName(name) && !taken.has(name) && !avoid.has(name);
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
 * The form with a call of `name` at `place`, reading by position what flows in, or the
 * field of the node above that holds the `Network` the function takes first, and
 * giving no argument, so the check names each one a call must give. The node below
 * keeps reading what it read (`keepLowerReading`). `clash` names what holds the name a
 * call imports (`findFrameNameClash`).
 */
export function insertCall(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	name: string,
	signatures: Signatures,
): { form: WorkflowForm; id: string } | Blocked | { clash: NameClash } {
	const clash = findFrameNameClash(form, "call");
	if (clash !== undefined) return { clash };
	const id = buildNodeId(form, name, listTakenIds(form, place.block));
	const signature = describeSignature(form, name, signatures);
	const [first] = signature?.parameters ?? [];
	const { type } = findFlowingAt(form, steps, place, signatures);
	const read = nameFlowing(form, place);
	const via =
		first === undefined ||
		first.is_keyword_only ||
		type === undefined ||
		read === undefined ||
		!("$output" in read)
			? undefined
			: matchType(type, first.type)?.via;
	const next = insertNode(form, place, {
		kind: "call",
		id,
		function: name,
		...(via !== undefined && { input: { ...read, attributes: [via] } }),
	});
	const kept = keepLowerReading(
		form,
		next,
		steps,
		place,
		signature?.output,
		undefined,
		signatures,
	);
	return "blockedBy" in kept ? kept : { form: kept, id };
}

const NETWORK_PARAMETER: WorkflowFunctionParameter = {
	name: "net",
	type: NETWORK_TYPE,
};

// The network parameter of a function `name` about to be added, named as the generated
// module leaves free.
const buildNetworkParameter = (
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	name: string,
): WorkflowFunctionParameter => ({
	...NETWORK_PARAMETER,
	name: takeName(NETWORK_PARAMETER.name, listClaimedNames(form, steps, name)),
});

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
 * gives back the network that flows in there, or that a field of the node above holds,
 * which the call then reads, else takes nothing and gives nothing. The node below keeps
 * reading what it read (`keepLowerReading`).
 */
export function insertNewFunction(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	signatures: Signatures,
):
	| { form: WorkflowForm; id: string; name: string }
	| Blocked
	| { clash: NameClash } {
	const clash = findFrameNameClash(form, "call");
	if (clash !== undefined) return { clash };
	const name = suggestFunctionName(form);
	const { type } = findFlowingAt(form, steps, place, signatures);
	const read = nameFlowing(form, place);
	const via =
		type === undefined ||
		type.kind === "unknown" ||
		read === undefined ||
		!("$output" in read)
			? undefined
			: matchType(type, parameterType(NETWORK_PARAMETER))?.via;
	const takesNetwork = type?.kind === "network" || via !== undefined;
	const added = withFunctions(form, [
		...readFunctions(form),
		buildFunction(
			name,
			takesNetwork ? [buildNetworkParameter(form, steps, name)] : [],
		),
	]);
	const id = buildNodeId(added, name, listTakenIds(added, place.block));
	const kept = keepLowerReading(
		form,
		insertNode(added, place, {
			kind: "call",
			id,
			function: name,
			...(via !== undefined && { input: { ...read, attributes: [via] } }),
		}),
		steps,
		place,
		takesNetwork ? parameterType(NETWORK_PARAMETER) : undefined,
		undefined,
		signatures,
	);
	return "blockedBy" in kept ? kept : { form: kept, id, name };
}

/** The form with a new function that takes a network and gives it back. */
export function addFunction(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
): {
	form: WorkflowForm;
	name: string;
} {
	const name = suggestFunctionName(form);
	return {
		form: withFunctions(form, [
			...readFunctions(form),
			buildFunction(name, [buildNetworkParameter(form, steps, name)]),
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

// The call without the first `Network` it gave, by `input` or by the name `parameter`.
const withoutNetwork = (
	node: WorkflowCallNode,
	parameter: string,
): WorkflowCallNode => {
	const { [parameter]: _, ...others } = node.arguments ?? {};
	return withArguments(withoutInput(node), others);
};

const findInputParameter = (held: WorkflowFunction | undefined) => {
	const [first] = held?.parameters ?? [];
	return first?.type === NETWORK_TYPE ? first.name : undefined;
};

/** The name of a function's first parameter when it is a `Network`: the one a call gives as its `input`. */
export const findNetworkParameter = (
	form: WorkflowForm,
	name: string,
): string | undefined => findInputParameter(findFunction(form, name));

/** The network parameter the step `id` reads by position: its function's, for the first step of the function. */
export function findPositionalNetwork(
	form: WorkflowForm,
	id: string,
): string | undefined {
	const place = findPlace(form, id);
	return place?.block.function === undefined ||
		place.block.owner !== null ||
		place.index !== 0
		? undefined
		: findNetworkParameter(form, place.block.function);
}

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
 * call drops the network it gave, by `input` or by name, once that parameter is no longer
 * a `Network`, moves an `input` to the parameter's name once it is no longer the first, and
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
	const isStillNetwork = findFunction(changed, name)?.parameters.some(
		(parameter) => parameter.name === before && parameter.type === NETWORK_TYPE,
	);
	return changeCalls(changed, name, (node) => {
		let call = node;
		if (before !== undefined && !isStillNetwork)
			call = withoutNetwork(node, before);
		else if (before !== undefined && node.input !== undefined)
			call = withArguments(withoutInput(node), {
				...node.arguments,
				[before]: node.input,
			});
		const given = call.arguments ?? {};
		if (after === undefined || !Object.hasOwn(given, after)) return call;
		const { [after]: input, ...others } = given;
		return { ...withArguments(call, others), input };
	});
}

/** Adds a parameter under a free name before the first one with a default. */
export const addParameter = (form: WorkflowForm, fn: string): WorkflowForm =>
	changeSignature(form, fn, (held) => {
		const taken = new Set([
			...held.parameters.map((parameter) => parameter.name),
			...listClaimedNames(form, []),
		]);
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

// Whether a parameter of `type` can hold `value` as its default. A name no catalog type
// has is an Enum's, whose values are texts.
function isDefaultOf(type: string, value: WorkflowValue): boolean {
	if (value === null) return type !== NETWORK_TYPE;
	switch (type) {
		case NETWORK_TYPE:
			return false;
		case "bool":
			return typeof value === "boolean";
		case "int":
			return typeof value === "number" && Number.isInteger(value);
		case "float":
			return typeof value === "number";
		default:
			return typeof value === "string";
	}
}

/** Retypes a parameter, keeping its default only where the new type can hold it. */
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
				const { default: value, ...rest } = parameter;
				return value !== undefined && isDefaultOf(type, value)
					? { ...rest, type, default: value }
					: { ...rest, type };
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

const BRANCHES: ReadonlySet<string> = new Set(["body", "then", "otherwise"]);

export type ParameterRemoval =
	| { form: WorkflowForm }
	| { blockedBy: string; by: "node" | "result" };

/**
 * Removes a parameter and each call's value for it. `blockedBy` names the first step of
 * the function that reads it, a loop whose stop test does (`by: "node"`), or the function
 * when only its result does (`by: "result"`).
 */
export function removeParameter(
	form: WorkflowForm,
	fn: string,
	name: string,
): ParameterRemoval {
	const held = findFunction(form, fn);
	if (held === undefined) return { form };
	const reader = listNodes({ ...form, steps: held.steps, functions: [] }).find(
		(node) =>
			Object.entries(node).some(
				([key, value]) => !BRANCHES.has(key) && readsParam(value, name),
			) ||
			(node.kind === "loop_until" &&
				listFinishedWhen(node).some((test) => readsParam(test, name))),
	);
	if (reader !== undefined) return { blockedBy: reader.id, by: "node" };
	if (readsParam(held.result, name)) return { blockedBy: fn, by: "result" };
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

/**
 * Sets what a call's first `Network` parameter reads; undefined reads what flows in. A
 * call that gives it by name keeps it there.
 */
export const setCallInput = (
	form: WorkflowForm,
	callId: string,
	value: WorkflowValue | undefined,
): WorkflowForm => {
	const call = findNode(form, callId);
	const named =
		call?.kind === "call" ? findNamedCallInput(form, call) : undefined;
	if (named !== undefined) return setCallArgument(form, callId, named, value);
	return updateNode(form, callId, (node) => {
		if (node.kind !== "call") return node;
		return value === undefined ? withoutInput(node) : { ...node, input: value };
	});
};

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

// The fields of a node that take a plain value, or hold nodes of their own: a loop's
// `max_passes` and a stop test's `value` take one as well as a reference.
const PLAIN_FIELDS: ReadonlySet<string> = new Set([
	"keywords",
	"arguments",
	"body",
	"then",
	"otherwise",
	"max_passes",
	"value",
]);

// Whether `condition` has a read `isRead` names where only a reference can stand: the
// condition, a test in All, Any or Not, and the left of a comparison. The right of a
// comparison takes a plain value where it is exactly the read and the left is a reference.
function readsInCondition(
	condition: unknown,
	isRead: (reference: Reference) => boolean,
): boolean {
	const readsAnywhere = (value: unknown) => listReads(value).some(isRead);
	if (!isValueObject(condition) || readReference(condition) !== undefined)
		return readsAnywhere(condition);
	if ("$not" in condition) return readsInCondition(condition.$not, isRead);
	for (const join of ["$all", "$any"] as const)
		if (join in condition)
			return Array.isArray(condition[join])
				? condition[join].some((part) => readsInCondition(part, isRead))
				: readsAnywhere(condition[join]);
	if ("$compare" in condition && isValueObject(condition.$compare)) {
		const { left, right } = condition.$compare;
		const takesPlainRight =
			readReference(right) !== undefined && readReference(left) !== undefined;
		return readsAnywhere(left) || (!takesPlainRight && readsAnywhere(right));
	}
	return readsAnywhere(condition);
}

const readsInReferenceFields = (
	node: object,
	isRead: (reference: Reference) => boolean,
) =>
	Object.entries(node).some(([key, field]) =>
		PLAIN_FIELDS.has(key)
			? false
			: key === "condition"
				? readsInCondition(field, isRead)
				: listReads(field).some(isRead),
	);

// The id of the first of `nodes`, or of a loop whose stop test, with a read `isRead` names
// where only a reference can stand.
const findReferenceOnlyRead = (
	nodes: readonly IdNode[],
	isRead: (reference: Reference) => boolean,
): string | undefined =>
	nodes.find(
		(node) =>
			readsInReferenceFields(node, isRead) ||
			(node.kind === "loop_until" &&
				node.body.some(
					(inner) =>
						inner.kind === "finished_when" &&
						readsInReferenceFields(inner, isRead),
				)),
	)?.id;

// The function whose result, or the node with a field other than a keyword or an
// argument, reads what the node `id` gives; only a reference can stand there.
function findReferenceOnlyReader(
	form: WorkflowForm,
	id: string,
): string | undefined {
	return (
		findResultReader(form, id) ??
		findReferenceOnlyRead(
			listNodes(form),
			(reference) => reference.kind === "output" && reference.step === id,
		)
	);
}

// The function whose result, else the last node, the innermost of those nested, reads a
// field of what the node `id` gives: a plain value or a `$param` or `$var` carries none,
// so no read can follow it.
function findAttributeReader(
	form: WorkflowForm,
	id: string,
): string | undefined {
	const readsField = (read: Reference) =>
		read.kind === "output" && read.step === id && read.attributes.length > 0;
	return (
		readFunctions(form).find((held) => listReads(held.result).some(readsField))
			?.name ??
		listNodes(form)
			.filter((node) => listReads(node).some(readsField))
			.at(-1)?.id
	);
}

const LOOP_READS: ReadonlySet<Reference["kind"]> = new Set([
	"loop_input",
	"loop_item",
	"pass_number",
]);

const isLoopNode = (value: ValueObject) =>
	value.kind === "loop_until" || value.kind === "for_each";

// `value` with each read of what lies outside the nodes `inside` replaced. A loop's own
// reads in its body read inside.
function mapOutsideReads(
	value: unknown,
	inside: ReadonlySet<string>,
	replace: (reference: Reference, value: WorkflowValue) => unknown,
	isInLoop = false,
): unknown {
	if (Array.isArray(value))
		return value.map((item) =>
			mapOutsideReads(item, inside, replace, isInLoop),
		);
	if (!isValueObject(value)) return value;
	const reference = readReference(value);
	if (reference !== undefined) {
		const isInside =
			(reference.kind === "output" && inside.has(reference.step)) ||
			reference.kind === "param" ||
			(isInLoop && LOOP_READS.has(reference.kind));
		return isInside ? value : replace(reference, value as WorkflowValue);
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, field]) => [
			key,
			mapOutsideReads(
				field,
				inside,
				replace,
				isInLoop || (key === "body" && isLoopNode(value)),
			),
		]),
	);
}

function nameParameter(reference: Reference, taken: ReadonlySet<string>) {
	const word = (
		reference.kind === "output"
			? [reference.step, ...reference.attributes].join("_")
			: reference.kind === "var" || reference.kind === "param"
				? reference.name
				: reference.kind === "loop_input"
					? NETWORK_PARAMETER.name
					: reference.kind === "loop_item"
						? "item"
						: reference.kind
	)
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "_");
	return takeName(isParameterName(word) ? word : NEW_PARAMETER_NAME, taken);
}

function takeName(base: string, taken: ReadonlySet<string>) {
	let name = base;
	for (let count = 2; taken.has(name); count += 1) name = `${base}_${count}`;
	return name;
}

// The parameter type of what `reference` reads; undefined where no parameter can hold it,
// as a network input, which only a Load reads, a model, or a value that may be null.
function typeOfRead(
	reference: Reference,
	scope: Scope,
	form: WorkflowForm,
): string | undefined {
	if (reference.kind === "var") {
		const type = form.variables.find(
			(variable) => variable.name === reference.name,
		)?.type;
		return type === "NetworkRef" ? undefined : type;
	}
	if (reference.kind === "pass_number") return "int";
	const type = referenceType(reference, scope, form.variables);
	return type === undefined || type.is_nullable || type.kind === "unknown"
		? undefined
		: PARAMETER_TYPE_OF_KIND[type.kind];
}

// The generated module imports each step's function and the loops' by their Python
// names, which a function's name must not take. The catalog names no step's function,
// so the last part of its name stands in for it.
const listImportNames = (
	steps: readonly WorkflowStepDescription[],
): Set<string> =>
	new Set([
		...LOOP_FUNCTION_NAMES,
		...steps.map((step) =>
			(step.name.split(".").at(-1) ?? step.name).replaceAll("_", "-"),
		),
	]);

// Each step a `$previous` in `value` reads.
function listPreviousReads(
	value: unknown,
): Extract<Reference, { kind: "output" }>[] {
	if (Array.isArray(value)) return value.flatMap(listPreviousReads);
	if (!isValueObject(value)) return [];
	if ("$previous" in value) {
		const read = readReference(value.$previous);
		return read?.kind === "output" ? [read] : [];
	}
	return Object.values(value).flatMap(listPreviousReads);
}

// The name the generated module gives a read of a step as it was a pass before.
const namePrevious = (read: Extract<Reference, { kind: "output" }>) =>
	[`previous_${read.step.replaceAll("-", "_")}`, ...read.attributes].join("_");

const listPreviousNames = (value: unknown): string[] =>
	listPreviousReads(value).map(namePrevious);

const python = (name: string) => name.replaceAll("-", "_");

// The names a function's parameters hold, which the generated module may claim for nothing.
const listParameterNames = (form: WorkflowForm): Set<string> =>
	new Set(
		readFunctions(form).flatMap((held) =>
			held.parameters.map((parameter) => parameter.name),
		),
	);

// Whether the node `id` of `form` would claim a name some function's parameter holds.
function claimsParameterName(form: WorkflowForm, id: string): boolean {
	const node = findNode(form, id);
	if (node === undefined) return false;
	const parameters = listParameterNames(form);
	const isLoop = node.kind === "loop_until" || node.kind === "for_each";
	return [
		`${python(id)}_output`,
		...(isLoop ? [`${python(id)}_pass`] : []),
		...(node.kind === "loop_until" ? listPreviousNames(node.body) : []),
		...listNodes(form).flatMap((loop) =>
			loop.kind === "loop_until"
				? listPreviousReads(loop.body)
						.filter((read) => read.step === id)
						.map(namePrevious)
				: [],
		),
	].some((name) => parameters.has(name));
}

// The names a parameter cannot take, since the generated module claims them: the
// workflow's, a function's (`added` is one about to be), a step's output and a loop's
// pass function, what a loop's test reads of the pass before, those every loop's body
// takes, `abs`, `run_function` and each function a step imports.
function listClaimedNames(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	added?: string,
): Set<string> {
	const nodes = listNodes(form);
	return new Set([
		python(form.name),
		...readFunctions(form).map((held) => python(held.name)),
		...(added === undefined ? [] : [python(added)]),
		...nodes.map((node) => `${python(node.id)}_output`),
		...nodes
			.filter((node) => node.kind === "loop_until" || node.kind === "for_each")
			.map((node) => `${python(node.id)}_pass`),
		...nodes.flatMap((node) =>
			node.kind === "loop_until" ? listPreviousNames(node.body) : [],
		),
		...LOOP_BODY_NAMES,
		"abs",
		"run_function",
		...[...listImportNames(steps)].map(python),
	]);
}

// Whether a value in `value` reads the node `id` as it was a pass before.
function readsPreviousOf(value: unknown, id: string): boolean {
	if (Array.isArray(value))
		return value.some((item) => readsPreviousOf(item, id));
	if (!isValueObject(value)) return false;
	if ("$previous" in value) {
		const read = readReference(value.$previous);
		if (read?.kind === "output" && read.step === id) return true;
	}
	return Object.values(value).some((field) => readsPreviousOf(field, id));
}

/**
 * Turns a workflow's step or frame into a function, and puts a call of it in its place
 * under the node's id, so what read the node reads the call. Each value it read from
 * outside becomes a parameter the call gives, and a network flowing into it the first,
 * `net`; its output is the result. Undefined unless the call is sure to read and give
 * what the node did: so where a value it reads can be no parameter or has no known
 * type, where it is a step the catalog lacks, where it reads by position what is not a
 * network, and where a loop's test reads it as it was a pass before, which the server
 * takes only of a step, and where the workflow holds the name a call imports.
 */
export function makeFunction(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	id: string,
	signatures: Signatures,
): { form: WorkflowForm; callId: string; name: string } | undefined {
	const node = findNode(form, id);
	const place = findPlace(form, id);
	if (
		node === undefined ||
		node.kind === "call" ||
		place === undefined ||
		place.block.function !== undefined ||
		(node.kind === "step" && findStep(steps, node.step) === undefined) ||
		readsPreviousOf(form, id) ||
		findFrameNameClash(form, "call") !== undefined
	)
		return undefined;
	const inside = new Set(listIds({ ...form, steps: [node], functions: [] }));
	const { type } = findFlowingAt(form, steps, place, signatures);
	if (
		type !== undefined &&
		type.kind !== "network" &&
		readsPreviousIn(
			form,
			node,
			(held) =>
				findStep(steps, held.step) === undefined ||
				readsByPosition(held, steps),
		)
	)
		return undefined;
	const readsFlowing =
		type?.kind === "network" &&
		(node.kind !== "step" || readsByPosition(node, steps));
	const scope = findScope(form, steps, id, signatures) ?? { outputs: [] };
	const name = suggestFunctionName(
		form,
		id,
		new Set([
			...listImportNames(steps),
			...[...listClaimedNames(form, steps), ...listParameterNames(form)].map(
				(claimed) => claimed.replaceAll("_", "-"),
			),
		]),
	);
	const taken = listTakenIds(form, functionBlock(name));
	const names = new Map<string, string>();
	const inners = listNodes({ ...form, steps: [node], functions: [] });
	const held = listParameterNames(form);
	for (const inner of inners)
		if (inner.id === id || RESERVED_IN_FUNCTION.includes(inner.id)) {
			const reads = inners.flatMap((loop) =>
				loop.kind === "loop_until"
					? listPreviousReads(listFinishedWhen(loop))
							.filter((read) => read.step === inner.id)
							.map((read) => read.attributes)
					: [],
			);
			const next = buildNodeId(
				form,
				inner.id,
				taken,
				inner.kind,
				reads,
				new Set([...held, python(name)]),
			);
			taken.add(next);
			names.set(inner.id, next);
		}
	const claimed = listClaimedNames(form, steps, name);
	for (const inner of inners) {
		const next = names.get(inner.id);
		if (next !== undefined) {
			claimed.add(`${python(next)}_output`);
			if (inner.kind === "loop_until" || inner.kind === "for_each")
				claimed.add(`${python(next)}_pass`);
		}
		if (inner.kind === "loop_until")
			for (const read of listPreviousReads(inner.body))
				claimed.add(
					namePrevious({ ...read, step: names.get(read.step) ?? read.step }),
				);
	}
	let parameters: WorkflowFunctionParameter[] = readsFlowing
		? [
				{
					...NETWORK_PARAMETER,
					name: takeName(NETWORK_PARAMETER.name, claimed),
				},
			]
		: [];
	const given: Record<string, WorkflowValue> = {};
	const named = new Map<string, string>();
	let isParameterless = false;
	const mapped = mapOutsideReads(node, inside, (reference, value) => {
		const key = JSON.stringify(value);
		let name = named.get(key);
		if (name === undefined) {
			name = nameParameter(
				reference,
				new Set([...claimed, ...parameters.map((parameter) => parameter.name)]),
			);
			named.set(key, name);
			const type = typeOfRead(reference, scope, form);
			if (type === undefined) isParameterless = true;
			parameters.push({ name, type: type ?? NEW_PARAMETER_TYPE });
			given[name] = value;
		}
		return { $param: name };
	}) as IdNode;
	if (isParameterless) return undefined;
	// A step's named input is the parameter a call gives by position.
	const input =
		!readsFlowing && mapped.kind === "step"
			? readReference(mapped.input)
			: undefined;
	if (input?.kind === "param")
		parameters = [
			...parameters.filter((parameter) => parameter.name === input.name),
			...parameters.filter((parameter) => parameter.name !== input.name),
		];
	const innerId = names.get(id) ?? id;
	let body: unknown = mapped;
	for (const [from, to] of names) body = renameOutputReads(body, from, to);
	const made: WorkflowFunction = {
		name,
		parameters,
		steps: renameNodeIds([body as IdNode], names),
		result: { $output: innerId },
	};
	const inputName = readsFlowing ? undefined : findInputParameter(made);
	const { [inputName ?? ""]: callInput, ...others } = given;
	const call: WorkflowCallNode = withArguments(
		{
			kind: "call",
			id,
			function: name,
			...(inputName !== undefined && { input: callInput }),
		},
		others,
	);
	return {
		form: withFunctions(
			updateNode(form, id, () => call),
			[...readFunctions(form), made],
		),
		callId: id,
		name,
	};
}

function putParamReads(
	value: unknown,
	values: ReadonlyMap<string, WorkflowValue>,
): unknown {
	if (Array.isArray(value))
		return value.map((item) => putParamReads(item, values));
	if (!isValueObject(value)) return value;
	const reference = readReference(value);
	if (reference?.kind === "param") return values.get(reference.name) ?? null;
	return Object.fromEntries(
		Object.entries(value).map(([key, field]) => [
			key,
			putParamReads(field, values),
		]),
	);
}

function renameNodeIds(
	nodes: readonly WorkflowNode[],
	names: ReadonlyMap<string, string>,
): WorkflowNode[] {
	return mapNodes(nodes, (node) =>
		hasId(node) ? { ...node, id: names.get(node.id) ?? node.id } : node,
	);
}

// `value` with each read of the node `id` reading `gives` instead, a field of it reading
// that field of what `gives` names.
function pointReadsAt<T>(value: T, id: string, gives: unknown): T {
	if (Array.isArray(value))
		return value.map((item) => pointReadsAt(item, id, gives)) as T;
	if (!isValueObject(value)) return value;
	const reference = readReference(value);
	if (reference?.kind === "output" && reference.step === id) {
		const given = readReference(gives);
		if (given?.kind === "output")
			return buildReferenceValue({
				...given,
				attributes: [...given.attributes, ...reference.attributes],
			}) as T;
		return reference.attributes.length === 0 ? (gives as T) : value;
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, field]) => [
			key,
			pointReadsAt(field, id, gives),
		]),
	) as T;
}

// `next` with the node at `place` reading `gives` by name, where it read by position and
// what it would read there now is not `gives`; undefined where no value can name it.
function pinInlinedReader(
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	place: Place,
	reader: IdNode | undefined,
	gives: WorkflowValue,
): WorkflowForm | undefined {
	if (
		reader === undefined ||
		JSON.stringify(nameFlowing(next, place)) === JSON.stringify(gives)
	)
		return next;
	const readsPrevious = (node: WorkflowNode) =>
		node.kind === "step" &&
		(findStep(steps, node.step) === undefined || readsByPosition(node, steps));
	const isRead =
		reader.kind === "call"
			? readsCallByPosition(next, reader)
			: reader.kind === "loop_until" ||
				readsPreviousIn(next, reader, readsPrevious);
	if (!isRead) return next;
	if (readReference(gives) === undefined) return undefined;
	switch (reader.kind) {
		case "step":
		case "call":
			return updateNode(next, reader.id, (node) => ({ ...node, input: gives }));
		case "for_each":
			return updateNode(next, reader.id, (node) => ({ ...node, start: gives }));
		default:
			return undefined;
	}
}

// `form` with `node`, first in a copied body, reading `input` wherever it read by
// position the function's first `Network`; undefined where it cannot, as a loop until,
// or an If with an empty branch, which gives on what flows in.
function pinEntry(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	node: IdNode | undefined,
	input: WorkflowValue,
): WorkflowForm | undefined {
	switch (node?.kind) {
		case undefined:
			return form;
		case "step":
			return node.input === undefined &&
				(findStep(steps, node.step) === undefined ||
					readsByPosition(node, steps))
				? updateNode(form, node.id, (held) => ({ ...held, input }))
				: form;
		case "call":
			return readsCallByPosition(form, node)
				? updateNode(form, node.id, (held) => ({ ...held, input }))
				: form;
		case "for_each":
			return node.start == null
				? updateNode(form, node.id, (held) => ({ ...held, start: input }))
				: form;
		case "loop_until":
			return undefined;
		case "condition":
			return [node.then, node.otherwise].reduce<WorkflowForm | undefined>(
				(pinned, branch) => {
					const [first] = listShown(branch);
					return pinned === undefined || first === undefined
						? undefined
						: pinEntry(pinned, steps, first, input);
				},
				form,
			);
	}
}

/**
 * Why an inline is refused, with what `blockedBy` names:
 * - `entry`: the call, whose input cannot reach the copy's first node;
 * - `reader`: the node after the call, which reads it by position where no value can
 *   name the result;
 * - `last`: the frame whose block the call ends, which would give the copy's last
 *   output where that is not the result;
 * - `loop`: a loop of the function whose body reads a parameter the call gives a read,
 *   which a loop's body cannot see from outside it.
 * - `value`: a function's result, or a field of a node that takes only a reference,
 *   which reads the call where the copy gives a plain value; or a node that reads a
 *   field of what the call gives where the copy gives no output;
 * - `name`: the call, whose copy would take a name the generated module already gives
 *   another, as a loop test's read of the pass before does, or a function's parameter holds;
 * - `unbound`: the call, which gives no value for a parameter that has no default.
 */
export interface InlineBlocked {
	blockedBy: string;
	reason: "entry" | "reader" | "last" | "loop" | "value" | "name" | "unbound";
}

/**
 * Puts a copy of the function's steps in place of the call `callId`, under fresh ids,
 * each parameter read as the call gives it, else as its default; the first `Network` as
 * the call's input, else what flows in. Whatever read the call reads what the result
 * names, the node after it by name where it read by position. Refused unless the copy
 * is sure to read and give what the call did (`InlineBlocked`).
 */
export function inlineCall(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[],
	callId: string,
): { form: WorkflowForm } | InlineBlocked {
	const call = findNode(form, callId);
	const place = findPlace(form, callId);
	const held =
		call?.kind === "call" ? findFunction(form, call.function) : undefined;
	if (call?.kind !== "call" || held === undefined || place === undefined)
		return { form };
	const block = listShown(getBlock(form, place.block));
	if (place.block.owner !== null && place.index === block.length - 1) {
		const last = listShown(held.steps).at(-1);
		const result = readReference(held.result);
		if (
			last === undefined ||
			result?.kind !== "output" ||
			result.step !== last.id ||
			result.attributes.length > 0
		)
			return { blockedBy: place.block.owner, reason: "last" };
	}
	const inputName = findInputParameter(held);
	const givenByName = (name: string) =>
		call.arguments !== undefined && Object.hasOwn(call.arguments, name);
	const entry =
		inputName === undefined
			? undefined
			: givenByName(inputName)
				? call.arguments?.[inputName]
				: call.input;
	const values = new Map<string, WorkflowValue>();
	for (const parameter of held.parameters) {
		const value = givenByName(parameter.name)
			? call.arguments?.[parameter.name]
			: parameter.name === inputName
				? (entry ?? nameFlowing(form, place))
				: parameter.default;
		if (value !== undefined) values.set(parameter.name, value);
	}
	const unbound = held.parameters.find(
		(parameter) =>
			!values.has(parameter.name) && !Object.hasOwn(parameter, "default"),
	);
	if (unbound !== undefined) return { blockedBy: callId, reason: "unbound" };
	const loop = listNodes({ ...form, steps: held.steps, functions: [] }).find(
		(node) =>
			(node.kind === "loop_until" || node.kind === "for_each") &&
			listReads(node.body).some(
				(read) =>
					read.kind === "param" && listReads(values.get(read.name)).length > 0,
			),
	);
	if (loop !== undefined) return { blockedBy: loop.id, reason: "loop" };
	const plain = findReferenceOnlyRead(
		listNodes({ ...form, steps: held.steps, functions: [] }),
		(read) =>
			read.kind === "param" &&
			values.has(read.name) &&
			readReference(values.get(read.name)) === undefined,
	);
	if (plain !== undefined) return { blockedBy: plain, reason: "value" };
	const taken = listTakenIds(form, place.block);
	const names = new Map<string, string>();
	for (const inner of listNodes({
		...form,
		steps: held.steps,
		functions: [],
	})) {
		const next = buildNodeId(form, inner.id, taken, inner.kind);
		taken.add(next);
		names.set(inner.id, next);
	}
	const copy = (value: unknown) => {
		let renamed = putParamReads(value, values);
		for (const [from, to] of names)
			renamed = renameOutputReads(renamed, from, to);
		return renamed;
	};
	const nodes = listShown(
		renameNodeIds(copy(held.steps) as WorkflowNode[], names) as IdNode[],
	);
	let next: WorkflowForm | undefined = replaceNode(form, callId, nodes);
	if (
		entry !== undefined &&
		JSON.stringify(entry) !== JSON.stringify(nameFlowing(form, place))
	)
		next = pinEntry(next, steps, nodes[0], entry);
	if (next === undefined) return { blockedBy: callId, reason: "entry" };
	const gives = copy(held.result) as WorkflowValue;
	if (readReference(gives) === undefined) {
		const holder = findReferenceOnlyReader(form, callId);
		if (holder !== undefined) return { blockedBy: holder, reason: "value" };
	}
	if (readReference(gives)?.kind !== "output") {
		const projector = findAttributeReader(form, callId);
		if (projector !== undefined)
			return { blockedBy: projector, reason: "value" };
	}
	const reader = block[place.index + 1];
	const pinned = pinInlinedReader(
		next,
		steps,
		{ ...place, index: place.index + nodes.length },
		reader,
		gives,
	);
	if (pinned === undefined)
		return { blockedBy: reader?.id ?? callId, reason: "reader" };
	const result: WorkflowForm = {
		...pinned,
		steps: pointReadsAt(pinned.steps, callId, gives),
		...(pinned.functions !== undefined && {
			functions: pinned.functions.map((fn) => ({
				...fn,
				steps: pointReadsAt(fn.steps, callId, gives),
				result: pointReadsAt(fn.result, callId, gives),
			})),
		}),
	};
	const isClashing = [...names.values()].some((id) => {
		const copied = findNode(result, id);
		return (
			copied !== undefined &&
			(findNameClash(result, id, copied.kind, id) !== undefined ||
				claimsParameterName(result, id))
		);
	});
	return isClashing ? { blockedBy: callId, reason: "name" } : { form: result };
}
