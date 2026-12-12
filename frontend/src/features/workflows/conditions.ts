import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { CONDITION_OPERATORS } from "@/features/workflows/constants";
import {
	isComparable,
	isLiteralFitting,
	isNetworkLiteral,
	ORDER_FAMILIES,
	type Scope,
} from "@/features/workflows/scope";
import {
	buildReferenceValue,
	isSameReference,
	type Reference,
	readReference,
} from "@/features/workflows/values";

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

/**
 * One test of a condition. A null `operator` is "is true": the read alone. An undefined
 * `right` is not chosen yet, which a comparison writes without a right side, so the
 * server's check refuses it rather than compare with none; a null `right` is none.
 */
export interface ConditionTest {
	isNegated: boolean;
	left: Reference | null;
	operator: ConditionOperator | null;
	right: WorkflowValue | undefined;
}

export type ConditionJoin = "$all" | "$any";

export type Condition =
	| { kind: "test"; test: ConditionTest }
	| { kind: "join"; join: ConditionJoin; parts: (ConditionTest | null)[] }
	| { kind: "other"; value: WorkflowValue };

const EMPTY: ConditionTest = {
	isNegated: false,
	left: null,
	operator: null,
	right: undefined,
};

type ValueObject = { [key: string]: unknown };

const isValueObject = (value: unknown): value is ValueObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const onlyKey = (value: ValueObject, key: string) =>
	Object.keys(value).length === 1 && key in value;

const isOperator = (value: unknown): value is ConditionOperator =>
	(CONDITION_OPERATORS as readonly unknown[]).includes(value);

/**
 * Whether a test reading `left` of `type` may compare with a network written as it is: the
 * server rebuilds that network only against a network input or a step's whole network
 * output, never a frame's.
 */
export const takesNetworkLiteral = (
	left: Reference | null,
	type: WorkflowStepValueType | undefined,
	scope?: Scope,
): boolean =>
	type?.kind === "network_ref" &&
	(left?.kind === "var" ||
		(left?.kind === "output" &&
			left.attributes.length === 0 &&
			!scope?.outputs.find((output) => output.id === left.step)?.isFrame));

// What the control's right operand edits: a scalar, a network, a read, or a read of the
// pass before.
const isRightBuildable = (value: unknown) =>
	value === null ||
	["string", "number", "boolean"].includes(typeof value) ||
	isNetworkLiteral(value) ||
	readReference(value) !== undefined ||
	(isValueObject(value) &&
		onlyKey(value, "$previous") &&
		readReference(value.$previous) !== undefined);

function readTest(
	value: unknown,
	isNegated = false,
): ConditionTest | undefined {
	if (value === null || value === undefined) return { ...EMPTY, isNegated };
	const reference = readReference(value);
	if (reference !== undefined) return { ...EMPTY, isNegated, left: reference };
	if (!isValueObject(value)) return undefined;
	if (onlyKey(value, "$not"))
		return isNegated ? undefined : readTest(value.$not, true);
	if (!onlyKey(value, "$compare") || !isValueObject(value.$compare))
		return undefined;
	const { left, operator, right } = value.$compare;
	const leftReference = left === null ? null : readReference(left);
	const hasRight = "right" in value.$compare;
	if (
		leftReference === undefined ||
		!isOperator(operator) ||
		(hasRight && !isRightBuildable(right))
	)
		return undefined;
	return {
		isNegated,
		left: leftReference,
		operator,
		right: hasRight ? (right as WorkflowValue) : undefined,
	};
}

/** A condition as the parts the condition control builds, or `other` when it cannot. */
export function readCondition(
	value: WorkflowValue | null | undefined,
): Condition {
	const other = { kind: "other" as const, value: value ?? null };
	if (isValueObject(value))
		for (const join of ["$all", "$any"] as const) {
			const parts = value[join];
			if (!onlyKey(value, join) || !Array.isArray(parts)) continue;
			const read = parts.map((part) => (part === null ? null : readTest(part)));
			return read.includes(undefined)
				? other
				: { kind: "join", join, parts: read as (ConditionTest | null)[] };
		}
	const test = readTest(value);
	return test === undefined ? other : { kind: "test", test };
}

/** A test as the form holds it; a test that reads nothing is null. */
export function writeTest(test: ConditionTest): WorkflowValue | null {
	const { operator, right } = test;
	if (test.left === null && operator === null) return null;
	const left = test.left === null ? null : buildReferenceValue(test.left);
	const written: WorkflowValue =
		operator === null
			? left
			: {
					$compare:
						right === undefined
							? { left, operator }
							: { left, operator, right },
				};
	return test.isNegated ? { $not: written } : written;
}

/** A condition as the form holds it; a join of one part is that part. */
export function writeCondition(condition: Condition): WorkflowValue | null {
	switch (condition.kind) {
		case "test":
			return writeTest(condition.test);
		case "other":
			return condition.value;
		case "join": {
			const parts = condition.parts.map((part) =>
				part === null ? null : writeTest(part),
			);
			if (parts.length <= 1) return parts[0] ?? null;
			return { [condition.join]: parts };
		}
	}
}

const ORDERED_KINDS = new Set(Object.keys(ORDER_FAMILIES));

/**
 * The operators a test of a read of `type` offers, null being "is true", as the server's
 * check takes them: a yes-or-no is true or equal, a number or a text ordered or equal,
 * anything else, or anything that may be null, only equal. An unknown type offers all.
 */
export function operatorsFor(
	type: WorkflowStepValueType | undefined,
): (ConditionOperator | null)[] {
	if (type === undefined || type.kind === "unknown")
		return [null, ...CONDITION_OPERATORS];
	if (type.is_nullable) return ["==", "!="];
	if (type.kind === "boolean") return [null, "==", "!="];
	if (ORDERED_KINDS.has(type.kind)) return [...CONDITION_OPERATORS];
	return ["==", "!="];
}

const NUMBER: WorkflowStepValueType = { kind: "number", is_nullable: false };

const isOrdering = (operator: ConditionOperator | null) =>
	operator !== null && operator !== "==" && operator !== "!=";

/**
 * The type a test's right operand is edited as: what the read is compared with, never
 * null. The server orders an int and a float alike, so an ordering of a whole number
 * takes a decimal. A read of unknown type takes a `"scalar"`: a number, a yes-or-no or
 * a text as typed.
 */
export function operandTypeFor(
	left: WorkflowStepValueType | undefined,
	operator: ConditionOperator | null,
): WorkflowStepValueType | "scalar" {
	if (left === undefined || left.kind === "unknown") return "scalar";
	if (left.kind === "integer" && isOrdering(operator)) return NUMBER;
	return { ...left, is_nullable: false };
}

/** What a test's right side may read, as the server's check compares it with `left`. */
export const comparedWith =
	(
		left: WorkflowStepValueType | undefined,
		operator: ConditionOperator | null,
	) =>
	(right: WorkflowStepValueType): boolean =>
		isComparable(left, operator, right);

/** The type a test's side reads; undefined where it is gone. */
export type ReadType = (
	reference: Reference,
) => WorkflowStepValueType | undefined;

/**
 * Whether a loop test may compare `left` with its value a pass before: a read of a step of
 * the loop's own body.
 */
export const readsPassBefore = (
	left: Reference,
	scope: Scope,
	isLoopTest: boolean,
): boolean =>
	isLoopTest &&
	left.kind === "output" &&
	(scope.previousSteps?.includes(left.step) ?? false);

// The right operand an `operator` on a read of `type` keeps: none for "is true", and no
// read or written value the server's check would not compare with it.
function keepRight(
	right: WorkflowValue | undefined,
	left: Reference | null,
	type: WorkflowStepValueType | undefined,
	operator: ConditionOperator | null,
	readType: ReadType,
	scope?: Scope,
): WorkflowValue | undefined {
	if (operator === null || right === undefined) return undefined;
	const read = readReference(
		isValueObject(right) && "$previous" in right ? right.$previous : right,
	);
	if (read !== undefined)
		return isComparable(type, operator, readType(read)) ? right : undefined;
	if (isValueObject(right) && !isNetworkLiteral(right)) return right;
	if (isOrdering(operator) && ORDER_FAMILIES[typeof right] === undefined)
		return undefined;
	if (isNetworkLiteral(right))
		return takesNetworkLiteral(left, type, scope) ? right : undefined;
	if (type === undefined || type.kind === "unknown") return right;
	if (right === null)
		return type.is_nullable && !isOrdering(operator) ? right : undefined;
	const operand = operandTypeFor(type, operator);
	return operand === "scalar" || isLiteralFitting(right, operand)
		? right
		: undefined;
}

/** The test with `operator` on its read, and its right operand if it still compares. */
export function changeOperator(
	test: ConditionTest,
	operator: ConditionOperator | null,
	readType: ReadType,
	scope?: Scope,
): ConditionTest {
	const type = test.left === null ? undefined : readType(test.left);
	return {
		...test,
		operator,
		right: keepRight(test.right, test.left, type, operator, readType, scope),
	};
}

/**
 * The test reading `left` instead: its operator kept where `left`'s type offers it, else
 * the first it does; a read of the pass before of the old left side pointed at `left`, or
 * cleared where `left` has none; a read or written value cleared where it no longer
 * compares.
 */
export function changeLeft(
	test: ConditionTest,
	left: Reference,
	readType: ReadType,
	hasPassBefore: boolean,
	scope?: Scope,
): ConditionTest {
	const type = readType(left);
	const operators = operatorsFor(type);
	const operator = operators.includes(test.operator)
		? test.operator
		: (operators[0] ?? null);
	const previous =
		isValueObject(test.right) && "$previous" in test.right
			? readReference(test.right.$previous)
			: undefined;
	const right =
		previous !== undefined &&
		test.left !== null &&
		isSameReference(previous, test.left)
			? hasPassBefore
				? { $previous: buildReferenceValue(left) }
				: undefined
			: test.right;
	return {
		...test,
		left,
		operator,
		right: keepRight(right, left, type, operator, readType, scope),
	};
}
