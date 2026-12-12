import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { CONDITION_OPERATORS } from "@/features/workflows/constants";
import { isLiteralFitting, type Scope } from "@/features/workflows/scope";
import {
	buildReferenceValue,
	type Reference,
	readReference,
} from "@/features/workflows/values";

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

/** One test of a condition. A null `operator` is "is true": the read alone. */
export interface ConditionTest {
	isNegated: boolean;
	left: Reference | null;
	operator: ConditionOperator | null;
	right: WorkflowValue | null;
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
	right: null,
};

type ValueObject = { [key: string]: unknown };

const isValueObject = (value: unknown): value is ValueObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const onlyKey = (value: ValueObject, key: string) =>
	Object.keys(value).length === 1 && key in value;

const isOperator = (value: unknown): value is ConditionOperator =>
	(CONDITION_OPERATORS as readonly unknown[]).includes(value);

// What the control's right operand edits: a scalar, a read, or a read of the pass before.
const isRightBuildable = (value: unknown) =>
	value === null ||
	["string", "number", "boolean"].includes(typeof value) ||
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
	if (
		leftReference === undefined ||
		!isOperator(operator) ||
		!isRightBuildable(right)
	)
		return undefined;
	return {
		isNegated,
		left: leftReference,
		operator,
		right: (right ?? null) as WorkflowValue | null,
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
	if (test.left === null) return null;
	const left = buildReferenceValue(test.left);
	const written: WorkflowValue =
		test.operator === null
			? left
			: { $compare: { left, operator: test.operator, right: test.right } };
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

// The kinds the server's check orders: an int or a float, and a str. An Enum of str has no order.
const ORDERED_KINDS = new Set(["number", "integer", "string"]);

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

// The kinds a right operand edits as the read it is compared with.
const OPERAND_KINDS = new Set([
	"boolean",
	"number",
	"integer",
	"string",
	"enum",
]);

/**
 * The type a test's right operand is edited as: what the read is compared with, never
 * null. The server orders an int and a float alike, so an ordering of a whole number
 * takes a decimal; a read of any other kind is compared with a number.
 */
export function operandTypeFor(
	left: WorkflowStepValueType | undefined,
	operator: ConditionOperator | null,
): WorkflowStepValueType {
	if (left === undefined || !OPERAND_KINDS.has(left.kind)) return NUMBER;
	const isOrdering =
		operator !== null && operator !== "==" && operator !== "!=";
	if (left.kind === "integer" && isOrdering) return NUMBER;
	return { ...left, is_nullable: false };
}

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
// written value that does not fit. A read is left to the server's check.
function keepRight(
	right: WorkflowValue | null,
	type: WorkflowStepValueType | undefined,
	operator: ConditionOperator | null,
): WorkflowValue | null {
	if (operator === null) return null;
	if (
		right === null ||
		readReference(right) !== undefined ||
		isValueObject(right) ||
		type === undefined ||
		type.kind === "unknown"
	)
		return right;
	return isLiteralFitting(right, operandTypeFor(type, operator)) ? right : null;
}

/** The test with `operator` on its read, of `type`, and its right operand if it still fits. */
export function changeOperator(
	test: ConditionTest,
	operator: ConditionOperator | null,
	type: WorkflowStepValueType | undefined,
): ConditionTest {
	return { ...test, operator, right: keepRight(test.right, type, operator) };
}

/**
 * The test reading `left`, of `type`, instead: its operator kept where `type` offers it,
 * else the first it does; a read of the pass before pointed at `left`, or cleared where
 * `left` has none; a written value cleared where it does not fit.
 */
export function changeLeft(
	test: ConditionTest,
	left: Reference,
	type: WorkflowStepValueType | undefined,
	hasPassBefore: boolean,
): ConditionTest {
	const operators = operatorsFor(type);
	const operator = operators.includes(test.operator)
		? test.operator
		: (operators[0] ?? null);
	const right =
		isValueObject(test.right) && "$previous" in test.right
			? hasPassBefore
				? { $previous: buildReferenceValue(left) }
				: null
			: test.right;
	return { ...test, left, operator, right: keepRight(right, type, operator) };
}
