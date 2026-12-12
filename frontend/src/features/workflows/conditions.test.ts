import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { expect, test } from "vitest";
import {
	type ConditionTest,
	changeLeft,
	changeOperator,
	operandTypeFor,
	operatorsFor,
	readCondition,
	writeCondition,
	writeTest,
} from "@/features/workflows/conditions";
import type { Reference } from "@/features/workflows/values";

const feasible = { $output: "solve", attributes: ["is_feasible"] };

test("reads and writes a bare read as is true", () => {
	// Act
	const condition = readCondition(feasible);

	// Assert
	expect(condition).toEqual({
		kind: "test",
		test: {
			isNegated: false,
			left: { kind: "output", step: "solve", attributes: ["is_feasible"] },
			operator: null,
			right: null,
		},
	});
	expect(writeCondition(condition)).toEqual(feasible);
});

test("reads and writes a comparison", () => {
	// Arrange
	const value = {
		$compare: { left: { $var: "gas_price" }, operator: ">", right: 100 },
	};

	// Act
	const condition = readCondition(value);

	// Assert
	expect(condition).toEqual({
		kind: "test",
		test: {
			isNegated: false,
			left: { kind: "var", name: "gas_price" },
			operator: ">",
			right: 100,
		},
	});
	expect(writeCondition(condition)).toEqual(value);
});

test("reads and writes a test turned with not", () => {
	// Arrange
	const value = { $not: feasible };

	// Act
	const condition = readCondition(value);

	// Assert
	expect(condition).toMatchObject({ kind: "test", test: { isNegated: true } });
	expect(writeCondition(condition)).toEqual(value);
});

test("reads and writes a join of and and or", () => {
	// Arrange
	const all = { $all: [feasible, { $not: { $var: "flag" } }] };
	const any = { $any: [feasible, null] };

	// Act
	const read = readCondition(all);

	// Assert
	expect(read).toMatchObject({
		kind: "join",
		join: "$all",
		parts: [
			{ isNegated: false, left: { kind: "output" } },
			{ isNegated: true, left: { kind: "var", name: "flag" } },
		],
	});
	expect(writeCondition(read)).toEqual(all);
	expect(readCondition(any)).toMatchObject({ join: "$any", parts: [{}, null] });
	expect(writeCondition(readCondition(any))).toEqual(any);
});

test("writes a join of one part as that part", () => {
	// Arrange
	const condition = readCondition({ $all: [feasible, { $var: "flag" }] });
	if (condition.kind !== "join") throw new Error("not a join");

	// Act
	const written = writeCondition({
		...condition,
		parts: condition.parts.slice(0, 1),
	});

	// Assert
	expect(written).toEqual(feasible);
});

test("writes an empty test as null", () => {
	// Act
	const written = writeTest({
		isNegated: true,
		left: null,
		operator: null,
		right: null,
	});

	// Assert
	expect(written).toBeNull();
	expect(readCondition(null)).toEqual({
		kind: "test",
		test: { isNegated: false, left: null, operator: null, right: null },
	});
});

test("reads a shape it cannot build as other", () => {
	// Arrange
	const absolute = {
		$compare: { left: { $abs: { $var: "gap" } }, operator: "<", right: 1 },
	};
	const nested = { $all: [feasible, { $any: [feasible, feasible] }] };

	// Act
	const read = [absolute, nested].map(readCondition);

	// Assert
	expect(read).toEqual([
		{ kind: "other", value: absolute },
		{ kind: "other", value: nested },
	]);
	expect(writeCondition(read[0] ?? { kind: "other", value: null })).toEqual(
		absolute,
	);
});

test("offers the operators the server's check takes for each type", () => {
	// Arrange
	const types: (WorkflowStepValueType | undefined)[] = [
		{ kind: "boolean", is_nullable: false },
		{ kind: "number", is_nullable: false },
		{ kind: "integer", is_nullable: false },
		{ kind: "string", is_nullable: false },
		{ kind: "boolean", is_nullable: true },
		{ kind: "number", is_nullable: true },
		{ kind: "enum", is_nullable: false, allowed_values: ["fail"] },
		{ kind: "network", is_nullable: false },
		{ kind: "unknown", is_nullable: false },
		undefined,
	];

	// Act
	const offers = types.map(operatorsFor);

	// Assert
	const all = ["<", "<=", ">", ">=", "==", "!="];
	expect(offers).toEqual([
		[null, "==", "!="],
		all,
		all,
		all,
		["==", "!="],
		["==", "!="],
		["==", "!="],
		["==", "!="],
		[null, ...all],
		[null, ...all],
	]);
});

test("takes a decimal for an ordering of a whole number, and the read's own type for equality", () => {
	// Arrange
	const integer: WorkflowStepValueType = {
		kind: "integer",
		is_nullable: false,
	};
	const objective: WorkflowStepValueType = {
		kind: "number",
		is_nullable: true,
	};
	const choice: WorkflowStepValueType = {
		kind: "enum",
		is_nullable: false,
		allowed_values: ["fail", "continue"],
	};

	// Act
	const operands = [
		operandTypeFor(integer, "<"),
		operandTypeFor(integer, "=="),
		operandTypeFor(objective, "!="),
		operandTypeFor(choice, "=="),
		operandTypeFor(undefined, ">"),
	];

	// Assert
	expect(operands).toEqual([
		{ kind: "number", is_nullable: false },
		integer,
		{ kind: "number", is_nullable: false },
		choice,
		{ kind: "number", is_nullable: false },
	]);
});

const NUMBER: WorkflowStepValueType = { kind: "number", is_nullable: false };

const cost: Reference = { kind: "output", step: "cost", attributes: [] };

const gap: Reference = { kind: "output", step: "gap", attributes: [] };

test("points a read of the pass before at a new left side, or clears it", () => {
	// Arrange
	const test: ConditionTest = {
		isNegated: false,
		left: cost,
		operator: "<",
		right: { $previous: { $output: "cost" } },
	};

	// Act
	const toOutput = changeLeft(test, gap, NUMBER, true);
	const toInput = changeLeft(
		test,
		{ kind: "var", name: "limit" },
		NUMBER,
		false,
	);

	// Assert
	expect(toOutput.right).toEqual({ $previous: { $output: "gap" } });
	expect(toInput).toEqual({
		isNegated: false,
		left: { kind: "var", name: "limit" },
		operator: "<",
		right: null,
	});
});

test("takes the first operator a new left side offers, and clears a value that does not fit", () => {
	// Arrange
	const ordered: ConditionTest = {
		isNegated: true,
		left: cost,
		operator: "<",
		right: 5,
	};
	const equal: ConditionTest = { ...ordered, operator: "==" };
	const text: WorkflowStepValueType = { kind: "string", is_nullable: false };
	const yes: WorkflowStepValueType = { kind: "boolean", is_nullable: false };

	// Act
	const toYes = changeLeft(ordered, gap, yes, true);
	const toText = changeLeft(equal, gap, text, true);
	const toNumber = changeLeft(equal, gap, NUMBER, true);

	// Assert
	expect(toYes).toEqual({
		isNegated: true,
		left: gap,
		operator: null,
		right: null,
	});
	expect(toText).toEqual({ ...equal, left: gap, right: null });
	expect(toNumber).toEqual({ ...equal, left: gap });
});

test("clears a decimal when an ordering of a whole number turns to equality", () => {
	// Arrange
	const pass: ConditionTest = {
		isNegated: false,
		left: { kind: "pass_number" },
		operator: "<",
		right: 2.5,
	};
	const integer: WorkflowStepValueType = {
		kind: "integer",
		is_nullable: false,
	};

	// Act
	const equal = changeOperator(pass, "==", integer);
	const ordered = changeOperator(pass, ">=", integer);
	const isTrue = changeOperator(pass, null, integer);

	// Assert
	expect(equal).toEqual({ ...pass, operator: "==", right: null });
	expect(ordered).toEqual({ ...pass, operator: ">=" });
	expect(isTrue).toEqual({ ...pass, operator: null, right: null });
});
