import type { WorkflowForEachNode } from "@tz-ps-conductor/sdk/generated/model/workflowForEachNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import { findNode, listFinishedWhen } from "@/features/workflows/form";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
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
	pressOpen,
	RAISE_GAS,
	storedWorkflow,
	WORKFLOW_STEPS,
} from "@/test/workflows";

// The catalog describes a tuple of any length, as List years gives, as unknown.
const LIST_YEARS: WorkflowStepDescription = {
	name: "workflow.list_years",
	version: 1,
	label: "List years",
	group: "Model",
	description:
		"Gives each calendar year of the network's time axis, in the order of the axis.",
	package: "tz-ps-workflow",
	is_editable: true,
	parameters: [
		{
			name: "net",
			type: { kind: "network", is_nullable: false },
			is_required: true,
			is_keyword_only: false,
		},
	],
	output: { kind: "unknown", is_nullable: false },
};

const LIST_REGIONS: WorkflowStepDescription = {
	...LIST_YEARS,
	name: "extra.list_regions",
	label: "List regions",
	description: null,
	package: "tz-extra",
	output: {
		kind: "list",
		is_nullable: false,
		items: [{ kind: "string", is_nullable: false }],
	},
};

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));

const open = async () => {
	const result = await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/raise-gas",
	});
	const { queryClient } = result;
	await waitFor(() =>
		expect(
			queryClient.getQueryData(stepListQueryOptions().queryKey),
		).toBeDefined(),
	);
	return result;
};

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

const draftNode = <T,>(id: string) => {
	const form = draftForm();
	return (form === undefined ? undefined : findNode(form, id)) as T | undefined;
};

const loop = () =>
	screen.findByRole("treeitem", { name: "Loop until raise-loop" });

const withEach = (each: Partial<WorkflowForEachNode> = {}): WorkflowForm => ({
	...RAISE_GAS,
	steps: [
		RAISE_GAS.steps[0] as WorkflowForm["steps"][number],
		{ kind: "step", id: "years", step: "workflow.list_years" },
		{ kind: "step", id: "regions", step: "extra.list_regions" },
		{ kind: "for_each", id: "each", items: null, body: [], ...each },
	],
});

beforeEach(() => {
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, LIST_YEARS, LIST_REGIONS],
		}),
	);
	serve(RAISE_GAS);
});

test("edits a loop's pass limit", async () => {
	// Arrange
	await open();
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", { name: "Most passes of raise-loop" }),
	);
	const field = await screen.findByRole("textbox", {
		name: "Most passes of raise-loop",
	});
	await userEvent.clear(field);
	await userEvent.type(field, "12{Enter}");

	// Assert
	expect(
		await within(frame).findByRole("button", {
			name: "Most passes of raise-loop",
		}),
	).toHaveTextContent("12");
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
	expect(draftNode<WorkflowLoopUntilNode>("raise-loop")?.max_passes).toBe(12);
});

test("refuses a pass limit below one", async () => {
	// Arrange
	await open();
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", { name: "Most passes of raise-loop" }),
	);
	const field = await screen.findByRole("textbox", {
		name: "Most passes of raise-loop",
	});
	await userEvent.clear(field);
	await userEvent.type(field, "0{Enter}");

	// Assert
	expect(
		await screen.findByText("Enter a whole number of at least 1."),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("refuses a fractional pass limit", async () => {
	// Arrange
	await open();
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", { name: "Most passes of raise-loop" }),
	);
	const field = await screen.findByRole("textbox", {
		name: "Most passes of raise-loop",
	});
	await userEvent.clear(field);
	await userEvent.type(field, "2.9{Enter}");

	// Assert
	expect(
		await screen.findByText("Enter a whole number of at least 1."),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("reads a loop's pass limit from an input", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [...RAISE_GAS.variables, { name: "passes", type: "int" }],
	});
	await open();
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "Read most passes of raise-loop from…",
		}),
	);
	const menu = within(await screen.findByRole("dialog"));
	expect(menu.queryByRole("option", { name: /^gas_price/ })).toBeNull();
	await userEvent.click(menu.getByRole("option", { name: /^passes/ }));

	// Assert
	expect(draftNode<WorkflowLoopUntilNode>("raise-loop")?.max_passes).toEqual({
		$var: "passes",
	});
});

test("disables a boolean input as a loop's pass limit", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [...RAISE_GAS.variables, { name: "flag", type: "bool" }],
	});
	await open();
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "Read most passes of raise-loop from…",
		}),
	);

	await userEvent.click(
		await screen.findByRole("option", {
			name: /^Show \d+ more that do not fit/,
		}),
	);

	// Assert
	const option = await screen.findByRole("option", { name: /^flag/ });
	expect(option).toHaveAttribute("aria-disabled", "true");
});

test("changes what a loop does at its limit", async () => {
	// Arrange
	await open();
	const frame = await loop();

	// Act
	await pressOpen(
		within(frame).getByRole("combobox", {
			name: "What raise-loop does at its limit",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "carry on" }),
	);

	// Assert
	expect(draftNode<WorkflowLoopUntilNode>("raise-loop")?.on_limit).toBe(
		"continue",
	);
	expect(
		within(frame).getByRole("combobox", {
			name: "What raise-loop does at its limit",
		}),
	).toHaveTextContent("carry on");
});

test("types the loop as a loop result once it carries on at its limit", async () => {
	// Arrange
	await open();
	const frame = await loop();

	// Act
	await pressOpen(
		within(frame).getByRole("combobox", {
			name: "What raise-loop does at its limit",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "carry on" }),
	);

	// Assert
	const save = await screen.findByRole("treeitem", { name: "Save step save" });
	const chip = await within(save).findByText("reads a value");
	await userEvent.click(chip);
	expect(
		await screen.findByRole("option", { name: /^raise-loop\.value/ }),
	).toBeVisible();
	await userEvent.click(screen.getByRole("option", { name: /^Show \d+ more/ }));
	expect(
		screen.getByRole("option", { name: /^raise-loop\.is_converged/ }),
	).toBeVisible();
});

test("edits what a loop gives", async () => {
	// Arrange
	await open();
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "What raise-loop gives: solve.network",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^raise/ }));

	// Assert
	const body = draftNode<WorkflowLoopUntilNode>("raise-loop")?.body ?? [];
	expect(body.at(-1)).toEqual({
		kind: "finished_when",
		condition: { $output: "solve", attributes: ["is_feasible"] },
		value: { $output: "raise" },
	});
});

test("keeps focus on a second test's field when the edit moves the test down the body", async () => {
	// Arrange
	const loopNode = RAISE_GAS.steps[1] as WorkflowLoopUntilNode;
	const [solve, first, raise] = loopNode.body;
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowForm["steps"][number],
			{
				...loopNode,
				body: [
					solve,
					first,
					{
						kind: "finished_when",
						condition: { $output: "solve", attributes: ["is_feasible"] },
						value: { $output: "solve", attributes: ["network"] },
					},
					raise,
				] as WorkflowLoopUntilNode["body"],
			},
			RAISE_GAS.steps[2] as WorkflowForm["steps"][number],
		],
	});
	await open();
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "What test 2 of raise-loop gives: solve.network",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^raise/ }));

	// Assert
	expect(
		await within(frame).findByRole("button", {
			name: /^What test 2 of raise-loop gives: raise/,
		}),
	).toHaveFocus();
});

test("removes a second test, which the check refuses", async () => {
	// Arrange
	const loopNode = RAISE_GAS.steps[1] as WorkflowLoopUntilNode;
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowForm["steps"][number],
			{
				...loopNode,
				body: [
					...loopNode.body,
					{ kind: "finished_when", condition: null, value: null },
				],
			},
			RAISE_GAS.steps[2] as WorkflowForm["steps"][number],
		],
	});
	await open();
	const frame = await loop();
	expect(within(frame).getByText("or")).toBeVisible();
	expect(
		within(frame).getByRole("button", {
			name: "Choose what test 2 of raise-loop reads",
		}),
	).toBeVisible();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "Remove this test from raise-loop",
		}),
	);

	// Assert
	const removed = draftNode<WorkflowLoopUntilNode>("raise-loop");
	expect(removed && listFinishedWhen(removed)).toHaveLength(1);
	expect(within(frame).queryByText("or")).toBeNull();
});

test("offers no second test, as the check takes one per loop", async () => {
	// Act
	await open();

	// Assert
	expect(
		within(await loop()).queryByRole("button", {
			name: "Add a test to raise-loop",
		}),
	).toBeNull();
});

test("edits what a for each walks", async () => {
	// Arrange
	serve(withEach());
	await open();
	const frame = await screen.findByRole("treeitem", { name: "For each each" });

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "Choose what items of each reads",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^years/ }));

	// Assert
	expect(draftNode<WorkflowForEachNode>("each")?.items).toEqual({
		$output: "years",
	});
	expect(
		within(frame).getByRole("button", { name: "Items of each: years" }),
	).toBeVisible();
});

test("offers a for each only items the server walks, a tuple of any length", async () => {
	// Arrange
	serve(withEach());
	await open();
	const frame = await screen.findByRole("treeitem", { name: "For each each" });

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "Choose what items of each reads",
		}),
	);

	// Assert
	const menu = within(await screen.findByRole("dialog"));
	expect(menu.getByRole("option", { name: /^years/ })).toBeVisible();
	expect(menu.queryByRole("option", { name: /^regions/ })).toBeNull();
});

test("removes a for each's start", async () => {
	// Arrange
	serve(withEach({ items: { $output: "years" }, start: { $output: "load" } }));
	await open();
	const frame = await screen.findByRole("treeitem", { name: "For each each" });
	expect(within(frame).getByText("starting from")).toBeVisible();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", { name: "Remove the start of each" }),
	);

	// Assert
	expect(draftNode<WorkflowForEachNode>("each")).not.toHaveProperty("start");
	expect(within(frame).queryByText("starting from")).toBeNull();
});

test("edits an If's condition", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowForm["steps"][number],
			conditionNode("check", null, []),
		],
	});
	await open();
	const frame = await screen.findByRole("treeitem", { name: "If check" });

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "Choose what condition of check reads",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^gas_price/ }),
	);

	// Assert
	expect(draftNode<{ condition: unknown }>("check")?.condition).toEqual({
		$var: "gas_price",
	});
});

test("keeps a folded loop's test editable", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);
	const frame = await loop();

	// Act
	await userEvent.click(
		within(frame).getByRole("button", {
			name: "Turn test of raise-loop around",
		}),
	);

	// Assert
	expect(
		within(frame).queryByRole("button", { name: "Most passes of raise-loop" }),
	).toBeNull();
	const folded = draftNode<WorkflowLoopUntilNode>("raise-loop");
	expect(folded && listFinishedWhen(folded)[0]?.condition).toEqual({
		$not: { $output: "solve", attributes: ["is_feasible"] },
	});
});

test("refuses a change that would break a frame the check keeps", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 2),
			{
				kind: "loop_until",
				id: "again",
				max_passes: 3,
				on_limit: "stop",
				body: [
					{ kind: "step", id: "resolve", step: "workflow.solve" },
					{
						kind: "finished_when",
						condition: { $output: "resolve", attributes: ["is_feasible"] },
						value: { $output: "resolve", attributes: ["network"] },
					},
					{
						kind: "step",
						id: "fix",
						step: "workflow.change",
						input: { $output: "resolve", attributes: ["network"] },
					},
				],
			},
		],
	});
	await open();
	const frame = await loop();

	// Act
	await pressOpen(
		within(frame).getByRole("combobox", {
			name: "What raise-loop does at its limit",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "carry on" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"That change is refused: the first step of again would read what it does not take.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("refuses a change that leaves a loop's stop test reading what it no longer can", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowForm["steps"][number],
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
						condition: { $output: "inner", attributes: ["is_converged"] },
						value: { $loop_input: {} },
					},
				],
			},
		],
	});
	await open();
	const frame = await screen.findByRole("treeitem", {
		name: "Loop until inner",
	});

	// Act
	await pressOpen(
		within(frame).getByRole("combobox", {
			name: "What inner does at its limit",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: "stop" }));

	// Assert
	expect(
		await screen.findByText(
			"That change is refused: the stop test of outer would read what it no longer can.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});
