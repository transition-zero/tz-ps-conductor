import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { expect, test } from "vitest";
import { THEN } from "@/features/workflows/form";
import { buildColumn, flattenColumn } from "@/features/workflows/layout";
import { RAISE_GAS, WORKFLOW_STEPS } from "@/test/workflows";

const form = (steps: WorkflowForm["steps"]): WorkflowForm => ({
	name: "sketch",
	variables: [],
	steps,
});

const byId = (column: ReturnType<typeof buildColumn>, id: string) =>
	flattenColumn(column).find((item) => item.id === id);

test("lays a loop out as a frame whose body reads what flows into it", () => {
	// Act
	const column = buildColumn(RAISE_GAS, WORKFLOW_STEPS);

	// Assert
	expect(column.map((item) => [item.kind, item.id])).toEqual([
		["step", "load"],
		["loop_until", "raise-loop"],
		["step", "save"],
	]);
	const loop = column[1];
	if (loop?.kind !== "loop_until") throw new Error("no loop");
	const [solve, raise] = loop.blocks[0]?.items ?? [];
	expect(solve?.takes?.kind).toBe("network");
	expect(solve?.gives.kind).toBe("model");
	expect(raise?.takes?.kind).toBe("network");
	expect(raise?.loops).toEqual(["raise-loop"]);
});

test("puts what is above a node, and its loops, in its scope", () => {
	// Act
	const column = buildColumn(RAISE_GAS, WORKFLOW_STEPS);

	// Assert
	const raise = byId(column, "raise");
	expect(raise?.scope.outputs.map((output) => output.id)).toEqual([
		"load",
		"solve",
	]);
	expect(raise?.scope.loops).toEqual([
		{ id: "raise-loop", kind: "loop_until" },
	]);
	const save = byId(column, "save");
	expect(save?.scope.outputs.map((output) => output.id)).toEqual([
		"load",
		"solve",
		"raise",
		"raise-loop",
	]);
});

test("lays out a condition's two branches with the same input", () => {
	// Arrange
	const sketch = form([
		{ kind: "step", id: "load", step: "workflow.load", input: { $var: "b" } },
		{
			kind: "condition",
			id: "if",
			condition: true,
			[THEN]: [{ kind: "step", id: "solve", step: "workflow.solve" }],
			otherwise: [{ kind: "step", id: "calc", step: "workflow.calculate" }],
		},
	]);

	// Act
	const column = buildColumn(sketch, WORKFLOW_STEPS);

	// Assert
	const condition = column[1];
	if (condition?.kind !== "condition") throw new Error("no condition");
	expect(condition.blocks.map((block) => block.ref.branch)).toEqual([
		"then",
		"otherwise",
	]);
	expect(condition.blocks.map((block) => block.takes?.kind)).toEqual([
		"network",
		"network",
	]);
	expect(condition.loops).toEqual([]);
});

test("takes a for-each's start over what flows in", () => {
	// Arrange
	const sketch = form([
		{ kind: "step", id: "load", step: "workflow.load", input: { $var: "b" } },
		{ kind: "step", id: "solve", step: "workflow.solve" },
		{
			kind: "for_each",
			id: "years",
			start: { $output: "load" },
			items: { $output: "solve" },
			body: [{ kind: "step", id: "raise", step: "workflow.change" }],
		},
	]);

	// Act
	const column = buildColumn(sketch, WORKFLOW_STEPS);

	// Assert
	const each = column[2];
	expect(each?.takes?.kind).toBe("model");
	expect(each?.gives.kind).toBe("network");
	expect(byId(column, "raise")?.takes?.kind).toBe("network");
});

test("leaves the finished-when test out of the column", () => {
	// Act
	const items = flattenColumn(buildColumn(RAISE_GAS, WORKFLOW_STEPS));

	// Assert
	const loop = items.find((item) => item.id === "raise-loop");
	expect(
		loop?.kind === "loop_until" &&
			loop.blocks[0]?.items.map((item) => item.kind),
	).toEqual(["step", "step"]);
});

test("marks a step that reads a number where it takes a network", () => {
	// Arrange
	const sketch = form([
		{ kind: "step", id: "load", step: "workflow.load", input: { $var: "b" } },
		{
			kind: "step",
			id: "calc",
			step: "workflow.calculate",
			keywords: { expression: "1" },
		},
		{ kind: "step", id: "save", step: "workflow.save" },
	]);

	// Act
	const column = buildColumn(sketch, WORKFLOW_STEPS);

	// Assert
	const save = byId(column, "save");
	expect(save?.kind === "step" && save.isMismatched).toBe(true);
	const calc = byId(column, "calc");
	expect(calc?.kind === "step" && calc.isMismatched).toBe(false);
});

test("lays out a step the catalog lacks with an unknown output", () => {
	// Arrange
	const sketch = form([{ kind: "step", id: "odd", step: "extra.odd" }]);

	// Act
	const column = buildColumn(sketch, WORKFLOW_STEPS);

	// Assert
	const odd = column[0];
	expect(odd?.kind === "step" && odd.step).toBeUndefined();
	expect(odd?.gives.kind).toBe("unknown");
});

test("flattens frames before their insides", () => {
	// Act
	const items = flattenColumn(buildColumn(RAISE_GAS, WORKFLOW_STEPS));

	// Assert
	expect(items.map((item) => item.id)).toEqual([
		"load",
		"raise-loop",
		"solve",
		"raise",
		"save",
	]);
});
