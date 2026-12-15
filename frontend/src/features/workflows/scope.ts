import type { WorkflowFinishedWhenNode } from "@tz-ps-conductor/sdk/generated/model/workflowFinishedWhenNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowFunctionParameter } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionParameter";
import type { WorkflowFunctionSignature } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionSignature";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { NETWORK_TYPE } from "@/features/workflows/constants";
import {
	addFinishedWhen,
	findNode,
	getBlock,
	insertNode,
	listFinishedWhen,
	listIds,
	listNodes,
	listShown,
	type Place,
} from "@/features/workflows/form";
import { findStep } from "@/features/workflows/steps";
import {
	listReads,
	type Reference,
	readReference,
} from "@/features/workflows/values";

export interface ScopeOutput {
	id: string;
	type: WorkflowStepValueType;
	isFrame?: boolean;
}

export interface ScopeParam {
	name: string;
	type: WorkflowStepValueType;
}

/** What a value of one node may read besides the inputs, as the server's check rules it. */
export interface Scope {
	outputs: ScopeOutput[];
	// Set only inside a function, whose nodes read its parameters and never the inputs.
	params?: readonly ScopeParam[];
	// Set only in a loop body.
	loopInput?: WorkflowStepValueType;
	// Set only in the body of a for each, and not in a loop inside it.
	loopItem?: WorkflowStepValueType;
	// Set only in the body of a loop until: the steps of that body, whose pass before its
	// test may read. The server reads only a step that keeps a record of each pass, which
	// the catalog does not say, so every step of the body is offered.
	previousSteps?: readonly string[];
	// Set only in a loop body: each keyword of the call of a loop whose body holds the node,
	// naming that loop. The generated code passes an input the body reads to that call
	// beside its own keywords, so the server refuses an input of such a name there.
	loopKeywords?: Readonly<Record<string, string>>;
}

const LOOP_KEYWORDS = {
	loop_until: ["start", "max_passes", "on_limit", "id"],
	for_each: ["start", "items", "id"],
} as const;

const addLoopKeywords = (
	scope: Scope,
	loop: { kind: keyof typeof LOOP_KEYWORDS; id: string },
): Readonly<Record<string, string>> => ({
	...scope.loopKeywords,
	...Object.fromEntries(
		LOOP_KEYWORDS[loop.kind].map((name) => [name, loop.id]),
	),
});

export const UNKNOWN_TYPE: WorkflowStepValueType = Object.freeze({
	kind: "unknown",
	is_nullable: false,
});

const BOOLEAN: WorkflowStepValueType = { kind: "boolean", is_nullable: false };

const INTEGER: WorkflowStepValueType = { kind: "integer", is_nullable: false };

/**
 * The `LoopResult[T]` a loop that carries on at its limit gives. The catalog names no
 * model's class, so only this mark tells it from a model of the same fields, and the
 * server takes it for nothing but a `LoopResult` of the same `T`.
 */
interface LoopResultType extends WorkflowStepValueType {
	isLoopResult: true;
}

const isLoopResult = (type: WorkflowStepValueType) =>
	(type as Partial<LoopResultType>).isLoopResult === true;

const buildLoopResult = (value: WorkflowStepValueType): LoopResultType => ({
	kind: "model",
	is_nullable: false,
	fields: [
		{ name: "value", type: value },
		{ name: "is_converged", type: BOOLEAN },
	],
	isLoopResult: true,
});

const VARIABLE_KINDS: Record<string, WorkflowStepValueType["kind"]> = {
	NetworkRef: "network_ref",
	float: "number",
	int: "integer",
	bool: "boolean",
	str: "string",
};

/** The type of an input's value: any name the catalog's own types lack is an Enum's. */
export const variableType = (
	variable: WorkflowVariable,
): WorkflowStepValueType => ({
	kind: Object.hasOwn(VARIABLE_KINDS, variable.type)
		? (VARIABLE_KINDS[variable.type] ?? "enum")
		: "enum",
	is_nullable: false,
});

const NETWORK: WorkflowStepValueType = { kind: "network", is_nullable: false };

export const parameterType = (
	parameter: WorkflowFunctionParameter,
): WorkflowStepValueType =>
	parameter.type === NETWORK_TYPE
		? NETWORK
		: variableType({ name: parameter.name, type: parameter.type });

export interface CheckedSignature {
	signature: WorkflowFunctionSignature;
	// The function's form and each it calls, as JSON, in the form the check that gave
	// `signature` answered (`describeReach`).
	checked: string;
}

/** Each function's signature as the last check that answered gave it, by name. */
export type Signatures = ReadonlyMap<string, CheckedSignature>;

// The function `name` and each function it calls, directly or through another, as JSON:
// a change to any of them can change what it gives.
function describeReach(form: WorkflowForm, name: string): string {
	const reached: WorkflowFunction[] = [];
	const visit = (held: string) => {
		const found = form.functions?.find((each) => each.name === held);
		if (found === undefined || reached.includes(found)) return;
		reached.push(found);
		for (const node of listNodes({
			...form,
			steps: found.steps,
			functions: [],
		}))
			if (node.kind === "call") visit(node.function);
	};
	visit(name);
	return JSON.stringify(reached);
}

/** The signatures a check of `checked` answered, each with its function's form there. */
export const buildSignatures = (
	checked: WorkflowForm,
	answered: readonly WorkflowFunctionSignature[],
): Signatures =>
	new Map(
		answered.map((signature) => [
			signature.name,
			{ signature, checked: describeReach(checked, signature.name) },
		]),
	);

/**
 * The signature of the function `name`: as `signatures` give it while the forms of the
 * function and each it calls are the ones that check answered. Else its parameters as
 * the form types them, and an output not known. Undefined when the form holds no such
 * function. A first `Network` is the one parameter a call gives by position.
 */
export function describeSignature(
	form: WorkflowForm,
	name: string,
	signatures: Signatures = new Map(),
): WorkflowFunctionSignature | undefined {
	const held = form.functions?.find((each) => each.name === name);
	if (held === undefined) return undefined;
	const known = signatures.get(name);
	if (known !== undefined && known.checked === describeReach(form, name))
		return known.signature;
	return {
		name,
		parameters: held.parameters.map((parameter, index) => ({
			name: parameter.name,
			type: parameterType(parameter),
			is_required: !Object.hasOwn(parameter, "default"),
			is_keyword_only: index > 0 || parameter.type !== NETWORK_TYPE,
			...(Object.hasOwn(parameter, "default") && {
				default: parameter.default,
			}),
		})),
		output: UNKNOWN_TYPE,
	};
}

// What fills a number as Python's subclassing and its int-for-float rule allow.
const NUMBERS: Record<string, readonly string[]> = {
	number: ["number", "integer", "boolean"],
	integer: ["integer", "boolean"],
};

// The kinds of `bool | int | float | str | None`, the type of a set's amount.
const SCALAR_KINDS = new Set([
	"boolean",
	"integer",
	"number",
	"string",
	"enum",
]);

/**
 * What a value is wanted as: a type; `"scalar"`, any of bool, int, float, str or None;
 * `"operand"`, the amount of an add or scale, of a change or of a bound, which the server
 * reads only as an int or a float, never a bool; `"items"`, what a for each walks,
 * which the server takes only as a tuple of any length (the catalog describes such a
 * tuple as unknown, and a list or a tuple of fixed length as itself); or a test of the
 * type, as the side of a comparison is wanted (`isComparable`).
 */
export type Wants =
	| WorkflowStepValueType
	| "scalar"
	| "operand"
	| "items"
	| ((type: WorkflowStepValueType) => boolean);

const fieldOf = (type: WorkflowStepValueType | undefined, name: string) =>
	type?.fields?.find((field) => field.name === name)?.type;

const isSameShape = (
	a: WorkflowStepValueType,
	b: WorkflowStepValueType,
): boolean => {
	if (isLoopResult(a) || isLoopResult(b))
		return (
			isLoopResult(a) &&
			isLoopResult(b) &&
			isSameType(fieldOf(a, "value") ?? UNKNOWN_TYPE, fieldOf(b, "value"))
		);
	if (a.kind === "enum" && a.allowed_values && b.allowed_values)
		return (
			a.allowed_values.length === b.allowed_values.length &&
			a.allowed_values.every((value) => b.allowed_values?.includes(value))
		);
	if ((a.kind === "list" || a.kind === "tuple") && a.items && b.items)
		return (
			a.items.length === b.items.length &&
			a.items.every((item, index) => isSameType(item, b.items?.[index]))
		);
	return true;
};

// Python takes list[int] for list[float] as a different type, so the items must match.
const isSameType = (
	a: WorkflowStepValueType,
	b: WorkflowStepValueType | undefined,
): boolean =>
	b === undefined ||
	a.kind === "unknown" ||
	b.kind === "unknown" ||
	(a.kind === b.kind && a.is_nullable === b.is_nullable && isSameShape(a, b));

/**
 * Whether a value of `type` may fill one of `wants`, as the server's `is_assignable`
 * rules: an unknown type fits anything and takes anything, a value that may be null fits
 * only where null is wanted, and a boolean or whole number fits a number, except where
 * both may be null. List items and a choice's values must match; a model fits a model of
 * any fields, which the server tells apart by class, but a loop result only a loop
 * result of the same type.
 */
export function isFitting(
	type: WorkflowStepValueType | undefined,
	wants: Wants,
): boolean {
	if (type === undefined) return false;
	if (typeof wants === "function") return wants(type);
	if (wants === "items") return type.kind === "unknown";
	if (wants === "scalar")
		return type.kind === "unknown" || SCALAR_KINDS.has(type.kind);
	if (wants === "operand")
		return (
			type.kind === "unknown" ||
			(!type.is_nullable && (type.kind === "number" || type.kind === "integer"))
		);
	if (wants.kind === "unknown" || type.kind === "unknown") return true;
	if (type.is_nullable && !wants.is_nullable) return false;
	const kinds = type.is_nullable
		? [wants.kind]
		: (NUMBERS[wants.kind] ?? [wants.kind]);
	return kinds.includes(type.kind) && isSameShape(type, wants);
}

// The kinds the server's check orders, by exact type: an int or a float, and a str. A
// bool, which Python takes as an int, and an Enum of str have no order.
export const ORDER_FAMILIES: Record<string, string> = {
	number: "number",
	integer: "number",
	string: "string",
};

const findOrderFamily = (type: WorkflowStepValueType) =>
	type.is_nullable ? undefined : ORDER_FAMILIES[type.kind];

/**
 * Whether the server's check takes a read of `left` compared by `operator` with a read of
 * `right`: an ordering of two numbers or two texts, an equality of two types one of which
 * fits the other. A type unknown, or not known, takes any.
 */
export function isComparable(
	left: WorkflowStepValueType | undefined,
	operator: string | null,
	right: WorkflowStepValueType | undefined,
): boolean {
	if (operator === null || left === undefined || right === undefined)
		return true;
	if (operator !== "==" && operator !== "!=") {
		const known = [left, right].filter((side) => side.kind !== "unknown");
		if (known.some((side) => findOrderFamily(side) === undefined)) return false;
		if (known.length < 2) return true;
		return findOrderFamily(left) === findOrderFamily(right);
	}
	if (left.kind === "unknown" || right.kind === "unknown") return true;
	return isFitting(left, right) || isFitting(right, left);
}

/** Whether a read of `type` may be a count: a whole number, or a type not known. */
export const isWholeNumber = (type: WorkflowStepValueType): boolean =>
	type.kind === "unknown" || (type.kind === "integer" && !type.is_nullable);

/** The type a reference reads where `scope` says; undefined where it cannot read it. */
export function referenceType(
	reference: Reference | undefined,
	scope: Scope,
	variables: readonly WorkflowVariable[],
): WorkflowStepValueType | undefined {
	switch (reference?.kind) {
		case "var": {
			if (scope.params !== undefined) return undefined;
			const variable = variables.find((held) => held.name === reference.name);
			return variable === undefined ? undefined : variableType(variable);
		}
		case "output": {
			let type = scope.outputs.find(
				(output) => output.id === reference.step,
			)?.type;
			for (const attribute of reference.attributes)
				type = type?.kind === "unknown" ? type : fieldOf(type, attribute);
			return type;
		}
		case "param":
			return scope.params?.find((param) => param.name === reference.name)?.type;
		case "loop_input":
			return scope.loopInput;
		case "loop_item":
			return scope.loopItem;
		default:
			return undefined;
	}
}

// Visits every node with the scope it reads in, the workflow's first, then each
// function's; `owner` is the frame whose block holds it.
function walkScopes(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	visit: (
		node: WorkflowNode,
		scope: Scope,
		owner: string | null,
		flowing: WorkflowStepValueType | undefined,
	) => void,
	signatures?: Signatures,
) {
	const block = (
		nodes: readonly WorkflowNode[],
		start: Scope,
		given: WorkflowStepValueType | undefined,
		owner: string | null,
	): WorkflowStepValueType | undefined => {
		let scope = start;
		let flowing = given;
		for (const node of nodes) {
			visit(node, scope, owner, flowing);
			if (node.kind === "finished_when") continue;
			let gives: WorkflowStepValueType | undefined;
			switch (node.kind) {
				case "step":
					gives = findStep(steps, node.step)?.output ?? UNKNOWN_TYPE;
					break;
				case "call":
					gives = describeSignature(form, node.function, signatures)?.output;
					break;
				case "loop_until": {
					const loopInput = flowing ?? UNKNOWN_TYPE;
					const previousSteps = node.body.flatMap((held) =>
						held.kind === "step" ? [held.id] : [],
					);
					block(
						node.body,
						{
							outputs: [],
							...(scope.params !== undefined && { params: scope.params }),
							loopInput,
							previousSteps,
							loopKeywords: addLoopKeywords(scope, node),
						},
						loopInput,
						node.id,
					);
					gives =
						node.on_limit === "stop" ? loopInput : buildLoopResult(loopInput);
					break;
				}
				case "for_each": {
					const loopInput =
						(node.start == null
							? flowing
							: referenceType(
									readReference(node.start),
									scope,
									form.variables,
								)) ?? UNKNOWN_TYPE;
					const items = referenceType(
						readReference(node.items),
						scope,
						form.variables,
					);
					const loopItem = items?.items?.[0] ?? UNKNOWN_TYPE;
					block(
						node.body,
						{
							outputs: [],
							...(scope.params !== undefined && { params: scope.params }),
							loopInput,
							loopItem,
							loopKeywords: addLoopKeywords(scope, node),
						},
						loopInput,
						node.id,
					);
					gives = loopInput;
					break;
				}
				case "condition":
					gives = block(node.then, scope, flowing, node.id);
					block(node.otherwise, scope, flowing, node.id);
					break;
			}
			const type = gives ?? UNKNOWN_TYPE;
			scope = {
				...scope,
				outputs: [
					...scope.outputs,
					{ id: node.id, type, isFrame: node.kind !== "step" },
				],
			};
			flowing = type;
		}
		return flowing;
	};
	block(form.steps, { outputs: [] }, undefined, null);
	for (const held of form.functions ?? []) {
		const params = held.parameters.map((parameter) => ({
			name: parameter.name,
			type: parameterType(parameter),
		}));
		const first = held.parameters[0];
		block(
			held.steps,
			{ outputs: [], params },
			first?.type === NETWORK_TYPE ? NETWORK : undefined,
			null,
		);
	}
}

/**
 * The scope of the node `id`, walked as the server's check walks the form: a loop body
 * reads only its own steps and its loop; a frame is read by its own id, never by the
 * steps inside it. Undefined when the form holds no such node.
 */
export function findScope(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
	signatures?: Signatures,
): Scope | undefined {
	let found: Scope | undefined;
	walkScopes(
		form,
		steps,
		(node, scope) => {
			if (node.kind !== "finished_when" && node.id === id) found = scope;
		},
		signatures,
	);
	return found;
}

// No node id takes a control character, so the probe never meets one.
const PROBE = "\u0000probe";

/**
 * The type that flows into a node put at `place`, the scope it reads in, and the id of
 * the node above it in its block. At a loop body's start the loop input flows in; at the
 * workflow's, nothing.
 */
export function findFlowingAt(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	place: Place,
	signatures?: Signatures,
): {
	type: WorkflowStepValueType | undefined;
	scope: Scope;
	above: string | undefined;
} {
	const probed = insertNode(form, place, {
		kind: "step",
		id: PROBE,
		step: PROBE,
	});
	let type: WorkflowStepValueType | undefined;
	let scope: Scope = { outputs: [] };
	walkScopes(
		probed,
		steps,
		(node, read, __, flowing) => {
			if (node.kind !== "finished_when" && node.id === PROBE) {
				type = flowing;
				scope = read;
			}
		},
		signatures,
	);
	const above =
		place.index > 0
			? listShown(getBlock(form, place.block))[place.index - 1]?.id
			: undefined;
	return { type, scope, above };
}

/** Whether a loop whose body holds a node of `scope` takes `name` as its call's keyword. */
export const isLoopKeyword = (scope: Scope, name: string): boolean =>
	scope.loopKeywords !== undefined && Object.hasOwn(scope.loopKeywords, name);

/** The scope each finished-when test of the loop `id` reads in, in the order of its body. */
export function findFinishedWhenScopes(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
	signatures?: Signatures,
): Scope[] {
	const found: Scope[] = [];
	walkScopes(
		form,
		steps,
		(node, scope, owner) => {
			if (node.kind === "finished_when" && owner === id) found.push(scope);
		},
		signatures,
	);
	return found;
}

/**
 * The scope of a finished-when test at the end of the loop `id`'s body: every node of
 * the body. A test edited to read one moves after it (`setFinishedWhen`), so this is
 * what each of its tests may come to read.
 */
export function findTestScope(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
	signatures?: Signatures,
): Scope {
	return (
		findFinishedWhenScopes(addFinishedWhen(form, id), steps, id, signatures).at(
			-1,
		) ?? {
			outputs: [],
		}
	);
}

/**
 * Whether a value written as it is fills `type`, as the server's strict check takes it: a
 * whole number fills a number, and a bool fills neither. A value of any other shape is
 * left to the server.
 */
export function isLiteralFitting(
	value: unknown,
	type: WorkflowStepValueType,
): boolean {
	if (type.kind === "unknown") return true;
	if (value === null) return type.is_nullable;
	switch (typeof value) {
		case "boolean":
			return type.kind === "boolean";
		case "number":
			return (
				type.kind === "number" ||
				(type.kind === "integer" && Number.isInteger(value))
			);
		case "string":
			return type.kind === "enum"
				? (type.allowed_values?.includes(value) ?? true)
				: type.kind === "string";
		default:
			return true;
	}
}

/**
 * Whether what a pass of the loop `id` gives on, its body's last output and each stop
 * value, fits what flows into the loop, as the server's check requires of a loop and,
 * for its last output, of a for each.
 */
export function isLoopKept(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
	signatures?: Signatures,
): boolean {
	const loop = findNode(form, id);
	if (loop?.kind !== "loop_until" && loop?.kind !== "for_each") return true;
	const body = { owner: id, branch: "body" } as const;
	const start = findFlowingAt(
		form,
		steps,
		{ block: body, index: 0 },
		signatures,
	).type;
	if (start === undefined) return true;
	const last = findFlowingAt(
		form,
		steps,
		{ block: body, index: listShown(loop.body).length },
		signatures,
	).type;
	if (last !== undefined && !isFitting(last, start)) return false;
	if (loop.kind === "for_each") return true;
	const scopes = findFinishedWhenScopes(form, steps, id, signatures);
	return listFinishedWhen(loop).every((test, at) => {
		const reference = readReference(test.value);
		if (reference === undefined) return isLiteralFitting(test.value, start);
		const scope = scopes[at];
		const type =
			scope === undefined
				? undefined
				: referenceType(reference, scope, form.variables);
		return type === undefined || isFitting(type, start);
	});
}

/**
 * Whether both branches of the If `id` give one type, as the server's check requires. An
 * empty branch gives what flows into the If.
 */
export function isIfKept(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
	signatures?: Signatures,
): boolean {
	const node = findNode(form, id);
	if (node?.kind !== "condition") return true;
	const [then, otherwise] = (["then", "otherwise"] as const).map(
		(branch) =>
			findFlowingAt(
				form,
				steps,
				{
					block: { owner: id, branch },
					index: listShown(getBlock(form, { owner: id, branch })).length,
				},
				signatures,
			).type,
	);
	return (
		then === undefined || otherwise === undefined || isSameType(then, otherwise)
	);
}

export interface ReferenceOffer {
	reference: Reference;
	type: WorkflowStepValueType | undefined;
	group: "inputs" | "parameters" | "steps" | "loop";
	// The loop whose call takes this input's or parameter's name as a keyword, which its body cannot read.
	takenBy?: string;
}

/**
 * What a value may read where its scope says, those that fit `wants` apart from the
 * rest. Only a loop's finished-when test reads the pass number.
 */
export function listReferenceOffers(
	scope: Scope,
	variables: readonly WorkflowVariable[],
	wants?: Wants,
	options: { isLoopTest?: boolean } = {},
): { fitting: ReferenceOffer[]; other: ReferenceOffer[] } {
	const offers: ReferenceOffer[] = [
		...(scope.params === undefined
			? variables.map(
					(variable): ReferenceOffer => ({
						reference: { kind: "var", name: variable.name },
						type: variableType(variable),
						group: "inputs",
						takenBy: isLoopKeyword(scope, variable.name)
							? scope.loopKeywords?.[variable.name]
							: undefined,
					}),
				)
			: scope.params.map(
					(param): ReferenceOffer => ({
						reference: { kind: "param", name: param.name },
						type: param.type,
						group: "parameters",
						takenBy: isLoopKeyword(scope, param.name)
							? scope.loopKeywords?.[param.name]
							: undefined,
					}),
				)),
		...scope.outputs.flatMap((output): ReferenceOffer[] => [
			{
				reference: { kind: "output", step: output.id, attributes: [] },
				type: output.type,
				group: "steps",
			},
			...(output.type.kind === "model" ? (output.type.fields ?? []) : []).map(
				(field): ReferenceOffer => ({
					reference: {
						kind: "output",
						step: output.id,
						attributes: [field.name],
					},
					type: field.type,
					group: "steps",
				}),
			),
		]),
		...(scope.loopInput === undefined
			? []
			: [
					{
						reference: { kind: "loop_input" },
						type: scope.loopInput,
						group: "loop",
					} as const,
				]),
		...(scope.loopItem === undefined
			? []
			: [
					{
						reference: { kind: "loop_item" },
						type: scope.loopItem,
						group: "loop",
					} as const,
				]),
		...(options.isLoopTest
			? [
					{
						reference: { kind: "pass_number" },
						type: INTEGER,
						group: "loop",
					} as const,
				]
			: []),
	];
	const fits = (offer: ReferenceOffer) =>
		wants === undefined || isFitting(offer.type, wants);
	return {
		fitting: offers.filter(fits),
		other: offers.filter((offer) => !fits(offer)),
	};
}

/** Whether a reference reads, where `scope` says, a value that fits an `"operand"`. */
export const readsNumberIn =
	(scope: Scope, variables: readonly WorkflowVariable[]) =>
	(reference: Reference): boolean =>
		isFitting(referenceType(reference, scope, variables), "operand");

/** Whether `scope` reads `reference`. Only a loop's finished-when test reads the pass number. */
export function isReadable(
	scope: Scope,
	variables: readonly WorkflowVariable[],
	reference: Reference,
	isLoopTest = false,
): boolean {
	if (reference.kind === "pass_number") return isLoopTest;
	if (
		(reference.kind === "var" || reference.kind === "param") &&
		isLoopKeyword(scope, reference.name)
	)
		return false;
	return referenceType(reference, scope, variables) !== undefined;
}

/** What a test's side of `reference` reads: `referenceType`, and a whole number for the pass number. */
export const testedType = (
	reference: Reference,
	scope: Scope,
	variables: readonly WorkflowVariable[],
): WorkflowStepValueType | undefined =>
	reference.kind === "pass_number"
		? INTEGER
		: referenceType(reference, scope, variables);

/** Whether a value reads, however deep, something its scope cannot: a deleted step or a removed input. */
export function readsGone(
	value: unknown,
	scope: Scope,
	variables: readonly WorkflowVariable[],
	isLoopTest = false,
): boolean {
	return listReads(value).some(
		(reference) => !isReadable(scope, variables, reference, isLoopTest),
	);
}

type ValueObject = { [key: string]: unknown };

const isValueObject = (value: unknown): value is ValueObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

// What a side of a comparison reads, its pass before reading as itself; undefined for a
// written value, and for arithmetic, which is left to the server.
function findSideType(
	side: unknown,
	scope: Scope,
	variables: readonly WorkflowVariable[],
): WorkflowStepValueType | undefined {
	const read = readReference(
		isValueObject(side) && "$previous" in side ? side.$previous : side,
	);
	return read === undefined ? undefined : testedType(read, scope, variables);
}

const isWritten = (value: unknown) =>
	value === null || ["string", "number", "boolean"].includes(typeof value);

const NETWORK_KEYS = new Set(["project", "name", "version_id"]);

/** A NetworkRef as written: what a comparison's network picker writes. */
export const isNetworkLiteral = (value: unknown): value is ValueObject =>
	isValueObject(value) &&
	typeof value.project === "string" &&
	typeof value.name === "string" &&
	(value.version_id == null || typeof value.version_id === "string") &&
	Object.keys(value).every((key) => NETWORK_KEYS.has(key));

const NETWORK_REF: WorkflowStepValueType = {
	kind: "network_ref",
	is_nullable: false,
};

// Whether each comparison a condition holds, however deep, compares what the server's
// check takes, and each read it tests alone is a yes or no that cannot be none, as
// `scope` types its reads.
function isEachComparable(
	value: unknown,
	scope: Scope,
	variables: readonly WorkflowVariable[],
): boolean {
	if (Array.isArray(value))
		return value.every((each) => isEachComparable(each, scope, variables));
	const tested = readReference(value);
	if (tested !== undefined) {
		const type = testedType(tested, scope, variables);
		return type === undefined || isFitting(type, BOOLEAN);
	}
	if (!isValueObject(value)) return true;
	const compared = value.$compare;
	if (!isValueObject(compared))
		return Object.values(value).every((each) =>
			isEachComparable(each, scope, variables),
		);
	const { left, operator, right } = compared;
	if (typeof operator !== "string") return true;
	const [leftType, rightType] = [left, right].map((side) =>
		findSideType(side, scope, variables),
	);
	if (leftType !== undefined && rightType !== undefined)
		return isComparable(leftType, operator, rightType);
	const [read, written] =
		leftType === undefined ? [rightType, left] : [leftType, right];
	if (read !== undefined && isNetworkLiteral(written))
		return isComparable(read, operator, NETWORK_REF);
	if (read === undefined || !isWritten(written)) return true;
	if (operator === "==" || operator === "!=")
		return isLiteralFitting(written, read);
	const writtenFamily = ORDER_FAMILIES[typeof written];
	if (writtenFamily === undefined) return false;
	return read.kind === "unknown" || findOrderFamily(read) === writtenFamily;
}

// Which finished-when tests of the loop `id` read, however deep, what they cannot, or
// compare what the server's check refuses.
function listStopTestBreaks(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
): Map<WorkflowFinishedWhenNode, boolean> {
	const loop = findNode(form, id);
	if (loop?.kind !== "loop_until") return new Map();
	const scopes = findFinishedWhenScopes(form, steps, id);
	return new Map(
		listFinishedWhen(loop).map((test, at) => {
			const scope = scopes[at];
			return [
				test,
				scope === undefined ||
					[test.condition, test.value].some((value) =>
						readsGone(value, scope, form.variables, true),
					) ||
					!isEachComparable(test.condition, scope, form.variables),
			];
		}),
	);
}

/**
 * The loop with a finished-when test that, in `next`, reads a step or input it cannot or
 * compares what the server's check refuses, where in `form` it did neither: as a move, a
 * delete or a frame's edit leaves it, since none edits a test. A test is matched by
 * identity, so `next` must hold the same test objects as `form`.
 */
export function findStopTestBreak(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
): string | undefined {
	return listIds(next).find((id) => {
		const was = listStopTestBreaks(form, steps, id);
		return [...listStopTestBreaks(next, steps, id)].some(
			([test, isBroken]) => isBroken && was.get(test) === false,
		);
	});
}

// Whether the If `id`'s condition reads, however deep, what it cannot, or compares what
// the server's check refuses; undefined where `id` is no If.
function isIfTestBroken(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
): boolean | undefined {
	const node = findNode(form, id);
	if (node?.kind !== "condition") return undefined;
	const scope = findScope(form, steps, id);
	return (
		scope === undefined ||
		readsGone(node.condition, scope, form.variables) ||
		!isEachComparable(node.condition, scope, form.variables)
	);
}

/** The If whose condition breaks in `next` as `findStopTestBreak` finds a loop's test break. */
export function findIfTestBreak(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
): string | undefined {
	return listIds(next).find(
		(id) =>
			isIfTestBroken(next, steps, id) === true &&
			isIfTestBroken(form, steps, id) === false,
	);
}

// Whether the for each `id`'s `field` reads, however deep, what it cannot; undefined
// where `id` is no for each.
function isForEachReadBroken(
	form: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
	id: string,
	field: "items" | "start",
): boolean | undefined {
	const node = findNode(form, id);
	if (node?.kind !== "for_each") return undefined;
	const scope = findScope(form, steps, id);
	return scope === undefined || readsGone(node[field], scope, form.variables);
}

/** A frame whose stop test, condition, items or start reads what it no longer can. */
export type ReadBreak = {
	blockedBy: string;
	reason: "tests" | "condition" | "items" | "start";
};

/**
 * What a move or a delete leaves reading what it no longer can, where in `form` it
 * could: the first loop's stop test (`findStopTestBreak`), then the first If's
 * condition (`findIfTestBreak`), then the first for each's items, then its start.
 */
export function findReadBreak(
	form: WorkflowForm,
	next: WorkflowForm,
	steps: readonly WorkflowStepDescription[] | undefined,
): ReadBreak | undefined {
	const loop = findStopTestBreak(form, next, steps);
	if (loop !== undefined) return { blockedBy: loop, reason: "tests" };
	const branch = findIfTestBreak(form, next, steps);
	if (branch !== undefined) return { blockedBy: branch, reason: "condition" };
	for (const reason of ["items", "start"] as const) {
		const each = listIds(next).find(
			(id) =>
				isForEachReadBroken(next, steps, id, reason) === true &&
				isForEachReadBroken(form, steps, id, reason) === false,
		);
		if (each !== undefined) return { blockedBy: each, reason };
	}
	return undefined;
}
