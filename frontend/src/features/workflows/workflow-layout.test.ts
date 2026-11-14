import type { WorkflowForm } from "@tz-ps-composer/sdk/generated/model/workflowForm";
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

test("a place whose step is gone is dropped", () => {
	// Arrange
	const form = removeNode(withSolve(), "solve");

	// Act
	const kept = reconcileLayout(form, { solve: PLACE });

	// Assert
	expect(kept).toEqual({});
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
