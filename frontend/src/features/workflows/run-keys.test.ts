import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { expect, test } from "vitest";
import {
	isRunTarget,
	listLoopPasses,
	splitStepKey,
	stepKeyOf,
} from "@/features/workflows/run-keys";
import { conditionNode, RAISE_GAS } from "@/test/workflows";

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
