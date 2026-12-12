import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { expect, test } from "vitest";
import { buildColumn, type ColumnItem } from "@/features/workflows/layout";
import { conditionNode, RAISE_GAS, WORKFLOW_STEPS } from "@/test/workflows";

const form = (steps: WorkflowForm["steps"]): WorkflowForm => ({
	name: "sketch",
	variables: [],
	steps,
});

const byId = (
	items: readonly ColumnItem[],
	id: string,
): ColumnItem | undefined => {
	for (const item of items) {
		if (item.id === id) return item;
		if (item.kind === "step") continue;
		for (const block of item.blocks) {
			const found = byId(block.items, id);
			if (found !== undefined) return found;
		}
	}
	return undefined;
};

test("lays a loop out as a frame around its body", () => {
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
	expect(solve?.id).toBe("solve");
	expect(raise?.loops).toEqual(["raise-loop"]);
	expect(raise?.block).toEqual({ owner: "raise-loop", branch: "body" });
	expect(raise?.index).toBe(1);
});

test("lays out a condition's two branches", () => {
	// Arrange
	const sketch = form([
		{ kind: "step", id: "load", step: "workflow.load", input: { $var: "b" } },
		conditionNode(
			"if",
			true,
			[{ kind: "step", id: "solve", step: "workflow.solve" }],
			[{ kind: "step", id: "calc", step: "workflow.calculate" }],
		),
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
	expect(condition.blocks.map((block) => block.items[0]?.id)).toEqual([
		"solve",
		"calc",
	]);
	expect(condition.loops).toEqual([]);
	expect(byId(column, "solve")?.loops).toEqual([]);
});

test("leaves the finished-when test out of the column", () => {
	// Act
	const column = buildColumn(RAISE_GAS, WORKFLOW_STEPS);

	// Assert
	const loop = byId(column, "raise-loop");
	expect(
		loop?.kind === "loop_until" &&
			loop.blocks[0]?.items.map((item) => item.kind),
	).toEqual(["step", "step"]);
});

test("lays out a step the catalog lacks without its description", () => {
	// Arrange
	const sketch = form([{ kind: "step", id: "odd", step: "extra.odd" }]);

	// Act
	const column = buildColumn(sketch, WORKFLOW_STEPS);

	// Assert
	const odd = column[0];
	expect(odd?.kind === "step" && odd.step).toBeUndefined();
});
