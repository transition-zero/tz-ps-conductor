import type { PlacedError } from "@tz-ps-conductor/sdk/generated/model/placedError";
import type { WorkflowForEachNode } from "@tz-ps-conductor/sdk/generated/model/workflowForEachNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { findNode, listFinishedWhen } from "@/features/workflows/form";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import {
	conditionNode,
	EMPTY_WORKFLOW,
	pressOpen,
	RAISE_GAS,
	storedWorkflow,
	typeIn,
} from "@/test/workflows";

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));

const open = async (step: string) => {
	const result = await renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas?tab=step&step=${step}`,
	});
	const { queryClient } = result;
	await waitFor(() =>
		expect(
			queryClient.getQueryData(stepListQueryOptions().queryKey),
		).toBeDefined(),
	);
	return result;
};

const pane = async () => within(await screen.findByRole("tabpanel"));

const draftNode = <T,>(id: string) => {
	const form =
		useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;
	return (form === undefined ? undefined : findNode(form, id)) as T | undefined;
};

const withSteps = (...steps: WorkflowNode[]): WorkflowForm => ({
	...EMPTY_WORKFLOW("raise-gas"),
	variables: RAISE_GAS.variables,
	steps,
});

beforeEach(() => {
	serve(RAISE_GAS);
});

test("shows a selected frame", async () => {
	// Act
	await open("raise-loop");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("heading", { name: /^Loop until\s*raise-loop$/ }),
	).toBeVisible();
	expect(
		step.getByRole("button", { name: "Finished when: solve.is_feasible" }),
	).toBeVisible();
	expect(step.getByLabelText("At most")).toHaveTextContent("10");
	expect(step.getByLabelText("At the limit")).toHaveTextContent("stop");
	expect(
		step.getByRole("button", { name: "Gives: solve.network" }),
	).toBeVisible();
	expect(step.getByRole("button", { name: "Delete loop" })).toBeVisible();
});

test("edits a loop's fields, and the header follows", async () => {
	// Arrange
	await open("raise-loop");
	const step = await pane();

	// Act
	await userEvent.click(await step.findByLabelText("At most"));
	const box = await screen.findByRole("textbox", { name: "At most" });
	await userEvent.clear(box);
	await userEvent.type(box, "5{Enter}");
	await pressOpen(step.getByLabelText("At the limit"));
	await userEvent.click(
		await screen.findByRole("option", { name: "carry on" }),
	);

	// Assert
	expect(draftNode<WorkflowLoopUntilNode>("raise-loop")).toMatchObject({
		max_passes: 5,
		on_limit: "continue",
	});
	const loop = screen.getByRole("treeitem", { name: "Loop until raise-loop" });
	expect(
		within(loop).getByRole("button", { name: "Most passes of raise-loop" }),
	).toHaveTextContent("5");
	expect(
		within(loop).getByRole("combobox", {
			name: "What raise-loop does at its limit",
		}),
	).toHaveTextContent("carry on");
});

test("refuses a frame edit while the step catalog is unavailable", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler(() => {
			throw HttpResponse.json({ detail: "down" }, { status: 500 });
		}),
	);
	await renderWithRouter({
		initialLocation:
			"/projects/Demo/workflows/raise-gas?tab=step&step=raise-loop",
	});
	const step = await pane();

	// Act
	await userEvent.click(await step.findByLabelText("At most"));
	const box = await screen.findByRole("textbox", { name: "At most" });
	await userEvent.clear(box);
	await userEvent.type(box, "5{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"That change is refused: the step catalog has not loaded.",
		),
	).toBeVisible();
	expect(draftNode<WorkflowLoopUntilNode>("raise-loop")).toBeUndefined();
});

test("edits each test of a loop", async () => {
	// Arrange
	const loopNode = RAISE_GAS.steps[1] as WorkflowLoopUntilNode;
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowNode,
			{
				...loopNode,
				body: [
					...loopNode.body,
					{ kind: "finished_when", condition: null, value: null },
				],
			},
		],
	});
	await open("raise-loop");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", {
			name: "Choose what finished when (2) reads",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^gas_price/ }),
	);
	await userEvent.click(
		step.getByRole("button", { name: "Choose what gives (2) reads" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^raise/ }));

	// Assert
	expect(
		step.getByRole("button", { name: "Finished when (1): solve.is_feasible" }),
	).toBeVisible();
	const edited = draftNode<WorkflowLoopUntilNode>("raise-loop");
	expect(edited && listFinishedWhen(edited)[1]).toEqual({
		kind: "finished_when",
		condition: { $var: "gas_price" },
		value: { $output: "raise" },
	});
});

test("keeps focus on a loop test's field when the edit moves the test down the body", async () => {
	// Arrange
	const loopNode = RAISE_GAS.steps[1] as WorkflowLoopUntilNode;
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowNode,
			{
				...loopNode,
				body: [
					...loopNode.body,
					{ kind: "finished_when", condition: null, value: null },
				],
			},
		],
	});
	await open("raise-loop");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: "Gives (1): solve.network" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^raise/ }));

	// Assert
	expect(
		await step.findByRole("button", { name: /^Gives \(1\): raise/ }),
	).toHaveFocus();
});

test("sets a for each's start from the Step tab, and clears it", async () => {
	// Arrange
	serve(
		withSteps(
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $var: "base" },
			},
			{ kind: "for_each", id: "each", items: { $var: "base" }, body: [] },
		),
	);
	await open("each");
	const step = await pane();
	expect(
		await step.findByRole("button", {
			name: "Choose what starting from reads",
		}),
	).toHaveTextContent("What flows in");

	// Act
	await userEvent.click(
		step.getByRole("button", { name: "Choose what starting from reads" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^load/ }));

	// Assert
	expect(draftNode<WorkflowForEachNode>("each")?.start).toEqual({
		$output: "load",
	});

	// Act
	await userEvent.click(
		step.getByRole("button", { name: "Starting from: load" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use what flows in" }),
	);

	// Assert
	expect(
		await step.findByRole("button", {
			name: "Choose what starting from reads",
		}),
	).toHaveTextContent("What flows in");
	expect(draftNode<WorkflowForEachNode>("each")?.start).toBeUndefined();
});

test("lists a value that is not a list in a for each's items, disabled", async () => {
	// Arrange
	serve(withSteps({ kind: "for_each", id: "each", items: null, body: [] }));
	await open("each");
	const step = await pane();
	await userEvent.click(
		await step.findByRole("button", { name: "Choose what items reads" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: /^Show \d+ more/ }),
	);

	// Assert
	expect(
		await screen.findByRole("option", { name: /^gas_price/ }),
	).toHaveAttribute("aria-disabled", "true");
});

test("edits an If's condition from the Step tab", async () => {
	// Arrange
	serve(withSteps(conditionNode("check", null, [])));
	await open("check");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: "Choose what condition reads" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^gas_price/ }),
	);

	// Assert
	expect(draftNode<{ condition: unknown }>("check")?.condition).toEqual({
		$var: "gas_price",
	});
	expect(step.getByRole("button", { name: "Delete If" })).toBeVisible();
});

test("marks a frame field whose read is gone", async () => {
	// Arrange
	serve(
		withSteps({
			kind: "for_each",
			id: "each",
			items: { $output: "gone" },
			body: [],
		}),
	);

	// Act
	await open("each");

	// Assert
	const step = await pane();
	const chip = await step.findByRole("button", {
		name: "Items: needs a source; gone is gone",
	});
	expect(chip).toHaveClass("border-dashed", "text-destructive");
	expect(chip).toHaveAttribute("aria-invalid", "true");
	expect(chip).toHaveAccessibleDescription("needs a source");
});

test("marks a refused frame field", async () => {
	// Arrange
	const refusal: PlacedError = {
		message: "A loop needs at least one pass.",
		step_id: "raise-loop",
		parameter: "max_passes",
		location: "body.workflow.steps.1",
	};
	server.use(
		getCheckWorkflowMockHandler({ code: null, refusal, functions: null }),
	);
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);
	renderWithRouter({
		initialLocation:
			"/projects/Demo/workflows/raise-gas?draft=true&tab=step&step=raise-loop",
	});

	// Assert
	const most = await (await pane()).findByLabelText("At most");
	await waitFor(() =>
		expect(most).toHaveAccessibleDescription("A loop needs at least one pass."),
	);
	expect(most).toHaveAttribute("aria-invalid", "true");
});

test("deletes a loop from the Step tab, and Undo brings it back", async () => {
	// Arrange
	const { router } = await open("raise-loop");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete loop" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("treeitem", { name: "Loop until raise-loop" }),
		).toBeNull(),
	);
	expect(router.state.location.search).not.toHaveProperty("step");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: "Loop until raise-loop" }),
	).toBeVisible();
});

test("renames a frame's id", async () => {
	// Arrange
	await open("raise-loop");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "raise-loop" }),
	);
	const box = await screen.findByRole("textbox", { name: "Step id" });
	(box as HTMLInputElement).select();
	await typeIn(box, "settle{Enter}");

	// Assert
	expect(
		await (await pane()).findByRole("heading", {
			name: /^Loop until\s*settle$/,
		}),
	).toBeVisible();
	expect(draftNode("settle")).toBeDefined();
});

test("shows every test of a loop until in order", async () => {
	// Arrange
	serve(
		withSteps({
			kind: "loop_until",
			id: "twice",
			max_passes: 3,
			on_limit: "stop",
			body: [
				{
					kind: "finished_when",
					condition: { $var: "base" },
					value: { $var: "gas_price" },
				},
				{
					kind: "finished_when",
					condition: { $var: "gas_price" },
					value: { $var: "base" },
				},
			],
		}),
	);

	// Act
	await open("twice");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("button", { name: "Finished when (1): base" }),
	).toBeVisible();
	expect(
		step.getByRole("button", { name: "Gives (1): gas_price" }),
	).toBeVisible();
	expect(
		step.getByRole("button", { name: "Finished when (2): gas_price" }),
	).toBeVisible();
	expect(step.getByRole("button", { name: "Gives (2): base" })).toBeVisible();
});

test("shows the start a for each names", async () => {
	// Arrange
	serve(
		withSteps(
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $var: "base" },
			},
			{
				kind: "for_each",
				id: "years",
				start: { $output: "load" },
				items: { $var: "base" },
				body: [],
			},
		),
	);

	// Act
	await open("years");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("button", { name: "Starting from: load" }),
	).toBeVisible();
	expect(step.getByRole("button", { name: "Items: base" })).toBeVisible();
});

test("shows a loop that gives none as giving none", async () => {
	// Arrange
	serve(
		withSteps({
			kind: "loop_until",
			id: "settle",
			max_passes: 3,
			on_limit: "stop",
			body: [
				{ kind: "finished_when", condition: { $var: "base" }, value: null },
			],
		}),
	);

	// Act
	await open("settle");

	// Assert
	expect(
		await (await pane()).findByRole("button", {
			name: "Choose what gives reads",
		}),
	).toHaveTextContent("none");
});

test("describes a pass limit whose read is gone", async () => {
	// Arrange
	serve(
		withSteps({
			kind: "loop_until",
			id: "settle",
			max_passes: { $var: "gone" },
			on_limit: "stop",
			body: [],
		}),
	);

	// Act
	await open("settle");

	// Assert
	const chip = await (await pane()).findByRole("button", {
		name: "At most: needs a source; gone is gone",
	});
	expect(chip).toHaveAttribute("aria-invalid", "true");
	expect(chip).toHaveAccessibleDescription("needs a source");
});

test("marks only the test of a condition whose read is gone", async () => {
	// Arrange
	serve(
		withSteps(
			conditionNode(
				"check",
				{ $all: [{ $var: "gas_price" }, { $output: "gone" }] },
				[],
			),
		),
	);

	// Act
	await open("check");

	// Assert
	const step = await pane();
	const gone = await step.findByRole("button", {
		name: "Test 2 of condition: needs a source; gone is gone",
	});
	expect(gone).toHaveAttribute("aria-invalid", "true");
	expect(gone).toHaveAccessibleDescription("needs a source");
	const kept = step.getByRole("button", {
		name: "Test 1 of condition: gas_price",
	});
	expect(kept).not.toHaveAttribute("aria-invalid");
	expect(kept).not.toHaveAccessibleDescription();
});

test("describes a loop's test whose read is gone", async () => {
	// Arrange
	serve(
		withSteps({
			kind: "loop_until",
			id: "settle",
			max_passes: 3,
			on_limit: "stop",
			body: [
				{
					kind: "finished_when",
					condition: { $output: "gone" },
					value: { $loop_input: {} },
				},
			],
		}),
	);

	// Act
	await open("settle");

	// Assert
	const chip = await (await pane()).findByRole("button", {
		name: "Finished when: needs a source; gone is gone",
	});
	expect(chip).toHaveAttribute("aria-invalid", "true");
	expect(chip).toHaveAccessibleDescription("needs a source");
});

test("describes a condition it cannot build whose read is gone", async () => {
	// Arrange
	serve(
		withSteps(
			conditionNode(
				"check",
				{
					$compare: {
						left: { $abs: { $output: "gone" } },
						operator: "<",
						right: 1,
					},
				},
				[],
			),
		),
	);

	// Act
	await open("check");

	// Assert
	expect(
		await (await pane()).findByRole("group", { name: "Condition" }),
	).toHaveAccessibleDescription("needs a source");
});
