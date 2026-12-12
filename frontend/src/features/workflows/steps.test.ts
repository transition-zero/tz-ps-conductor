import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import { expect, test } from "vitest";
import { findNode, ROOT } from "@/features/workflows/form";
import { insertStep, listPickerSteps } from "@/features/workflows/steps";
import {
	EXTRA_STEPS,
	RAISE_GAS,
	UNADDABLE_STEP,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const BODY = { owner: "raise-loop", branch: "body" } as const;

const named = (name: string) =>
	[...WORKFLOW_STEPS, ...EXTRA_STEPS].find(
		(step) => step.name === name,
	) as WorkflowStepDescription;

const names = (groups: ReturnType<typeof listPickerSteps>["groups"]) =>
	groups.map((group) => [group.name, group.steps.map((step) => step.label)]);

const LOAD_SAVE: WorkflowForm = {
	...RAISE_GAS,
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{ kind: "step", id: "save", step: "workflow.save" },
	],
};

test("groups the steps as the catalog does, with Other last", () => {
	// Act
	const { groups } = listPickerSteps(
		[...WORKFLOW_STEPS, EXTRA_STEPS[0] as WorkflowStepDescription],
		"",
		false,
	);

	// Assert
	expect(names(groups)).toEqual([
		["Calculate", ["Calculate"]],
		["Model", ["Change", "Solve"]],
		["Storage", ["Load", "Save"]],
		[null, ["Capped"]],
	]);
});

test("finds a step by its label, name or group, case-blind", () => {
	// Act
	const byLabel = listPickerSteps(WORKFLOW_STEPS, "CALC", false).groups;
	const byName = listPickerSteps(WORKFLOW_STEPS, "workflow.sol", false).groups;
	const byGroup = listPickerSteps(WORKFLOW_STEPS, "storage", false).groups;

	// Assert
	expect(names(byLabel)).toEqual([["Calculate", ["Calculate"]]]);
	expect(names(byName)).toEqual([["Model", ["Solve"]]]);
	expect(names(byGroup)).toEqual([["Storage", ["Load", "Save"]]]);
});

test("puts Load first in an empty workflow", () => {
	// Act
	const { groups } = listPickerSteps(WORKFLOW_STEPS, "", true);

	// Assert
	expect(groups[0]?.steps[0]?.name).toBe("workflow.load");
});

test("folds away the steps this editor cannot add", () => {
	// Act
	const { groups, unaddable } = listPickerSteps(
		[...WORKFLOW_STEPS, UNADDABLE_STEP],
		"",
		false,
	);

	// Assert
	expect(unaddable).toEqual([UNADDABLE_STEP]);
	expect(groups.flatMap((group) => group.steps)).not.toContain(UNADDABLE_STEP);
});

test("names a new step apart from the form it is added to", () => {
	// Arrange
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			...LOAD_SAVE.steps,
			{ kind: "step", id: "calculate", step: "workflow.calculate" },
		],
	};

	// Act
	const { id } = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 3 },
		named("workflow.calculate"),
	);

	// Assert
	expect(id).toBe("calculate-2");
});

test("reads the workflow's network input in a new Load, and writes a new Save to it", () => {
	// Arrange
	const form: WorkflowForm = { ...RAISE_GAS, steps: [] };

	// Act
	const load = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 0 },
		named("workflow.load"),
	);
	const save = insertStep(
		load.form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.save"),
	);

	// Assert
	expect(save.form.steps).toEqual([
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_version_of: { $var: "base" } },
		},
	]);
});

test("carries on past an infeasible pass in a Solve added to a loop", () => {
	// Act
	const { form, id } = insertStep(
		RAISE_GAS,
		WORKFLOW_STEPS,
		{ block: BODY, index: 2 },
		named("workflow.solve"),
	);

	// Assert
	expect(findNode(form, id)).toMatchObject({
		id: "solve-2",
		keywords: { on_infeasible: "continue" },
	});
});

test("wires a step that takes a network to the network of a Solve above it", () => {
	// Act
	const { form, id } = insertStep(
		RAISE_GAS,
		WORKFLOW_STEPS,
		{ block: BODY, index: 1 },
		named("workflow.change"),
	);

	// Assert
	expect(findNode(form, id)).toEqual({
		kind: "step",
		id: "change",
		step: "workflow.change",
		input: { $output: "solve", attributes: ["network"] },
	});
});

test("keeps the step below reading what it read when the new step gives something else", () => {
	// Act
	const { form } = insertStep(
		LOAD_SAVE,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.calculate"),
	);

	// Assert
	expect(findNode(form, "save")).toEqual({
		kind: "step",
		id: "save",
		step: "workflow.save",
		input: { $output: "load" },
	});
});

test("lets the step below read the new step when it gives what it takes", () => {
	// Act
	const { form } = insertStep(
		LOAD_SAVE,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.change"),
	);

	// Assert
	expect(findNode(form, "save")).toEqual({
		kind: "step",
		id: "save",
		step: "workflow.save",
	});
});
