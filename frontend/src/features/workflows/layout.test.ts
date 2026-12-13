import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { expect, test } from "vitest";
import { buildColumn, type ColumnItem } from "@/features/workflows/layout";
import {
	ADD_GAS,
	conditionNode,
	RAISE_GAS,
	TOP_UP_GAS,
	WORKFLOW_STEPS,
} from "@/test/workflows";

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
		for (const block of item.kind === "call"
			? item.body === undefined
				? []
				: [item.body]
			: item.blocks) {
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
	expect(raise?.id).toBe("raise");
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
	expect(odd).toMatchObject({ id: "odd", kind: "step" });
	if (odd?.kind !== "step") throw new Error("no unknown step");
	expect(odd.step).toBeUndefined();
});

test("draws a call's function under its path", () => {
	// Act
	const column = buildColumn(TOP_UP_GAS, WORKFLOW_STEPS);

	// Assert
	const call = byId(column, "head-start");
	if (call?.kind !== "call") throw new Error("no call");
	expect(call.path).toBe("head-start");
	expect(call.fn?.name).toBe("add-gas");
	expect(call.body?.prefix).toBe("head-start/");
	expect(call.body?.ref).toEqual({
		function: "add-gas",
		owner: null,
		branch: "steps",
	});
	expect(call.body?.items.map((item) => [item.id, item.path])).toEqual([
		["add-gas-change", "head-start/add-gas-change"],
	]);
	const inLoop = byId(column, "top-up");
	expect(inLoop?.path).toBe("top-up");
});

test("stops a call of a function already on its path", () => {
	// Arrange
	const cycle: WorkflowForm = {
		...form([{ kind: "call", id: "outer", function: "spin" }]),
		functions: [
			{
				name: "spin",
				parameters: [],
				steps: [{ kind: "call", id: "inner", function: "spin" }],
				result: null,
			},
		],
	};

	// Act
	const column = buildColumn(cycle, WORKFLOW_STEPS);

	// Assert
	const outer = column[0];
	if (outer?.kind !== "call") throw new Error("no call");
	const inner = outer.body?.items[0];
	if (inner?.kind !== "call") throw new Error("no inner call");
	expect(inner.path).toBe("outer/inner");
	expect(inner.fn?.name).toBe("spin");
	expect(inner.body).toBeUndefined();
});

test("draws a call of a missing function without its steps", () => {
	// Arrange
	const missing: WorkflowForm = {
		...form([{ kind: "call", id: "lost", function: "gone" }]),
		functions: [ADD_GAS],
	};

	// Act
	const column = buildColumn(missing, WORKFLOW_STEPS);

	// Assert
	expect(column[0]).toMatchObject({
		kind: "call",
		id: "lost",
		path: "lost",
		fn: undefined,
		body: undefined,
	});
});
