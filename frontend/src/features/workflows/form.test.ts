import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import { expect, test } from "vitest";
import {
	buildNodeId,
	duplicateNode,
	findNode,
	insertNode,
	listIds,
	moveNode,
	moveTo,
	ROOT,
	removeNode,
	renameNode,
	setArgument,
} from "@/features/workflows/form";
import { RAISE_GAS } from "@/test/workflows";

test("names the deleted step as the start of a for each whose start is null", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{ kind: "step" as const, id: "load", step: "workflow.load" },
			{
				kind: "for_each" as const,
				id: "each",
				items: { $var: "base" },
				start: null,
				body: [],
			},
		],
	};

	// Act
	const removal = removeNode(form, "load", () => true);

	// Assert
	expect(removal).toEqual({
		form: {
			...form,
			steps: [{ ...form.steps[1], start: { $output: "load" } }],
		},
	});
});

test("drops a keyword of the input's name when it writes the input", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: [
			{
				kind: "step" as const,
				id: "sum",
				step: "extra.combine",
				input: 1,
				keywords: { values: 2, label: "x" },
			},
		],
	};

	// Act
	const next = setArgument(form, "sum", "values", 3, true);

	// Assert
	expect(next.steps[0]).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		input: 3,
		keywords: { label: "x" },
	});
});

const step = (id: string, name = "workflow.calculate") => ({
	kind: "step" as const,
	id,
	step: name,
});

const BODY = { owner: "raise-loop", branch: "body" } as const;

const loopOf = (form: WorkflowForm, id = "raise-loop") =>
	findNode(form, id) as WorkflowLoopUntilNode;

test("places a node at the start, between and at the end of a block", () => {
	// Act
	const first = insertNode(RAISE_GAS, { block: ROOT, index: 0 }, step("a"));
	const between = insertNode(first, { block: ROOT, index: 2 }, step("b"));
	const last = insertNode(between, { block: ROOT, index: 5 }, step("c"));

	// Assert
	expect(last.steps.map((node) => "id" in node && node.id)).toEqual([
		"a",
		"load",
		"b",
		"raise-loop",
		"save",
		"c",
	]);
});

test("keeps a loop's test after the node it followed when a node is added after it", () => {
	// Act
	const next = insertNode(RAISE_GAS, { block: BODY, index: 1 }, step("new"));

	// Assert
	expect(
		loopOf(next).body.map((node) => ("id" in node ? node.id : node.kind)),
	).toEqual(["solve", "finished_when", "new", "raise"]);
});

test("moves a node up and down within its block, and not past its ends", () => {
	// Act
	const up = moveNode(RAISE_GAS, "save", -1);
	const down = moveNode(up, "load", 1);
	const top = moveNode(down, "save", -1);
	const foot = moveNode(down, "raise-loop", 1);

	// Assert
	expect(listIds(up)).toEqual(["load", "save", "raise-loop", "solve", "raise"]);
	expect(listIds(down)).toEqual([
		"save",
		"load",
		"raise-loop",
		"solve",
		"raise",
	]);
	expect(top).toEqual(down);
	expect(foot).toEqual(down);
});

test("moves a node into a loop body and out of it", () => {
	// Act
	const into = moveTo(RAISE_GAS, "save", { block: BODY, index: 2 });
	const out = moveTo(into, "save", { block: ROOT, index: 0 });

	// Assert
	expect(listIds(into)).toEqual([
		"load",
		"raise-loop",
		"solve",
		"raise",
		"save",
	]);
	expect(listIds(out)).toEqual([
		"save",
		"load",
		"raise-loop",
		"solve",
		"raise",
	]);
});

test("does not move a frame into itself", () => {
	// Act
	const next = moveTo(RAISE_GAS, "raise-loop", { block: BODY, index: 0 });

	// Assert
	expect(next).toBe(RAISE_GAS);
});

test("counts a drop below the node's own place before it is taken out", () => {
	// Act
	const next = moveTo(RAISE_GAS, "load", { block: ROOT, index: 2 });

	// Assert
	expect(next.steps.map((node) => "id" in node && node.id)).toEqual([
		"raise-loop",
		"load",
		"save",
	]);
});

test("duplicates a loop with its test reading the copy's steps", () => {
	// Act
	const { form, id } = duplicateNode(RAISE_GAS, "raise-loop");

	// Assert
	expect(id).toBe("raise-loop-2");
	expect(listIds(form)).toEqual([
		"load",
		"raise-loop",
		"solve",
		"raise",
		"raise-loop-2",
		"solve-2",
		"raise-2",
		"save",
	]);
	expect(loopOf(form, "raise-loop-2").body[1]).toEqual({
		kind: "finished_when",
		condition: { $output: "solve-2", attributes: ["is_feasible"] },
		value: { $output: "solve-2", attributes: ["network"] },
	});
});

test("names an id from a step name, apart from the ids taken", () => {
	// Arrange
	const taken = { ...RAISE_GAS, steps: [step("update-component")] };

	// Act
	const ids = [
		buildNodeId(RAISE_GAS, "workflow.update_component"),
		buildNodeId(taken, "workflow.update_component"),
		buildNodeId(RAISE_GAS, "9x"),
		buildNodeId(RAISE_GAS, "___"),
	];

	// Assert
	expect(ids).toEqual(["update-component", "update-component-2", "x", "step"]);
});

test("removes a loop and everything in it, pinning the node after it", () => {
	// Arrange
	const form = {
		...RAISE_GAS,
		steps: RAISE_GAS.steps.map((node) =>
			"id" in node && node.id === "save" ? step("save", "workflow.save") : node,
		),
	};

	// Act
	const removal = removeNode(form, "raise-loop", () => true);

	// Assert
	expect(removal).toEqual({
		form: {
			...form,
			steps: [
				form.steps[0],
				{ ...step("save", "workflow.save"), input: { $output: "raise-loop" } },
			],
		},
	});
});

test("refuses to remove a node a loop after it reads by position", () => {
	// Act
	const removal = removeNode(RAISE_GAS, "load", () => true);

	// Assert
	expect(removal).toEqual({ blockedBy: "raise-loop" });
});

test("renames a node and every read of it", () => {
	// Act
	const next = renameNode(RAISE_GAS, "solve", "run");

	// Assert
	expect(listIds(next)).toEqual(["load", "raise-loop", "run", "raise", "save"]);
	expect(loopOf(next).body[1]).toEqual({
		kind: "finished_when",
		condition: { $output: "run", attributes: ["is_feasible"] },
		value: { $output: "run", attributes: ["network"] },
	});
});
