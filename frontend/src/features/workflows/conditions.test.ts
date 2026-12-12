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
import { isComparable, UNKNOWN_TYPE } from "@/features/workflows/scope";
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
			right: undefined,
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

test("keeps an unfinished comparison when a join is written back", () => {
	// Arrange
	const unfinished = { $compare: { left: null, operator: ">", right: 3 } };
	const all = { $all: [feasible, unfinished] };

	// Act
	const written = writeCondition(readCondition(all));

	// Assert
	expect(written).toEqual(all);
});

test("writes an empty test as null", () => {
	// Act
	const written = writeTest({
		isNegated: true,
		left: null,
		operator: null,
		right: undefined,
	});

	// Assert
	expect(written).toBeNull();
	expect(readCondition(null)).toEqual({
		kind: "test",
		test: { isNegated: false, left: null, operator: null, right: undefined },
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

test("takes a decimal for an ordering of a whole number, the read's own type for equality, and a scalar for a read of unknown type", () => {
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
	const network: WorkflowStepValueType = {
		kind: "network",
		is_nullable: false,
	};

	// Act
	const operands = [
		operandTypeFor(integer, "<"),
		operandTypeFor(integer, "=="),
		operandTypeFor(objective, "!="),
		operandTypeFor(choice, "=="),
		operandTypeFor(undefined, ">"),
		operandTypeFor(UNKNOWN_TYPE, "=="),
		operandTypeFor(network, "=="),
	];

	// Assert
	expect(operands).toEqual([
		{ kind: "number", is_nullable: false },
		integer,
		{ kind: "number", is_nullable: false },
		choice,
		"scalar",
		"scalar",
		network,
	]);
});

const NUMBER: WorkflowStepValueType = { kind: "number", is_nullable: false };

const BOOLEAN: WorkflowStepValueType = { kind: "boolean", is_nullable: false };

const TEXT: WorkflowStepValueType = { kind: "string", is_nullable: false };

const INTEGER: WorkflowStepValueType = { kind: "integer", is_nullable: false };

// Every read a number, unless it is `strict`, a yes-or-no, or `label`, a text.
const typeOf = (reference: Reference): WorkflowStepValueType => {
	if (reference.kind === "pass_number") return INTEGER;
	if (reference.kind !== "var") return NUMBER;
	return reference.name === "strict"
		? BOOLEAN
		: reference.name === "label"
			? TEXT
			: NUMBER;
};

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
	const toOutput = changeLeft(test, gap, typeOf, true);
	const toInput = changeLeft(
		test,
		{ kind: "var", name: "limit" },
		typeOf,
		false,
	);

	// Assert
	expect(toOutput.right).toEqual({ $previous: { $output: "gap" } });
	expect(toInput).toEqual({
		isNegated: false,
		left: { kind: "var", name: "limit" },
		operator: "<",
		right: undefined,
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
	const strict: Reference = { kind: "var", name: "strict" };
	const label: Reference = { kind: "var", name: "label" };

	// Act
	const toYes = changeLeft(ordered, strict, typeOf, true);
	const toText = changeLeft(equal, label, typeOf, true);
	const toNumber = changeLeft(equal, gap, typeOf, true);

	// Assert
	expect(toYes).toEqual({
		isNegated: true,
		left: strict,
		operator: null,
		right: undefined,
	});
	expect(toText).toEqual({ ...equal, left: label, right: undefined });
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

	// Act
	const equal = changeOperator(pass, "==", typeOf);
	const ordered = changeOperator(pass, ">=", typeOf);
	const isTrue = changeOperator(pass, null, typeOf);

	// Assert
	expect(equal).toEqual({ ...pass, operator: "==", right: undefined });
	expect(ordered).toEqual({ ...pass, operator: ">=" });
	expect(isTrue).toEqual({ ...pass, operator: null, right: undefined });
});

test("writes a comparison with nothing on its right without a right side, and reads a written none", () => {
	// Arrange
	const objective = { $output: "solve", attributes: ["objective"] };
	const unset: ConditionTest = {
		isNegated: false,
		left: { kind: "output", step: "solve", attributes: ["objective"] },
		operator: "!=",
		right: undefined,
	};

	// Act
	const written = writeTest(unset);
	const none = readCondition({
		$compare: { left: objective, operator: "!=", right: null },
	});

	// Assert
	expect(written).toEqual({ $compare: { left: objective, operator: "!=" } });
	expect(readCondition(written)).toEqual({ kind: "test", test: unset });
	expect(none).toEqual({ kind: "test", test: { ...unset, right: null } });
});

test("clears a read on the right that the new operator or left side cannot compare with", () => {
	// Arrange
	const price: Reference = { kind: "var", name: "gas_price" };
	const equal: ConditionTest = {
		isNegated: false,
		left: price,
		operator: "==",
		right: { $var: "strict" },
	};
	const ordered: ConditionTest = {
		...equal,
		operator: ">",
		right: { $var: "limit" },
	};

	// Act
	const toOrdering = changeOperator(equal, ">", typeOf);
	const toPass = changeLeft(ordered, { kind: "pass_number" }, typeOf, false);
	const toText = changeLeft(
		{ ...ordered, operator: "==" },
		{ kind: "var", name: "label" },
		typeOf,
		false,
	);

	// Assert
	expect(toOrdering).toEqual({ ...equal, operator: ">", right: undefined });
	expect(toPass.right).toEqual({ $var: "limit" });
	expect(toText.right).toBeUndefined();
});

test("compares as the server's check takes two reads", () => {
	// Arrange
	const nullable: WorkflowStepValueType = { kind: "number", is_nullable: true };
	const choice: WorkflowStepValueType = {
		kind: "enum",
		is_nullable: false,
		allowed_values: ["a"],
	};

	// Act
	const compared = [
		isComparable(NUMBER, ">", INTEGER),
		isComparable(NUMBER, ">", BOOLEAN),
		isComparable(NUMBER, "==", BOOLEAN),
		isComparable(TEXT, "<", TEXT),
		isComparable(choice, "<", TEXT),
		isComparable(nullable, "<", NUMBER),
		isComparable(nullable, "==", NUMBER),
		isComparable(TEXT, "==", NUMBER),
		isComparable(UNKNOWN_TYPE, ">", BOOLEAN),
		isComparable(UNKNOWN_TYPE, ">", choice),
		isComparable(choice, ">=", UNKNOWN_TYPE),
		isComparable(UNKNOWN_TYPE, ">", TEXT),
		isComparable(UNKNOWN_TYPE, "==", BOOLEAN),
	];

	// Assert
	expect(compared).toEqual([
		true,
		false,
		true,
		true,
		false,
		false,
		true,
		false,
		false,
		false,
		false,
		true,
		true,
	]);
});

test("keeps a read of the pass before on the right only where it compares with the new operator", () => {
	// Arrange
	const feasible: Reference = { kind: "var", name: "strict" };
	const test: ConditionTest = {
		isNegated: false,
		left: cost,
		operator: "==",
		right: { $previous: { $output: "cost" } },
	};
	const toStrict = {
		...test,
		left: feasible,
		right: { $previous: { $var: "strict" } },
	};

	// Act
	const toOrdering = changeOperator(test, ">", typeOf);
	const toStrictOrdering = changeOperator(toStrict, ">", typeOf);

	// Assert
	expect(toOrdering.right).toEqual({ $previous: { $output: "cost" } });
	expect(toStrictOrdering.right).toBeUndefined();
});

test("keeps a read of the pass before of another read when the left side changes, while it still compares", () => {
	// Arrange
	const test: ConditionTest = {
		isNegated: false,
		left: cost,
		operator: "<",
		right: { $previous: { $output: "baseline" } },
	};
	const adjusted: Reference = {
		kind: "output",
		step: "adjusted_cost",
		attributes: [],
	};

	// Act
	const toOutput = changeLeft(test, adjusted, typeOf, true);
	const toInput = changeLeft(
		test,
		{ kind: "var", name: "limit" },
		typeOf,
		false,
	);
	const toText = changeLeft(
		test,
		{ kind: "var", name: "label" },
		typeOf,
		false,
	);

	// Assert
	expect(toOutput.right).toEqual({ $previous: { $output: "baseline" } });
	expect(toInput.right).toEqual({ $previous: { $output: "baseline" } });
	expect(toText.right).toBeUndefined();
});

test("clears a written yes-or-no or none on the right of an ordering of a read of unknown type", () => {
	// Arrange
	const unknownOf = (): WorkflowStepValueType => UNKNOWN_TYPE;
	const test: ConditionTest = {
		isNegated: false,
		left: cost,
		operator: "==",
		right: true,
	};

	// Act
	const ordered = [true, null, 5, "a"].map(
		(right) => changeOperator({ ...test, right }, ">", unknownOf).right,
	);

	// Assert
	expect(ordered).toEqual([undefined, undefined, 5, "a"]);
});

test("reads a network written on the right, and clears it when the left side is no network", () => {
	// Arrange
	const base: Reference = { kind: "var", name: "base" };
	const network = { project: "Demo", name: "hub", version_id: "v1" };
	const networkOf = (reference: Reference): WorkflowStepValueType =>
		reference.kind === "var" && reference.name === "base"
			? { kind: "network_ref", is_nullable: false }
			: NUMBER;

	// Act
	const condition = readCondition({
		$compare: { left: { $var: "base" }, operator: "==", right: network },
	});
	const toNumber = changeLeft(
		{ isNegated: false, left: base, operator: "==", right: network },
		cost,
		networkOf,
		false,
	);

	// Assert
	expect(condition).toEqual({
		kind: "test",
		test: { isNegated: false, left: base, operator: "==", right: network },
	});
	expect(toNumber.right).toBeUndefined();
});

test("clears a network written on the right once the left side reads an unknown", () => {
	// Arrange
	const base: Reference = { kind: "var", name: "base" };
	const item: Reference = { kind: "loop_item" };
	const network = { project: "Demo", name: "hub" };
	const typeOf = (reference: Reference): WorkflowStepValueType =>
		reference.kind === "var"
			? { kind: "network_ref", is_nullable: false }
			: { kind: "unknown", is_nullable: false };

	// Act
	const toItem = changeLeft(
		{ isNegated: false, left: base, operator: "==", right: network },
		item,
		typeOf,
		false,
	);

	// Assert
	expect(toItem.right).toBeUndefined();
});

test("keeps a network written on the right once the left side reads a step's whole network output, and clears it for an attribute of one", () => {
	// Arrange
	const base: Reference = { kind: "var", name: "base" };
	const saved: Reference = { kind: "output", step: "save", attributes: [] };
	const attribute: Reference = {
		kind: "output",
		step: "save",
		attributes: ["network"],
	};
	const network = { project: "Demo", name: "hub" };
	const networkRef = (): WorkflowStepValueType => ({
		kind: "network_ref",
		is_nullable: false,
	});
	const test: ConditionTest = {
		isNegated: false,
		left: base,
		operator: "==",
		right: network,
	};

	// Act
	const toSaved = changeLeft(test, saved, networkRef, false);
	const toAttribute = changeLeft(test, attribute, networkRef, false);
	const toNotEqual = changeOperator({ ...test, left: saved }, "!=", networkRef);

	// Assert
	expect(toSaved.right).toEqual(network);
	expect(toAttribute.right).toBeUndefined();
	expect(toNotEqual.right).toEqual(network);
});

test("clears a network written on the right once the left side reads a frame's output, and keeps it for a step's", () => {
	// Arrange
	const base: Reference = { kind: "var", name: "base" };
	const loop: Reference = { kind: "output", step: "each", attributes: [] };
	const saved: Reference = { kind: "output", step: "save", attributes: [] };
	const network = { project: "Demo", name: "hub" };
	const networkRef = (): WorkflowStepValueType => ({
		kind: "network_ref",
		is_nullable: false,
	});
	const scope = {
		outputs: [
			{ id: "each", type: networkRef(), isFrame: true },
			{ id: "save", type: networkRef(), isFrame: false },
		],
	};
	const test: ConditionTest = {
		isNegated: false,
		left: base,
		operator: "==",
		right: network,
	};

	// Act
	const toFrame = changeLeft(test, loop, networkRef, false, scope);
	const toStep = changeLeft(test, saved, networkRef, false, scope);

	// Assert
	expect(toFrame.right).toBeUndefined();
	expect(toStep.right).toEqual(network);
});
