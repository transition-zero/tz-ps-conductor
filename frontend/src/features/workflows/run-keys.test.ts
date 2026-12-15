import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { expect, test } from "vitest";
import {
	findPathNode,
	hasOutput,
	isRunTarget,
	isUse,
	listLoopPasses,
	nodePlaceOf,
	pathOfKey,
	splitStepKey,
	stepKeyOf,
} from "@/features/workflows/run-keys";
import {
	ADD_GAS,
	conditionNode,
	RAISE_GAS,
	TOP_UP_GAS,
} from "@/test/workflows";

const loopNodes = (count: number): WorkflowRunNodes => ({
	status: "running",
	nodes: Array.from({ length: count }, (_, index) => ({
		step_key: `raise-loop/${index + 1}/solve`,
		step_id: "solve",
		passes: [index + 1],
		status: "succeeded" as const,
		detail: null,
	})),
	passes: Array.from({ length: count }, (_, index) => ({
		loop_key: "raise-loop",
		passes: [index + 1],
		status: "succeeded" as const,
		detail: null,
		item: null,
	})),
});

const BRANCHED: WorkflowForm = {
	name: "branched",
	variables: [],
	steps: [
		conditionNode("check", { $var: "flag" }, [
			{ kind: "step", id: "inner", step: "workflow.solve" },
		]),
		{ kind: "for_each", id: "years", items: [2030, 2040], body: [] },
	],
};

test("keys a top-level step by its id", () => {
	// Act
	const key = stepKeyOf(RAISE_GAS, undefined, "load");

	// Assert
	expect(key).toEqual({ key: "load", passes: [] });
});

test("keys a step in a loop by the loop's newest pass", () => {
	// Act
	const key = stepKeyOf(RAISE_GAS, loopNodes(3), "solve");

	// Assert
	expect(key).toEqual({ key: "raise-loop/3/solve", passes: [3] });
});

test("keys a step in a loop by the picked pass", () => {
	// Act
	const key = stepKeyOf(RAISE_GAS, loopNodes(3), "solve", { "raise-loop": 2 });

	// Assert
	expect(key).toEqual({ key: "raise-loop/2/solve", passes: [2] });
});

test("keys a step by the newest pass when the picked one is absent", () => {
	// Act
	const key = stepKeyOf(RAISE_GAS, loopNodes(3), "solve", { "raise-loop": 7 });

	// Assert
	expect(key).toEqual({ key: "raise-loop/3/solve", passes: [3] });
});

test("lists a loop's passes in order", () => {
	// Arrange
	const nodes = loopNodes(3);
	nodes.passes.reverse();

	// Act
	const passes = listLoopPasses(nodes, "raise-loop");

	// Assert
	expect(passes.map((pass) => pass.passes)).toEqual([[1], [2], [3]]);
	expect(listLoopPasses(nodes, "other")).toEqual([]);
	expect(listLoopPasses(undefined, "raise-loop")).toEqual([]);
});

test("keys a step in a loop the run has not reached by pass 1", () => {
	// Act
	const key = stepKeyOf(RAISE_GAS, undefined, "solve");

	// Assert
	expect(key).toEqual({ key: "raise-loop/1/solve", passes: [1] });
});

test("keys a loop by its id alone", () => {
	// Act
	const key = stepKeyOf(RAISE_GAS, loopNodes(3), "raise-loop");

	// Assert
	expect(key).toEqual({ key: "raise-loop", passes: [] });
});

test("adds nothing for a condition around a step", () => {
	// Act
	const key = stepKeyOf(BRANCHED, undefined, "inner");

	// Assert
	expect(key).toEqual({ key: "inner", passes: [] });
});

test("has no key for a condition", () => {
	// Act
	const key = stepKeyOf(BRANCHED, undefined, "check");

	// Assert
	expect(key).toBeUndefined();
	expect(stepKeyOf(BRANCHED, undefined, "gone")).toBeUndefined();
	expect(isRunTarget(BRANCHED, "check")).toBe(false);
	expect(isRunTarget(BRANCHED, "inner")).toBe(true);
	expect(isRunTarget(BRANCHED, "years")).toBe(true);
	expect(isRunTarget(RAISE_GAS, "raise-loop")).toBe(true);
	expect(isRunTarget(RAISE_GAS, "gone")).toBe(false);
});

test("splits a step key into its id and passes", () => {
	// Act
	const keys = ["load", "raise-loop/2/solve", "years/3/inner/2/solve"].map(
		splitStepKey,
	);

	// Assert
	expect(keys).toEqual([
		{ id: "load", passes: [], isPass: false },
		{ id: "solve", passes: [2], isPass: false },
		{ id: "solve", passes: [3, 2], isPass: false },
	]);
});

test("tells a pass's own key apart", () => {
	// Act
	const keys = ["raise-loop", "raise-loop/2", "years/3/inner/2"].map(
		splitStepKey,
	);

	// Assert
	expect(keys).toEqual([
		{ id: "raise-loop", passes: [], isPass: false },
		{ id: "raise-loop", passes: [2], isPass: true },
		{ id: "inner", passes: [3, 2], isPass: true },
	]);
});

const passesOf = (loopKey: string, count: number): WorkflowRunNodes => ({
	status: "running",
	nodes: [],
	passes: Array.from({ length: count }, (_, index) => ({
		loop_key: loopKey,
		passes: [index + 1],
		status: "succeeded" as const,
		detail: null,
		item: null,
	})),
});

const GROWING: WorkflowForm = {
	...TOP_UP_GAS,
	functions: [
		{
			...ADD_GAS,
			steps: [
				...ADD_GAS.steps,
				{
					kind: "loop_until",
					id: "grow-loop",
					max_passes: 5,
					on_limit: "stop",
					body: [{ kind: "step", id: "grow-add", step: "workflow.change" }],
				},
			],
		},
	],
};

test("places a step of a call inside a loop at its call's key", () => {
	// Act
	const place = nodePlaceOf(
		TOP_UP_GAS,
		passesOf("top-up-loop", 3),
		"top-up/add-gas-change",
		{ "top-up-loop": 2 },
	);

	// Assert
	expect(place).toEqual({
		key: "top-up-loop/2/top-up/add-gas-change",
		passes: [2],
	});
});

test("places a loop inside a call", () => {
	// Act
	const loop = nodePlaceOf(GROWING, undefined, "head-start/grow-loop");
	const step = nodePlaceOf(
		GROWING,
		passesOf("head-start/grow-loop", 4),
		"head-start/grow-add",
		{ "head-start/grow-loop": 3 },
	);

	// Assert
	expect(loop).toEqual({ key: "head-start/grow-loop", passes: [] });
	expect(step).toEqual({
		key: "head-start/grow-loop/3/grow-add",
		passes: [3],
	});
});

test("takes the call level out of a key for its path", () => {
	// Act
	const paths = [
		"top-up-loop/2/top-up/add-gas-change",
		"raise-loop/3/solve",
		"load",
		"raise-loop/2",
	].map(pathOfKey);

	// Assert
	expect(paths).toEqual([
		"top-up/add-gas-change",
		"solve",
		"load",
		"raise-loop",
	]);
});

test("names no use for a function's step by its bare id", () => {
	// Act
	const bare = isUse(TOP_UP_GAS, "add-gas-change");

	// Assert
	expect(bare).toBe(false);
	expect(isRunTarget(TOP_UP_GAS, "add-gas-change")).toBe(false);
	expect(nodePlaceOf(TOP_UP_GAS, undefined, "add-gas-change")).toBeUndefined();
	expect(findPathNode(TOP_UP_GAS, "add-gas-change")?.kind).toBe("step");
	expect(isUse(TOP_UP_GAS, "head-start/add-gas-change")).toBe(true);
	expect(isRunTarget(TOP_UP_GAS, "top-up/add-gas-change")).toBe(true);
	expect(isUse(TOP_UP_GAS, "load")).toBe(true);
});

test("refuses a path through a call that does not hold the step", () => {
	// Act
	const paths = [
		"load/add-gas-change",
		"head-start/top-up-solve",
		"head-start/gone",
		"gone/add-gas-change",
	].map((path) => findPathNode(TOP_UP_GAS, path));

	// Assert
	expect(paths).toEqual([undefined, undefined, undefined, undefined]);
	expect(isUse(TOP_UP_GAS, "load/add-gas-change")).toBe(false);
});

test("counts not converged as an output of a call only", () => {
	// Act
	const call = hasOutput("not_converged", "call");

	// Assert
	expect(call).toBe(true);
	expect(hasOutput("not_converged", "step")).toBe(false);
	expect(hasOutput("succeeded", "step")).toBe(true);
	expect(hasOutput("failed", "call")).toBe(false);
});
