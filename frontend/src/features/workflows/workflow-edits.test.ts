import type { OnLimit } from "@tz-ps-conductor/sdk/generated/model/onLimit";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { expect, test } from "vitest";
import {
	addNode,
	buildLoopNode,
	buildStepId,
	buildStepNode,
	findNode,
	isStepId,
	orderNodes,
	removeNode,
	setFinishedWhen,
	setKeyword,
} from "./workflow-edits";

const EMPTY: WorkflowForm = { name: "raise-gas", variables: [], steps: [] };

function withSteps(...names: string[]): WorkflowForm {
	return names.reduce(
		(form, name) => addNode(form, buildStepNode(form, name)),
		EMPTY,
	);
}

function listIds(form: WorkflowForm): string[] {
	return form.steps.map((node) =>
		node.kind === "finished_when" ? "finished_when" : node.id,
	);
}

test("a step id comes from the last part of the step name", () => {
	expect(buildStepId(EMPTY, "workflow.update_component")).toBe(
		"update-component",
	);
});

test("a second step of one name takes the next free id", () => {
	// Arrange
	const form = withSteps("workflow.solve");

	// Act
	const id = buildStepId(form, "workflow.solve");

	// Assert
	expect(id).toBe("solve-2");
});

test("every id the editor makes obeys the step id rule", () => {
	for (const name of ["workflow.solve", "My Step!", "2nd", "workflow."]) {
		expect(isStepId(buildStepId(EMPTY, name))).toBe(true);
	}
});

test("an id is unique across every level, so a loop's body counts", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const withLoop = addNode(EMPTY, loop);
	const inside = addNode(
		withLoop,
		buildStepNode(withLoop, "workflow.solve"),
		loop.id,
	);

	// Act
	const id = buildStepId(inside, "workflow.solve");

	// Assert
	expect(id).toBe("solve-2");
});

test("a step added after a node sits straight after it", () => {
	// Arrange
	const form = withSteps("workflow.load", "workflow.save");

	// Act
	const added = addNode(form, buildStepNode(form, "workflow.solve"), "load");

	// Assert
	expect(listIds(added)).toEqual(["load", "solve", "save"]);
});

test("a step added while a loop is selected joins the loop's body", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const form = addNode(EMPTY, loop);

	// Act
	const added = addNode(form, buildStepNode(form, "workflow.solve"), loop.id);

	// Assert
	const held = findNode(added.steps, loop.id);
	expect(
		held?.kind === "loop_until" && listIds({ ...EMPTY, steps: held.body }),
	).toEqual(["solve"]);
	// The step joins the pass alone, so it does not also follow the loop.
	expect(listIds(added)).toEqual([loop.id]);
});

test("a step added into a body sits before the finished-when test", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const form = setFinishedWhen(addNode(EMPTY, loop), loop.id, true, null);

	// Act
	const added = addNode(form, buildStepNode(form, "workflow.solve"), loop.id);

	// Assert
	const held = findNode(added.steps, loop.id);
	expect(
		held?.kind === "loop_until" && listIds({ ...EMPTY, steps: held.body }),
	).toEqual(["solve", "finished_when"]);
});

test("a finished-when test replaces the one the loop already has", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const once = setFinishedWhen(addNode(EMPTY, loop), loop.id, true, null);

	// Act
	const twice = setFinishedWhen(once, loop.id, false, 1);

	// Assert
	const held = findNode(twice.steps, loop.id);
	expect(held?.kind === "loop_until" && held.body).toEqual([
		{ kind: "finished_when", condition: false, value: 1 },
	]);
});

test("a node is removed from a loop's body", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const form = addNode(
		addNode(EMPTY, loop),
		buildStepNode(EMPTY, "workflow.solve"),
		loop.id,
	);

	// Act
	const removed = removeNode(form, "solve");

	// Assert
	expect(findNode(removed.steps, "solve")).toBeUndefined();
	expect(findNode(removed.steps, loop.id)).toBeDefined();
});

test("a keyword is written on its step and the others stay", () => {
	// Arrange
	const form = setKeyword(
		withSteps("workflow.change"),
		"change",
		"component_type",
		"Generator",
	);

	// Act
	const twice = setKeyword(form, "change", "name", "gas");

	// Assert
	const held = findNode(twice.steps, "change");
	expect(held?.kind === "step" && held.keywords).toEqual({
		component_type: "Generator",
		name: "gas",
	});
});

test("a node dropped outside the loop leaves the loop's body", () => {
	// Arrange
	const form = {
		name: "raise-gas",
		variables: [],
		steps: [
			{
				kind: "loop_until" as const,
				id: "loop",
				max_passes: 5,
				on_limit: "fail" as OnLimit,
				body: [
					{ kind: "step" as const, id: "solve", step: "workflow.solve" },
					{ kind: "step" as const, id: "save", step: "workflow.save" },
				],
			},
		],
	};

	// Act
	const moved = orderNodes(form, undefined, ["save", "loop"]);

	// Assert
	expect(readIds(moved.steps)).toEqual(["save", "loop"]);
	const loop = moved.steps[1];
	expect(readBody(loop).map((node) => node.id)).toEqual(["solve"]);
});

test("a node dropped inside a loop joins the loop's body", () => {
	// Arrange
	const form = {
		name: "raise-gas",
		variables: [],
		steps: [
			{ kind: "step" as const, id: "save", step: "workflow.save" },
			{
				kind: "loop_until" as const,
				id: "loop",
				max_passes: 5,
				on_limit: "fail" as OnLimit,
				body: [{ kind: "step" as const, id: "solve", step: "workflow.solve" }],
			},
		],
	};

	// Act
	const moved = orderNodes(form, "loop", ["solve", "save"]);

	// Assert
	expect(readIds(moved.steps)).toEqual(["loop"]);
	const loop = moved.steps[0];
	expect(readBody(loop).map((node) => node.id)).toEqual(["solve", "save"]);
});

function readBody(node: WorkflowNode | undefined): { id: string }[] {
	return node?.kind === "loop_until"
		? node.body.filter((held) => held.kind !== "finished_when")
		: [];
}

function readIds(nodes: readonly WorkflowNode[]): string[] {
	return nodes
		.filter((node) => node.kind !== "finished_when")
		.map((node) => node.id);
}
