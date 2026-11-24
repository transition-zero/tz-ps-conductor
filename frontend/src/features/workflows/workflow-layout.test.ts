import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { expect, test } from "vitest";
import {
	addNode,
	buildLoopNode,
	buildStepNode,
	removeNode,
} from "./workflow-edits";
import { reconcileLayout } from "./workflow-layout";

const EMPTY: WorkflowForm = { name: "raise-gas", variables: [], steps: [] };

const PLACE = { x: 40, y: 120 };
const OTHER_PLACE = { x: 8, y: 240 };

function withSolve(): WorkflowForm {
	return addNode(EMPTY, buildStepNode(EMPTY, "workflow.solve"));
}

test("a place whose step the form still holds stays", () => {
	// Arrange
	const form = withSolve();

	// Act
	const kept = reconcileLayout(form, { solve: PLACE });

	// Assert
	expect(kept).toEqual({ solve: PLACE });
});

test("a place whose step is gone is dropped, and the place beside it stays", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const held = addNode(
		addNode(EMPTY, loop),
		buildStepNode(EMPTY, "workflow.solve"),
	);
	const form = removeNode(held, "solve");

	// Act
	const kept = reconcileLayout(form, {
		solve: PLACE,
		[loop.id]: OTHER_PLACE,
	});

	// Assert
	expect(kept).toEqual({ [loop.id]: OTHER_PLACE });
});

test("a place of a step inside a loop stays", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const form = addNode(
		addNode(EMPTY, loop),
		buildStepNode(EMPTY, "workflow.solve"),
		loop.id,
	);

	// Act
	const kept = reconcileLayout(form, { solve: PLACE, [loop.id]: PLACE });

	// Assert
	expect(kept).toEqual({ solve: PLACE, [loop.id]: PLACE });
});

test("the layout that drops nothing is the one that was given", () => {
	// Arrange
	const form = withSolve();
	const layout = { solve: PLACE };

	// Act
	const kept = reconcileLayout(form, layout);

	// Assert
	// The editor writes the draft on every change, so a new object each time would make
	// every change look like a move.
	expect(kept).toBe(layout);
});

test("a step with no place is left to the automatic layout", () => {
	// Arrange
	const form = withSolve();

	// Act
	const kept = reconcileLayout(form, {});

	// Assert
	expect(kept).toEqual({});
});

test("a place of a node the graph draws for a node the form holds stays", () => {
	// Arrange
	const loop = buildLoopNode(EMPTY);
	const form = addNode(EMPTY, loop);

	// Act
	// The graph draws a loop's input and its finished-when test as nodes of their own,
	// named after the loop, and a modeller can move either.
	const kept = reconcileLayout(form, {
		[`${loop.id}:input`]: PLACE,
		[`${loop.id}:finished-when`]: PLACE,
	});

	// Assert
	expect(kept).toEqual({
		[`${loop.id}:input`]: PLACE,
		[`${loop.id}:finished-when`]: PLACE,
	});
});

test("a place of a node the graph draws for a node that is gone is dropped", () => {
	// Arrange and act
	const kept = reconcileLayout(EMPTY, { "raise-loop:input": PLACE });

	// Assert
	expect(kept).toEqual({});
});

test("a place of a step inside a branch stays", () => {
	// Arrange
	const form: WorkflowForm = {
		...EMPTY,
		steps: [
			{
				kind: "condition",
				id: "is-cheap",
				condition: true,
				// biome-ignore lint/suspicious/noThenProperty: the contract names a condition's first branch `then`.
				then: [{ kind: "step", id: "solve", step: "workflow.solve" }],
				otherwise: [],
			},
		],
	};

	// Act
	const kept = reconcileLayout(form, { solve: PLACE });

	// Assert
	expect(kept).toEqual({ solve: PLACE });
});
