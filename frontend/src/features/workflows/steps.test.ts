import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import { expect, test } from "vitest";
import {
	findNode,
	functionBlock,
	listFinishedWhen,
	ROOT,
	removeNode,
	setFrameField,
} from "@/features/workflows/form";
import { buildSignatures } from "@/features/workflows/scope";
import {
	findFrameEditBreak,
	insertCopy,
	insertFrame,
	insertStep,
	listPickerSteps,
} from "@/features/workflows/steps";
import {
	ADD_GAS,
	conditionNode,
	EXTRA_STEPS,
	RAISE_GAS,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	UNADDABLE_STEP,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const BODY = { owner: "raise-loop", branch: "body" } as const;

const named = (name: string) =>
	[...WORKFLOW_STEPS, ...EXTRA_STEPS].find(
		(step) => step.name === name,
	) as WorkflowStepDescription;

const inserted = (
	result: ReturnType<typeof insertStep> | ReturnType<typeof insertCopy>,
) => {
	if (result === undefined || "blockedBy" in result)
		throw new Error(`not added: ${JSON.stringify(result)}`);
	return result;
};

const FRAME_LABELS = {
	loop_until: "Loop until",
	for_each: "For each",
	condition: "If",
} as const;

const names = (groups: ReturnType<typeof listPickerSteps>["groups"]) =>
	groups
		.filter((group) => !group.isFlow)
		.map((group) => [
			group.name,
			group.entries.map((entry) =>
				entry.kind === "step"
					? entry.step.label
					: entry.kind === "frame"
						? entry.frame
						: entry.kind,
			),
		]);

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
		FRAME_LABELS,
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
	const byLabel = listPickerSteps(
		WORKFLOW_STEPS,
		"CALC",
		false,
		FRAME_LABELS,
	).groups;
	const byName = listPickerSteps(
		WORKFLOW_STEPS,
		"workflow.sol",
		false,
		FRAME_LABELS,
	).groups;
	const byGroup = listPickerSteps(
		WORKFLOW_STEPS,
		"storage",
		false,
		FRAME_LABELS,
	).groups;

	// Assert
	expect(names(byLabel)).toEqual([["Calculate", ["Calculate"]]]);
	expect(names(byName)).toEqual([["Model", ["Solve"]]]);
	expect(names(byGroup)).toEqual([["Storage", ["Load", "Save"]]]);
});

test("puts Load first in an empty workflow", () => {
	// Act
	const { groups } = listPickerSteps(WORKFLOW_STEPS, "", true, FRAME_LABELS);

	// Assert
	expect(groups[0]?.entries[0]).toMatchObject({
		step: { name: "workflow.load" },
	});
});

test("folds away the steps this editor cannot add", () => {
	// Act
	const { groups, unaddable } = listPickerSteps(
		[...WORKFLOW_STEPS, UNADDABLE_STEP],
		"",
		false,
		FRAME_LABELS,
	);

	// Assert
	expect(unaddable).toEqual([UNADDABLE_STEP]);
	expect(
		groups
			.flatMap((group) => group.entries)
			.map((entry) => entry.kind === "step" && entry.step),
	).not.toContain(UNADDABLE_STEP);
});

test("holds Load back inside a function", () => {
	// Act
	const { groups, barred } = listPickerSteps(
		WORKFLOW_STEPS,
		"",
		false,
		FRAME_LABELS,
		{ callable: [], isInFunction: true },
	);

	// Assert
	expect(barred.map((step) => step.name)).toEqual(["workflow.load"]);
	expect(
		groups
			.flatMap((group) => group.entries)
			.map((entry) => entry.kind === "step" && entry.step.name),
	).not.toContain("workflow.load");
});

test("puts the Flow group after the catalog's groups, and finds its frames by label", () => {
	// Act
	const all = listPickerSteps(WORKFLOW_STEPS, "", false, FRAME_LABELS).groups;
	const found = listPickerSteps(
		WORKFLOW_STEPS,
		"each",
		false,
		FRAME_LABELS,
	).groups;

	// Assert
	expect(all.at(-1)).toEqual({
		name: null,
		isFlow: true,
		entries: [
			{ kind: "frame", frame: "loop_until" },
			{ kind: "frame", frame: "for_each" },
			{ kind: "frame", frame: "condition" },
		],
	});
	expect(found).toEqual([
		{
			name: null,
			isFlow: true,
			entries: [{ kind: "frame", frame: "for_each" }],
		},
	]);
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
	const { id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 3 },
			named("workflow.calculate"),
		),
	);

	// Assert
	expect(id).toBe("calculate-2");
});

test("reads the workflow's network input in a new Load, and writes a new Save to it", () => {
	// Arrange
	const form: WorkflowForm = { ...RAISE_GAS, steps: [] };

	// Act
	const load = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 0 },
			named("workflow.load"),
		),
	);
	const save = inserted(
		insertStep(
			load.form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 1 },
			named("workflow.save"),
		),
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
	const { form, id } = inserted(
		insertStep(
			RAISE_GAS,
			WORKFLOW_STEPS,
			{ block: BODY, index: 2 },
			named("workflow.solve"),
		),
	);

	// Assert
	expect(findNode(form, id)).toMatchObject({
		id: "solve-2",
		keywords: { on_infeasible: "continue" },
	});
});

const IF_THEN_LOOP: WorkflowForm = {
	...RAISE_GAS,
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		conditionNode("check", { $var: "gas_price" }, []),
		{
			kind: "loop_until",
			id: "loop",
			max_passes: 3,
			on_limit: "stop",
			body: [{ kind: "step", id: "raise", step: "workflow.change" }],
		},
	],
};

test("refuses a step before an If that would change what the loop after the If starts from", () => {
	// Act
	const result = insertStep(
		IF_THEN_LOOP,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.calculate"),
	);

	// Assert
	expect(result).toMatchObject({ blockedBy: "loop" });
});

test("adds a step before an If when the loop after the If still starts from a network", () => {
	// Act
	const { form } = inserted(
		insertStep(
			IF_THEN_LOOP,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 1 },
			named("workflow.change"),
		),
	);

	// Assert
	expect(form.steps.map((node) => "id" in node && node.id)).toEqual([
		"load",
		"change",
		"check",
		"loop",
	]);
});

test("wires a step that takes a network to the network of a Solve above it", () => {
	// Act
	const { form, id } = inserted(
		insertStep(
			RAISE_GAS,
			WORKFLOW_STEPS,
			{ block: BODY, index: 1 },
			named("workflow.change"),
		),
	);

	// Assert
	expect(findNode(form, id)).toEqual({
		kind: "step",
		id: "change",
		step: "workflow.change",
		input: { $output: "solve", attributes: ["network"] },
	});
});

const TWO_INPUTS: WorkflowForm = {
	...RAISE_GAS,
	variables: [
		...RAISE_GAS.variables,
		{ name: "scenario", type: "NetworkRef", framework: "pypsa" },
	],
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "scenario" },
		},
		{ kind: "step", id: "solve", step: "workflow.solve" },
	],
};

test("saves a new version of the network input the Save's source was loaded from", () => {
	// Act
	const { form, id } = inserted(
		insertStep(
			TWO_INPUTS,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 2 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(form, id)).toMatchObject({
		keywords: { as_new_version_of: { $var: "scenario" } },
	});
});

test("leaves a new Save's target unset when its source does not trace to one network input", () => {
	// Act
	const { form, id } = inserted(
		insertStep(
			TWO_INPUTS,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 0 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(form, id)).not.toHaveProperty("keywords");
});

test("leaves a new Save's target unset when its source is not a network", () => {
	// Arrange
	const form: WorkflowForm = {
		...TWO_INPUTS,
		steps: [
			...TWO_INPUTS.steps,
			{ kind: "step", id: "calculate", step: "workflow.calculate" },
		],
	};

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 3 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(added, id)).not.toHaveProperty("keywords");
});

test("saves to the input a Load names by keyword, through the Solve flowing into a new Save", () => {
	// Arrange
	const form: WorkflowForm = {
		...TWO_INPUTS,
		steps: [
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				keywords: { version: { $var: "scenario" } },
			},
			{ kind: "step", id: "solve", step: "workflow.solve" },
		],
	};

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 2 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(added, id)).toMatchObject({
		keywords: { as_new_version_of: { $var: "scenario" } },
	});
});

test("leaves a new Save's target unset where steps read each other in a cycle", () => {
	// Arrange
	const form: WorkflowForm = {
		...TWO_INPUTS,
		steps: [
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $var: "scenario" },
			},
			{
				kind: "step",
				id: "change-b",
				step: "workflow.change",
				input: { $output: "change-a" },
			},
			{ kind: "step", id: "change-a", step: "workflow.change" },
		],
	};

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 3 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(added, id)).not.toHaveProperty("keywords");
});

test("leaves a new Save's target unset when a step on the way reads what it does not take", () => {
	// Arrange
	const form: WorkflowForm = {
		...TWO_INPUTS,
		steps: [
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $var: "scenario" },
			},
			{ kind: "step", id: "calculate", step: "workflow.calculate" },
			{ kind: "step", id: "solve", step: "workflow.solve" },
		],
	};

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 3 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(added, id)).not.toHaveProperty("keywords");
});

test("leaves a new Save's target unset when its source's Load reads a removed input", () => {
	// Arrange
	const form: WorkflowForm = {
		...TWO_INPUTS,
		steps: [
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $var: "removed" },
			},
			{ kind: "step", id: "solve", step: "workflow.solve" },
		],
	};

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 2 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(added, id)).not.toHaveProperty("keywords");
});

const SOLVED_LOOP: WorkflowForm = {
	...RAISE_GAS,
	steps: [
		RAISE_GAS.steps[0] as WorkflowNode,
		{ kind: "step", id: "first-solve", step: "workflow.solve" },
		{
			kind: "loop_until",
			id: "again",
			max_passes: 3,
			on_limit: "stop",
			body: [],
		},
	],
};

test("leaves a step at a loop body's start reading by position, though the loop carries a solve result", () => {
	// Act
	const { form, id } = inserted(
		insertStep(
			SOLVED_LOOP,
			WORKFLOW_STEPS,
			{ block: { owner: "again", branch: "body" }, index: 0 },
			named("workflow.change"),
		),
	);

	// Assert
	expect(findNode(form, id)).not.toHaveProperty("input");
});

test("leaves a Solve first in an empty If branch at a loop's start reading by position", () => {
	// Arrange
	const form: WorkflowForm = {
		...SOLVED_LOOP,
		steps: [
			...SOLVED_LOOP.steps.slice(0, 2),
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "stop",
				body: [conditionNode("check", true, [])],
			},
		],
	};

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: { owner: "check", branch: "then" }, index: 0 },
			named("workflow.solve"),
		),
	);

	// Assert
	expect(findNode(added, id)).not.toHaveProperty("input");
});

test("reads the network of the Solve flowing into the first step of an empty If branch", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $var: "base" },
			},
			{ kind: "step", id: "solve", step: "workflow.solve" },
			conditionNode("check", true, []),
		],
	};

	// Act
	const added = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: { owner: "check", branch: "then" }, index: 0 },
			named("workflow.solve"),
		),
	);

	// Assert
	expect(findNode(added.form, added.id)).toMatchObject({
		input: { $output: "solve", attributes: ["network"] },
	});
});

test("keeps the step below reading what it read when the new step gives something else", () => {
	// Act
	const { form } = inserted(
		insertStep(
			LOAD_SAVE,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 1 },
			named("workflow.calculate"),
		),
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
	const { form } = inserted(
		insertStep(
			LOAD_SAVE,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 1 },
			named("workflow.change"),
		),
	);

	// Assert
	expect(findNode(form, "save")).toEqual({
		kind: "step",
		id: "save",
		step: "workflow.save",
	});
});

test("names a new step apart from a deleted step its reader is still pinned to", () => {
	// Arrange
	const removal = removeNode(LOAD_SAVE, "load", () => true);
	if (!("form" in removal)) throw new Error("load is deleted");

	// Act
	const { form, id } = inserted(
		insertStep(
			removal.form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 0 },
			named("workflow.load"),
		),
	);

	// Assert
	expect(id).toBe("load-2");
	expect(findNode(form, "save")).toMatchObject({ input: { $output: "load" } });
});

test("pins a for each with no start to what it read when the new step gives something else", () => {
	// Arrange
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
			{ kind: "for_each", id: "each", items: { $var: "base" }, body: [] },
		],
	};

	// Act
	const { form: next } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 1 },
			named("workflow.calculate"),
		),
	);

	// Assert
	expect(findNode(next, "each")).toMatchObject({ start: { $output: "load" } });
});

test("refuses a step before a loop or an If whose first step would read what it does not take", () => {
	// Arrange
	const withIf: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
			conditionNode(
				"check",
				true,
				[{ kind: "step", id: "solve", step: "workflow.solve" }],
				[{ kind: "step", id: "other-solve", step: "workflow.solve" }],
			),
		],
	};
	const place = { block: ROOT, index: 1 };

	// Act
	const results = [
		insertStep(RAISE_GAS, WORKFLOW_STEPS, place, named("workflow.calculate")),
		insertStep(withIf, WORKFLOW_STEPS, place, named("workflow.calculate")),
		insertStep(RAISE_GAS, WORKFLOW_STEPS, place, named("workflow.change")),
	];

	// Assert
	expect(results[0]).toEqual({ blockedBy: "raise-loop", reason: "reads" });
	expect(results[1]).toEqual({ blockedBy: "check", reason: "reads" });
	expect(results[2]).toHaveProperty("id", "change");
});

test("pins a copy that reads by position to what the original reads", () => {
	// Arrange
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
			{
				kind: "step",
				id: "cost",
				step: "workflow.calculate",
				keywords: { expression: "1" },
			},
		],
	};

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "cost");
	const inLoop = insertCopy(RAISE_GAS, WORKFLOW_STEPS, "solve");

	// Assert
	expect(findNode(inserted(copied).form, "cost-2")).toEqual({
		kind: "step",
		id: "cost-2",
		step: "workflow.calculate",
		input: { $output: "load" },
		keywords: { expression: "1" },
	});
	expect(findNode(inserted(inLoop).form, "solve-2")).toMatchObject({
		input: { $loop_input: {} },
	});
});

test("lets the step after a copy read it when the copy gives what it takes", () => {
	// Arrange
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
			{ kind: "step", id: "solve", step: "workflow.solve" },
		],
	};

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "load");

	// Assert
	expect(copied).toMatchObject({ id: "load-2" });
	expect(inserted(copied).form.steps).toEqual([
		form.steps[0],
		{ ...form.steps[0], id: "load-2" },
		form.steps[1],
	]);
});

const LOAD_CHECK_SOLVE: WorkflowForm = {
	...LOAD_SAVE,
	steps: [
		LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
		conditionNode("check", true, [
			{ kind: "step", id: "solve", step: "workflow.solve" },
		]),
	],
};

const THEN_START = {
	block: { owner: "check", branch: "then" },
	index: 0,
} as const;

test("pins a copy first in an If's branch to what flows into the If", () => {
	// Act
	const { form } = inserted(
		insertCopy(LOAD_CHECK_SOLVE, WORKFLOW_STEPS, "solve"),
	);

	// Assert
	expect(findNode(form, "solve-2")).toEqual({
		kind: "step",
		id: "solve-2",
		step: "workflow.solve",
		input: { $output: "load" },
	});
});

test("keeps the first step of an If's branch reading the If's input when a step goes before it", () => {
	// Act
	const { form } = inserted(
		insertStep(
			LOAD_CHECK_SOLVE,
			WORKFLOW_STEPS,
			THEN_START,
			named("workflow.solve"),
		),
	);

	// Assert
	expect(findNode(form, "solve")).toEqual({
		kind: "step",
		id: "solve",
		step: "workflow.solve",
		input: { $output: "load" },
	});
});

test("refuses a step before a loop whose passes would not give back what it gives", () => {
	// Arrange
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "stop",
				body: [
					{
						kind: "step",
						id: "reload",
						step: "workflow.load",
						input: { $var: "base" },
					},
					{
						kind: "finished_when",
						condition: true,
						value: { $output: "reload" },
					},
				],
			},
		],
	};
	const place = { block: ROOT, index: 1 };

	// Act
	const calculate = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.calculate"),
	);
	const change = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.change"),
	);

	// Assert
	expect(calculate).toEqual({ blockedBy: "again", reason: "carries" });
	expect(change).toHaveProperty("id", "change");
});

test("refuses to copy a loop whose first step would not take what the loop gives", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: RAISE_GAS.steps.map((node) =>
			node.kind === "loop_until" ? { ...node, on_limit: "continue" } : node,
		),
	};

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "raise-loop");

	// Assert
	expect(copied).toEqual({ blockedBy: "raise-loop", reason: "reads" });
});

test("names the loop first in a copied If's branch whose first step would not take what the If gives", () => {
	// Arrange
	const calculate = (id: string) => ({
		kind: "step" as const,
		id,
		step: "workflow.calculate",
		keywords: { expression: "1" },
	});
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
			conditionNode(
				"check",
				true,
				[
					{
						kind: "loop_until",
						id: "again",
						max_passes: 3,
						on_limit: "stop",
						body: [
							{
								kind: "step",
								id: "raise",
								step: "workflow.change",
								keywords: { component_type: "Generator", name: "gas" },
							},
							{
								kind: "finished_when",
								condition: true,
								value: { $loop_input: {} },
							},
						],
					},
					calculate("cost"),
				],
				[calculate("other-cost")],
			),
		],
	};

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "check");

	// Assert
	expect(copied).toEqual({ blockedBy: "again", reason: "reads" });
});

test("copies an If whose branches start with steps, each pinned to what flows into the If", () => {
	// Act
	const { form, id } = inserted(
		insertCopy(LOAD_CHECK_SOLVE, WORKFLOW_STEPS, "check"),
	);

	// Assert
	expect(findNode(form, id)).toEqual(
		conditionNode("check-2", true, [
			{
				kind: "step",
				id: "solve-2",
				step: "workflow.solve",
				input: { $output: "load" },
			},
		]),
	);
});

test("refuses to copy a loop whose passes would not give back what the loop gives", () => {
	// Arrange
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowForm["steps"][number],
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "continue",
				body: [
					{
						kind: "step",
						id: "reload",
						step: "workflow.load",
						input: { $var: "base" },
					},
					{
						kind: "finished_when",
						condition: true,
						value: { $output: "reload" },
					},
				],
			},
		],
	};

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "again");

	// Assert
	expect(copied).toEqual({ blockedBy: "again", reason: "carries" });
});

const reload = (id: string) => ({
	kind: "step" as const,
	id,
	step: "workflow.load",
	input: { $var: "base" },
});

const loopOver = (
	id: string,
	body: WorkflowForm["steps"],
	kind: "loop_until" | "for_each" = "loop_until",
): WorkflowForm["steps"][number] =>
	kind === "loop_until"
		? { kind, id, max_passes: 3, on_limit: "stop", body }
		: { kind, id, items: { $var: "base" }, body };

const afterLoad = (...steps: WorkflowForm["steps"]): WorkflowForm => ({
	...LOAD_SAVE,
	steps: [LOAD_SAVE.steps[0] as WorkflowForm["steps"][number], ...steps],
});

test("refuses a step before an If whose branches would then give different types", () => {
	// Arrange
	const form = afterLoad(conditionNode("check", true, [reload("reload")]));
	const place = { block: ROOT, index: 1 };

	// Act
	const solve = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.solve"),
	);
	const change = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.change"),
	);

	// Assert
	expect(solve).toEqual({ blockedBy: "check", reason: "branches" });
	expect(change).toHaveProperty("id", "change");
});

test("refuses a step before a for each whose passes would not give back what it gives", () => {
	// Arrange
	const form = afterLoad(
		conditionNode("check", true, [
			loopOver("each", [reload("reload")], "for_each"),
		]),
	);

	// Act
	const blocked = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.calculate"),
	);

	// Assert
	expect(blocked).toEqual({ blockedBy: "each", reason: "carries" });
});

test("copies a loop whose passes already do not give back what it starts from", () => {
	// Arrange
	const form = afterLoad(
		loopOver("again", [{ kind: "step", id: "solve", step: "workflow.solve" }]),
	);

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "again");

	// Assert
	expect(copied).toHaveProperty("id", "again-2");
});

test("names the loop first in a copied If's branch that its copy could not start", () => {
	// Arrange
	const solve = (id: string) => ({
		kind: "step" as const,
		id,
		step: "workflow.solve",
	});
	const form = afterLoad(
		conditionNode(
			"check",
			true,
			[loopOver("again", [reload("reload")]), solve("solve")],
			[solve("other-solve")],
		),
	);

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "check");

	// Assert
	expect(copied).toEqual({ blockedBy: "again", reason: "carries" });
});

test("lets a step go before an If whose branches already give different types", () => {
	// Arrange
	const form = afterLoad(
		conditionNode(
			"check",
			true,
			[reload("reload")],
			[
				{
					kind: "step",
					id: "solve",
					step: "workflow.solve",
					input: { $output: "load" },
				},
			],
		),
	);

	// Act
	const solve = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.solve"),
	);

	// Assert
	expect(solve).toHaveProperty("id", "solve-2");
});

test("refuses to copy a loop that carries on at its limit when its passes give what the loop starts from, not its loop result", () => {
	// Arrange
	const form = afterLoad(
		{ kind: "step", id: "solve", step: "workflow.solve" },
		{
			kind: "loop_until",
			id: "again",
			max_passes: 3,
			on_limit: "continue",
			body: [
				{
					kind: "step",
					id: "resolve",
					step: "workflow.solve",
					input: { $loop_input: {}, attributes: ["network"] },
				},
			],
		},
	);

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "again");

	// Assert
	expect(copied).toEqual({ blockedBy: "again", reason: "carries" });
});

test("lets a step go before a loop whose passes already do not give back what it starts from", () => {
	// Arrange
	const form = afterLoad(
		loopOver("again", [{ kind: "step", id: "solve", step: "workflow.solve" }]),
	);

	// Act
	const calculate = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.calculate"),
	);

	// Assert
	expect(calculate).toHaveProperty("id", "calculate");
});

test("copies a loop that carries on at its limit whose passes already do not give back what it starts from", () => {
	// Arrange
	const form = afterLoad({
		kind: "loop_until",
		id: "again",
		max_passes: 3,
		on_limit: "continue",
		body: [{ kind: "step", id: "solve", step: "workflow.solve" }],
	});

	// Act
	const copied = insertCopy(form, WORKFLOW_STEPS, "again");

	// Assert
	expect(copied).toHaveProperty("id", "again-2");
});

test("leaves a new Save's target unset when the only network input is not what its source was loaded from", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			{
				kind: "step",
				id: "save",
				step: "workflow.save",
				keywords: { as_new_network: "scenario" },
			},
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $output: "save" },
			},
		],
	};

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 2 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(added, id)).not.toHaveProperty("keywords");
});

const EMPTY_LOOP: WorkflowForm = {
	...RAISE_GAS,
	steps: [
		RAISE_GAS.steps[0] as WorkflowNode,
		{
			kind: "loop_until",
			id: "loop",
			max_passes: 10,
			on_limit: "stop",
			body: [],
		},
	],
};

test("gives an empty loop its usual test when a Solve is added to it", () => {
	// Act
	const { form } = inserted(
		insertStep(
			EMPTY_LOOP,
			WORKFLOW_STEPS,
			{ block: { owner: "loop", branch: "body" }, index: 0 },
			named("workflow.solve"),
		),
	);

	// Assert
	expect(findNode(form, "loop")).toMatchObject({
		body: [
			{ kind: "step", id: "solve" },
			{
				kind: "finished_when",
				condition: { $output: "solve", attributes: ["is_feasible"] },
				value: { $output: "solve", attributes: ["network"] },
			},
		],
	});
});

test("keeps a loop's test when a Solve is added to it", () => {
	// Act
	const { form } = inserted(
		insertStep(
			RAISE_GAS,
			WORKFLOW_STEPS,
			{ block: BODY, index: 2 },
			named("workflow.solve"),
		),
	);

	// Assert
	const loop = findNode(form, "raise-loop");
	if (loop?.kind !== "loop_until") throw new Error("no loop");
	expect(listFinishedWhen(loop)).toEqual([
		{
			kind: "finished_when",
			condition: { $output: "solve", attributes: ["is_feasible"] },
			value: { $output: "solve", attributes: ["network"] },
		},
	]);
});

test("lets the step below read a new frame as it read the step above", () => {
	// Act
	const added = insertFrame(
		LOAD_SAVE,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		"loop_until",
	);

	// Assert
	if (!("id" in added)) throw new Error("not added");
	expect(added.id).toBe("loop");
	expect(added.form.steps.map((node) => node.kind)).toEqual([
		"step",
		"loop_until",
		"step",
	]);
	expect(added.form.steps[2]).toEqual(LOAD_SAVE.steps[1]);
});

test("refuses a frame edit that leaves a loop's stop test reading what it no longer can", () => {
	// Arrange
	const inner = { $output: "inner", attributes: ["is_converged"] };
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowNode,
			{
				kind: "loop_until",
				id: "outer",
				max_passes: 5,
				on_limit: "stop",
				body: [
					{
						kind: "loop_until",
						id: "inner",
						max_passes: 5,
						on_limit: "continue",
						body: [],
					},
					{
						kind: "finished_when",
						condition: inner,
						value: { $loop_input: {} },
					},
				],
			},
		],
	};

	// Act
	const blocked = findFrameEditBreak(
		form,
		setFrameField(form, "inner", "on_limit", "stop"),
		WORKFLOW_STEPS,
	);

	// Assert
	expect(blocked).toEqual({ blockedBy: "outer", reason: "tests" });
});

test("refuses a frame that needs a name an input or the workflow holds, unless a frame already needs it", () => {
	// Arrange
	const held: WorkflowForm = {
		...LOAD_SAVE,
		variables: [...LOAD_SAVE.variables, { name: "loop_item", type: "int" }],
	};
	const looped: WorkflowForm = {
		...held,
		name: "current-pass",
		steps: [...RAISE_GAS.steps],
	};
	const place = { block: ROOT, index: 1 };

	// Act
	const each = insertFrame(held, WORKFLOW_STEPS, place, "for_each");
	const loop = insertFrame(
		{ ...held, name: "current-pass" },
		WORKFLOW_STEPS,
		place,
		"loop_until",
	);
	const second = insertFrame(looped, WORKFLOW_STEPS, place, "loop_until");
	const branch = insertFrame(
		{ ...held, name: "current-pass" },
		WORKFLOW_STEPS,
		place,
		"condition",
	);

	// Assert
	expect(each).toEqual({
		clash: { name: "loop_item", holder: { kind: "input", name: "loop_item" } },
	});
	expect(loop).toEqual({
		clash: { name: "current_pass", holder: { kind: "workflow" } },
	});
	expect(second).toHaveProperty("id");
	expect(branch).toHaveProperty("id");
});

test("refuses a frame whose imported function name an input already holds", () => {
	// Arrange
	const place = { block: ROOT, index: 1 };
	const named = (name: string): WorkflowForm => ({
		...LOAD_SAVE,
		variables: [...LOAD_SAVE.variables, { name, type: "int" }],
	});

	// Act
	const each = insertFrame(
		named("for_each"),
		WORKFLOW_STEPS,
		place,
		"for_each",
	);
	const finished = insertFrame(
		named("Finished"),
		WORKFLOW_STEPS,
		place,
		"loop_until",
	);
	const loop = insertFrame(
		named("loop_until"),
		WORKFLOW_STEPS,
		place,
		"loop_until",
	);

	// Assert
	expect(each).toEqual({
		clash: { name: "for_each", holder: { kind: "input", name: "for_each" } },
	});
	expect(finished).toEqual({
		clash: { name: "Finished", holder: { kind: "input", name: "Finished" } },
	});
	expect(loop).toEqual({
		clash: {
			name: "loop_until",
			holder: { kind: "input", name: "loop_until" },
		},
	});
});

test("refuses a frame edit that leaves a loop's stop test comparing what the check cannot", () => {
	// Arrange
	const [, , raise] = (RAISE_GAS.steps[1] as WorkflowLoopUntilNode).body;
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowNode,
			{
				kind: "loop_until",
				id: "outer",
				max_passes: 5,
				on_limit: "stop",
				body: [
					{
						kind: "loop_until",
						id: "inner",
						max_passes: 5,
						on_limit: "stop",
						body: [],
					},
					{
						kind: "finished_when",
						condition: {
							$compare: {
								left: { $output: "inner" },
								operator: "==",
								right: { $loop_input: {} },
							},
						},
						value: { $loop_input: {} },
					},
					raise as WorkflowNode,
				],
			},
		],
	};

	// Act
	const blocked = findFrameEditBreak(
		form,
		setFrameField(form, "inner", "on_limit", "continue"),
		WORKFLOW_STEPS,
	);

	// Assert
	expect(blocked).toEqual({ blockedBy: "outer", reason: "tests" });
});

test("refuses a frame that needs a name a node's generated name holds", () => {
	// Arrange
	const form: WorkflowForm = {
		...LOAD_SAVE,
		steps: [
			LOAD_SAVE.steps[0] as WorkflowNode,
			{ kind: "for_each", id: "current", items: { $var: "base" }, body: [] },
			LOAD_SAVE.steps[1] as WorkflowNode,
		],
	};

	// Act
	const loop = insertFrame(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		"loop_until",
	);

	// Assert
	expect(loop).toEqual({
		clash: { name: "current_pass", holder: { kind: "node", id: "current" } },
	});
});

test("refuses a frame edit that leaves an If's condition reading what it no longer can", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowNode,
			{
				kind: "loop_until",
				id: "inner",
				max_passes: 5,
				on_limit: "continue",
				body: [],
			},
			conditionNode(
				"check",
				{ $output: "inner", attributes: ["is_converged"] },
				[],
			),
		],
	};

	// Act
	const blocked = findFrameEditBreak(
		form,
		setFrameField(form, "inner", "on_limit", "stop"),
		WORKFLOW_STEPS,
	);

	// Assert
	expect(blocked).toEqual({ blockedBy: "check", reason: "condition" });
});

test("refuses a frame edit that leaves an If testing a read that is no yes or no", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		variables: [
			...RAISE_GAS.variables,
			{ name: "flag", type: "bool", default: true },
			{ name: "count", type: "int", default: 1 },
		],
		steps: [
			{
				kind: "for_each",
				id: "each",
				start: { $var: "flag" },
				items: { $var: "base" },
				body: [],
			},
			conditionNode("check", { $not: { $output: "each" } }, []),
		],
	};

	// Act
	const blocked = findFrameEditBreak(
		form,
		setFrameField(form, "each", "start", { $var: "count" }),
		WORKFLOW_STEPS,
	);

	// Assert
	expect(blocked).toEqual({ blockedBy: "check", reason: "condition" });
});

const START_NETWORK = {
	name: "start",
	type: "NetworkRef",
	framework: "pypsa",
	default: { project: "Demo", name: "other" },
};

const IN_EACH = { block: { owner: "each", branch: "body" }, index: 0 } as const;

const eachOver = (body: WorkflowNode[] = []): WorkflowNode => ({
	kind: "for_each",
	id: "each",
	items: { $var: "base" },
	body,
});

test("reads in a new Load inside a loop the network input whose name the loop's call does not take", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		variables: [START_NETWORK, ...RAISE_GAS.variables],
		steps: [eachOver()],
	};

	// Act
	const load = inserted(
		insertStep(form, WORKFLOW_STEPS, IN_EACH, named("workflow.load")),
	);

	// Assert
	expect(findNode(load.form, load.id)).toMatchObject({
		input: { $var: "base" },
	});
});

test("leaves a new Load inside a loop unread when the loop's call takes every network input's name", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		variables: [START_NETWORK],
		steps: [eachOver()],
	};

	// Act
	const load = inserted(
		insertStep(form, WORKFLOW_STEPS, IN_EACH, named("workflow.load")),
	);

	// Assert
	expect(findNode(load.form, load.id)).not.toHaveProperty("input");
});

test("leaves a new Save's target unset inside a loop whose call takes its input's name", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		variables: [START_NETWORK, ...RAISE_GAS.variables],
		steps: [
			eachOver([
				{
					kind: "step",
					id: "load",
					step: "workflow.load",
					input: { $var: "start" },
				},
			]),
		],
	};

	// Act
	const save = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ ...IN_EACH, index: 1 },
			named("workflow.save"),
		),
	);

	// Assert
	expect(findNode(save.form, save.id)).not.toHaveProperty("keywords");
});

test("refuses a frame edit that leaves an If comparing a network written on its right with what is no network", () => {
	// Arrange
	const form: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			{
				kind: "for_each",
				id: "each",
				start: { $var: "base" },
				items: { $var: "base" },
				body: [],
			},
			conditionNode(
				"check",
				{
					$compare: {
						left: { $output: "each" },
						operator: "==",
						right: { project: "Demo", name: "hub" },
					},
				},
				[],
			),
		],
	};

	// Act
	const blocked = findFrameEditBreak(
		form,
		setFrameField(form, "each", "start", { $var: "gas_price" }),
		WORKFLOW_STEPS,
	);

	// Assert
	expect(blocked).toEqual({ blockedBy: "check", reason: "condition" });
});

test("refuses a step before an If whose output the step after it reads by position and would then not take", () => {
	// Arrange
	const form = afterLoad(conditionNode("check", true, []), {
		kind: "step",
		id: "save",
		step: "workflow.save",
	});
	const place = { block: ROOT, index: 1 };

	// Act
	const calculate = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.calculate"),
	);
	const change = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.change"),
	);

	// Assert
	expect(calculate).toEqual({ blockedBy: "check", reason: "follows" });
	expect(findNode(inserted(change).form, "save")).toEqual({
		kind: "step",
		id: "save",
		step: "workflow.save",
	});
});

test("refuses a step before an If whose output a later step reads by name and would then not take", () => {
	// Arrange
	const form = afterLoad(conditionNode("check", true, []), {
		kind: "step",
		id: "save",
		step: "workflow.save",
		input: { $output: "check" },
	});
	const place = { block: ROOT, index: 1 };

	// Act
	const calculate = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.calculate"),
	);
	const change = insertStep(
		form,
		WORKFLOW_STEPS,
		place,
		named("workflow.change"),
	);

	// Assert
	expect(calculate).toEqual({ blockedBy: "check", reason: "follows" });
	expect(findNode(inserted(change).form, "save")).toEqual({
		kind: "step",
		id: "save",
		step: "workflow.save",
		input: { $output: "check" },
	});
});

// Load, then a use of add-gas that reads the loaded network by position.
const LOAD_THEN_CALL: WorkflowForm = {
	...TOP_UP_GAS,
	steps: TOP_UP_GAS.steps.slice(0, 2),
};

test("keeps a call below a new Solve reading the network it read", () => {
	// Act
	const { form } = inserted(
		insertStep(
			LOAD_THEN_CALL,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 1 },
			named("workflow.solve"),
		),
	);

	// Assert
	expect(findNode(form, "head-start")).toHaveProperty("input", {
		$output: "load",
	});
});

test("gives a copy of a call what flows into the original", () => {
	// Act
	const { form, id } = inserted(
		insertCopy(LOAD_THEN_CALL, WORKFLOW_STEPS, "head-start"),
	);

	// Assert
	expect(findNode(form, id)).toHaveProperty("input", { $output: "load" });
});

test("keeps the first step of a function's body reading its network under a new Solve", () => {
	// Act
	const { form } = inserted(
		insertStep(
			TOP_UP_GAS,
			WORKFLOW_STEPS,
			{ block: functionBlock("add-gas"), index: 0 },
			named("workflow.solve"),
		),
	);

	// Assert
	expect(findNode(form, "add-gas-change")).toHaveProperty("input", {
		$param: "net",
	});
});

test("gives a copy of a function's first call the function's network", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [
			ADD_GAS,
			{
				name: "outer",
				parameters: [{ name: "net", type: "Network" }],
				steps: [{ kind: "call", id: "outer-add", function: "add-gas" }],
				result: { $output: "outer-add" },
			},
		],
	};

	// Act
	const { form: copied, id } = inserted(
		insertCopy(form, WORKFLOW_STEPS, "outer-add"),
	);

	// Assert
	expect(findNode(copied, id)).toHaveProperty("input", { $param: "net" });
});

test("gives a Change after a call the network the call's SolveResult holds", () => {
	// Arrange
	const solving: WorkflowFunction = {
		name: "solving",
		parameters: [{ name: "net", type: "Network" }],
		steps: [{ kind: "step", id: "solving-solve", step: "workflow.solve" }],
		result: { $output: "solving-solve" },
	};
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [ADD_GAS, solving],
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			{ kind: "call", id: "solved", function: "solving" },
		],
	};
	const signatures = buildSignatures(form, [
		{
			name: "solving",
			parameters: [
				{
					name: "net",
					type: { kind: "network", is_nullable: false },
					is_required: true,
					is_keyword_only: false,
				},
			],
			output: named("workflow.solve").output,
		},
	]);

	// Act
	const { form: added, id } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 2 },
			named("workflow.change"),
			signatures,
		),
	);

	// Assert
	expect(findNode(added, id)).toHaveProperty("input", {
		$output: "solved",
		attributes: ["network"],
	});
});

test("pins a for each after a call to the network the call gives when a Solve goes between them", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps.slice(0, 2),
			{
				kind: "for_each",
				id: "each",
				items: [1, 2],
				body: [
					{
						kind: "call",
						id: "inner",
						function: "add-gas",
						arguments: { mw: 5 },
					},
				],
			},
		],
	};
	const signatures = buildSignatures(form, TOP_UP_GAS_SIGNATURES);

	// Act
	const { form: next } = inserted(
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 2 },
			named("workflow.solve"),
			signatures,
		),
	);

	// Assert
	expect(findNode(next, "each")).toMatchObject({
		start: { $output: "head-start" },
	});
});

test("refuses a Solve above an If whose branches start with calls that read the network by position", () => {
	// Arrange
	const call = (id: string): WorkflowNode => ({
		kind: "call",
		id,
		function: "add-gas",
		arguments: { mw: 5 },
	});
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps.slice(0, 2),
			conditionNode("check", true, [call("then-add")], [call("else-add")]),
		],
	};
	const signatures = buildSignatures(form, TOP_UP_GAS_SIGNATURES);

	// Act
	const added = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 2 },
		named("workflow.solve"),
		signatures,
	);

	// Assert
	expect(added).toEqual({ blockedBy: "check", reason: "reads" });
});

test("refuses a Solve above an If with empty branches when a call after it reads the network by position", () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			conditionNode("check", true, [], []),
			{
				kind: "call",
				id: "after",
				function: "add-gas",
				arguments: { mw: 5 },
			},
		],
	};
	const signatures = buildSignatures(form, TOP_UP_GAS_SIGNATURES);

	// Act
	const added = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 1 },
		named("workflow.solve"),
		signatures,
	);

	// Assert
	expect(added).toEqual({ blockedBy: "check", reason: "follows" });
});

test("refuses a Solve above an If with empty branches when a call after it names the If's output as its network", () => {
	// Arrange
	const call = (given: object): WorkflowNode => ({
		kind: "call",
		id: "after",
		function: "add-gas",
		arguments: { mw: 5 },
		...given,
	});
	const forms = [
		{ input: { $output: "check" } },
		{ arguments: { net: { $output: "check" }, mw: 5 } },
	].map(
		(given): WorkflowForm => ({
			...TOP_UP_GAS,
			steps: [
				...TOP_UP_GAS.steps.slice(0, 1),
				conditionNode("check", true, [], []),
				call(given),
			],
		}),
	);

	// Act
	const added = forms.map((form) =>
		insertStep(
			form,
			WORKFLOW_STEPS,
			{ block: ROOT, index: 1 },
			named("workflow.solve"),
			buildSignatures(form, TOP_UP_GAS_SIGNATURES),
		),
	);

	// Assert
	expect(added).toEqual([
		{ blockedBy: "check", reason: "follows" },
		{ blockedBy: "check", reason: "follows" },
	]);
});

test("inserts a Solve above an If whose branches start with calls that name their network", () => {
	// Arrange
	const call = (id: string): WorkflowNode => ({
		kind: "call",
		id,
		function: "add-gas",
		arguments: { net: { $output: "load" }, mw: 5 },
	});
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		steps: [
			...TOP_UP_GAS.steps.slice(0, 2),
			conditionNode("check", true, [call("then-add")], [call("else-add")]),
		],
	};
	const signatures = buildSignatures(form, TOP_UP_GAS_SIGNATURES);

	// Act
	const added = insertStep(
		form,
		WORKFLOW_STEPS,
		{ block: ROOT, index: 2 },
		named("workflow.solve"),
		signatures,
	);

	// Assert
	expect(added).not.toHaveProperty("blockedBy");
});
