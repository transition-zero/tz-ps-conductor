import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { expect, test } from "vitest";
import { setArgument, updateNode } from "@/features/workflows/form";
import { findStaleSteps } from "@/features/workflows/stale";
import { RAISE_GAS } from "@/test/workflows";

const withFinishedWhen = (form: WorkflowForm, value: boolean): WorkflowForm =>
	updateNode(form, "raise-loop", (node) =>
		node.kind === "loop_until"
			? {
					...node,
					body: node.body.map(
						(inner): WorkflowNode =>
							inner.kind === "finished_when"
								? {
										...inner,
										condition: {
											$compare: [
												{ $output: "solve", attributes: ["is_feasible"] },
												"==",
												value,
											],
										},
									}
								: inner,
					),
				}
			: node,
	);

test("marks nothing when the draft is the run's form", () => {
	// Act
	const stale = findStaleSteps(RAISE_GAS, RAISE_GAS);

	// Assert
	expect(stale.size).toBe(0);
});

test("marks an edited step and every node after it, naming the edit", () => {
	// Arrange
	const draft = setArgument(RAISE_GAS, "raise", "p_nom", { $add: 200 }, false);

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect([...stale]).toEqual([
		["raise", "raise"],
		["save", "raise"],
	]);
});

test("marks every step below a removed node", () => {
	// Arrange
	const draft = { ...RAISE_GAS, steps: RAISE_GAS.steps.slice(1) };

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect([...stale]).toEqual([
		["raise-loop", "load"],
		["solve", "load"],
		["raise", "load"],
		["save", "load"],
	]);
});

test("marks an added step and every node after it", () => {
	// Arrange
	const [load, ...rest] = RAISE_GAS.steps;
	const added: WorkflowNode = {
		kind: "step",
		id: "check",
		step: "workflow.solve",
	};
	const draft = {
		...RAISE_GAS,
		steps: [...(load === undefined ? [] : [load]), added, ...rest],
	};

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect(stale.has("load")).toBe(false);
	expect(stale.get("check")).toBe("check");
	expect(stale.get("solve")).toBe("check");
	expect(stale.get("save")).toBe("check");
});

test("marks a loop's steps when its finished-when test changes, but not when a step inside it alone changes", () => {
	// Arrange
	const tested = withFinishedWhen(RAISE_GAS, true);
	const inner = setArgument(RAISE_GAS, "solve", "on_infeasible", "stop", false);

	// Act
	const byTest = findStaleSteps(tested, RAISE_GAS);
	const byStep = findStaleSteps(inner, RAISE_GAS);

	// Assert
	expect(byTest.get("raise-loop")).toBe("raise-loop");
	expect(byTest.get("solve")).toBe("raise-loop");
	expect(byStep.has("raise-loop")).toBe(false);
	expect(byStep.get("solve")).toBe("solve");
	expect(byStep.get("save")).toBe("solve");
});

test("marks a moved step and every node after it", () => {
	// Arrange
	const [load, loop, save] = RAISE_GAS.steps;
	if (load === undefined || loop === undefined || save === undefined)
		throw new Error("RAISE_GAS has three top-level nodes");
	const draft = { ...RAISE_GAS, steps: [load, save, loop] };

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect(stale.has("load")).toBe(false);
	expect(stale.get("save")).toBe("save");
	expect(stale.get("solve")).toBe("save");
});
