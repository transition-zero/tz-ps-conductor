import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { expect, test } from "vitest";
import { setArgument, updateNode } from "@/features/workflows/form";
import {
	setCallArgument,
	setParameterDefault,
} from "@/features/workflows/functions";
import { findStaleSteps, staleOf } from "@/features/workflows/stale";
import { RAISE_GAS, TOP_UP_GAS } from "@/test/workflows";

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
	const draft = setArgument(RAISE_GAS, "load", "network", "other", false);

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect([...stale]).toEqual([
		["load", "load"],
		["raise-loop", "load"],
		["solve", "load"],
		["raise", "load"],
		["save", "load"],
	]);
});

test("marks a whole loop when a step inside it changes, since each pass runs it again", () => {
	// Arrange
	const draft = setArgument(RAISE_GAS, "raise", "p_nom", { $add: 200 }, false);

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect([...stale]).toEqual([
		["raise-loop", "raise"],
		["solve", "raise"],
		["raise", "raise"],
		["save", "raise"],
	]);
});

test("marks the outermost loop around an edit in a nested loop", () => {
	// Arrange
	const nested: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			{
				kind: "for_each",
				id: "years",
				items: [2030, 2040],
				body: RAISE_GAS.steps,
			},
		],
	};
	const draft = setArgument(nested, "raise", "p_nom", { $add: 200 }, false);

	// Act
	const stale = findStaleSteps(draft, nested);

	// Assert
	expect(stale.get("years")).toBe("raise");
	expect(stale.get("load")).toBe("raise");
});

test("marks the loop a step was moved out of", () => {
	// Arrange
	const [load, loop, save] = RAISE_GAS.steps;
	if (
		load?.kind !== "step" ||
		loop?.kind !== "loop_until" ||
		save === undefined
	)
		throw new Error("RAISE_GAS has three top-level nodes");
	const raise = loop.body.at(-1);
	if (raise === undefined) throw new Error("raise-loop ends with raise");
	const draft = {
		...RAISE_GAS,
		steps: [load, { ...loop, body: loop.body.slice(0, -1) }, raise, save],
	};

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect(stale.has("load")).toBe(false);
	expect(stale.get("raise-loop")).toBe("raise");
	expect(stale.get("solve")).toBe("raise");
});

test("marks the loop a step was removed from", () => {
	// Arrange
	const [load, loop, save] = RAISE_GAS.steps;
	if (load === undefined || loop?.kind !== "loop_until" || save === undefined)
		throw new Error("RAISE_GAS has three top-level nodes");
	const draft = {
		...RAISE_GAS,
		steps: [load, { ...loop, body: loop.body.slice(0, -1) }, save],
	};

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect(stale.has("load")).toBe(false);
	expect(stale.get("raise-loop")).toBe("raise");
	expect(stale.get("solve")).toBe("raise");
	expect(stale.get("save")).toBe("raise");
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

test("marks a loop and its steps when its finished-when test or a step inside it changes", () => {
	// Arrange
	const tested = withFinishedWhen(RAISE_GAS, true);
	const inner = setArgument(RAISE_GAS, "solve", "on_infeasible", "stop", false);

	// Act
	const byTest = findStaleSteps(tested, RAISE_GAS);
	const byStep = findStaleSteps(inner, RAISE_GAS);

	// Assert
	expect(byTest.get("raise-loop")).toBe("raise-loop");
	expect(byTest.get("solve")).toBe("raise-loop");
	expect(byStep.get("raise-loop")).toBe("solve");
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

test("marks the loop that ends the workflow when its last step is removed", () => {
	// Arrange
	const [load, loop] = RAISE_GAS.steps;
	if (load === undefined || loop?.kind !== "loop_until")
		throw new Error("RAISE_GAS starts with load and raise-loop");
	const ran = { ...RAISE_GAS, steps: [load, loop] };
	const draft = {
		...RAISE_GAS,
		steps: [load, { ...loop, body: loop.body.slice(0, -1) }],
	};

	// Act
	const stale = findStaleSteps(draft, ran);

	// Assert
	expect([...stale]).toEqual([
		["raise-loop", "raise"],
		["solve", "raise"],
	]);
});

test("marks the outermost loop when the last step of a nested loop's tail is removed", () => {
	// Arrange
	const [load, loop] = RAISE_GAS.steps;
	if (load === undefined || loop?.kind !== "loop_until")
		throw new Error("RAISE_GAS starts with load and raise-loop");
	const nest = (body: WorkflowNode[]): WorkflowForm => ({
		...RAISE_GAS,
		steps: [{ kind: "for_each", id: "years", items: [2030, 2040], body }],
	});
	const ran = nest([load, loop]);
	const draft = nest([load, { ...loop, body: loop.body.slice(0, -1) }]);

	// Act
	const stale = findStaleSteps(draft, ran);

	// Assert
	expect([...stale]).toEqual([
		["years", "raise"],
		["load", "raise"],
		["raise-loop", "raise"],
		["solve", "raise"],
	]);
});

test("marks the loop a step was moved out of past the next top-level step", () => {
	// Arrange
	const [load, loop, save] = RAISE_GAS.steps;
	if (load === undefined || loop?.kind !== "loop_until" || save === undefined)
		throw new Error("RAISE_GAS has three top-level nodes");
	const raise = loop.body.at(-1);
	if (raise === undefined) throw new Error("raise-loop ends with raise");
	const draft = {
		...RAISE_GAS,
		steps: [load, { ...loop, body: loop.body.slice(0, -1) }, save, raise],
	};

	// Act
	const stale = findStaleSteps(draft, RAISE_GAS);

	// Assert
	expect([...stale]).toEqual([
		["raise-loop", "raise"],
		["solve", "raise"],
		["save", "raise"],
		["raise", "raise"],
	]);
});

test("marks the loop a step was moved into when a step before it was also removed", () => {
	// Arrange
	const step = (id: string): WorkflowNode => ({
		kind: "step",
		id,
		step: "workflow.load",
	});
	const loop = (id: string, body: WorkflowNode[]): WorkflowNode => ({
		kind: "loop_until",
		id,
		max_passes: 3,
		on_limit: "stop",
		body,
	});
	const ran: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			loop("a", [step("x")]),
			step("r"),
			loop("b", [step("y"), step("z")]),
		],
	};
	const draft: WorkflowForm = {
		...RAISE_GAS,
		steps: [loop("a", [step("x"), step("y")]), loop("b", [step("z")])],
	};

	// Act
	const stale = findStaleSteps(draft, ran);

	// Assert
	expect([...stale.keys()]).toEqual(["a", "x", "y", "b", "z"]);
});

test("marks nothing when an argument is removed and put back, whatever order its keywords come in", () => {
	// Arrange
	const removed = setArgument(RAISE_GAS, "raise", "name", undefined, false);
	const restored = setArgument(removed, "raise", "name", "gas", false);

	// Act
	const stale = findStaleSteps(restored, RAISE_GAS);

	// Assert
	expect(stale.size).toBe(0);
});

test("marks a loop when its finished-when test moves past a step", () => {
	// Arrange
	const moved = updateNode(RAISE_GAS, "raise-loop", (node) => {
		if (node.kind !== "loop_until") return node;
		const [solve, test, raise] = node.body;
		if (solve === undefined || test === undefined || raise === undefined)
			return node;
		return { ...node, body: [solve, raise, test] };
	});

	// Act
	const stale = findStaleSteps(moved, RAISE_GAS);

	// Assert
	expect(stale.get("raise-loop")).toBe("raise-loop");
});

test("marks every call of an edited function and what follows it", () => {
	// Arrange
	const draft = setParameterDefault(TOP_UP_GAS, "add-gas", "mw", 30);

	// Act
	const stale = findStaleSteps(draft, TOP_UP_GAS);

	// Assert
	expect([...stale]).toEqual([
		["head-start", "head-start"],
		["top-up-loop", "head-start"],
		["top-up-solve", "head-start"],
		["top-up", "head-start"],
	]);
});

test("marks a step inside a call as its outermost call is", () => {
	// Arrange
	const draft = setCallArgument(TOP_UP_GAS, "top-up", "mw", 25);

	// Act
	const stale = findStaleSteps(draft, TOP_UP_GAS);

	// Assert
	expect(staleOf(stale, "top-up/add-gas-change")).toBe("top-up");
	expect(staleOf(stale, "head-start/add-gas-change")).toBeUndefined();
	expect(staleOf(stale, "top-up-solve")).toBe("top-up");
	expect(staleOf(stale, "add-gas-change")).toBeUndefined();
});
