import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import {
	EMPTY_WORKFLOW,
	pressOpen,
	RUN_ID,
	runGraph,
	runNodes,
	runPage,
	runSteps,
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	workflowRun,
} from "@/test/workflows";

const FRAME = "add-gas mw Number → Network";

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("top-up-gas", form)));

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/top-up-gas${search}`,
	});

const strip = () => screen.findByRole("group", { name: "Functions" });

const frame = (name: string | RegExp = FRAME) =>
	screen.findByRole("group", { name });

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["top-up-gas"]?.stored?.form;

beforeEach(() => {
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	serve(TOP_UP_GAS);
	server.use(
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
});

test("lists each function with its uses", async () => {
	// Act
	await open();

	// Assert
	expect(
		within(await strip()).getByRole("button", { name: "add-gas 2 uses" }),
	).toBeVisible();
});

test("draws no strip for a workflow with no function", async () => {
	// Arrange
	serve(EMPTY_WORKFLOW("top-up-gas"));

	// Act
	await open();

	// Assert
	await screen.findByRole("group", { name: "Inputs" });
	expect(screen.queryByRole("group", { name: "Functions" })).toBeNull();
});

test("selects a function from the strip", async () => {
	// Arrange
	const { router } = await open();
	const chip = within(await strip()).getByRole("button", {
		name: "add-gas 2 uses",
	});

	// Act
	await userEvent.click(chip);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("function", "add-gas"),
	);
	expect(chip).toHaveAttribute("aria-pressed", "true");
	const drawn = await frame();
	expect(
		within(drawn).getByRole("treeitem", { name: "Change step add-gas-change" }),
	).toBeVisible();
	expect(
		(await strip()).compareDocumentPosition(drawn) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(
		drawn.compareDocumentPosition(
			screen.getByRole("tree", { name: "Workflow steps" }),
		) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
});

test("draws the function's network as the input of its first step", async () => {
	// Act
	await open("?function=add-gas");

	// Assert
	const step = within(await frame()).getByRole("treeitem", {
		name: "Change step add-gas-change",
	});
	expect(within(step).getByRole("button", { name: /: net$/ })).toBeVisible();
});

test("adds an unused function from the strip and selects it", async () => {
	// Arrange
	const { router } = await open();

	// Act
	await userEvent.click(
		within(await strip()).getByRole("button", { name: "New function" }),
	);

	// Assert
	expect(
		await within(await strip()).findByRole("button", {
			name: "function unused",
		}),
	).toHaveAttribute("aria-pressed", "true");
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("function", "function"),
	);
	expect(draftForm()?.functions?.map((held) => held.name)).toEqual([
		"add-gas",
		"function",
	]);
});

test("opens a function's frame for its own refusal", async () => {
	// Arrange
	const message = "add-gas returns a Network, but its last step gives nothing.";
	server.use(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: {
				message,
				location: "body.workflow.functions.0.result",
				step_id: null,
				parameter: null,
			},
			functions: null,
		}),
	);

	// Act
	await open();

	// Assert
	expect(within(await frame()).getByText(message)).toBeVisible();
	expect(
		within(await strip()).getByRole("button", { name: "add-gas 2 uses" }),
	).toHaveAttribute("aria-invalid", "true");
	expect(
		await screen.findByRole("button", { name: "1 problem" }),
	).toBeVisible();
});

test("edits an unused function's steps in its frame", async () => {
	// Arrange
	await open();
	await userEvent.click(
		within(await strip()).getByRole("button", { name: "New function" }),
	);
	const drawn = await frame(/^function\b/);

	// Act
	await userEvent.click(
		within(drawn).getByRole("button", { name: "Add a step at the end" }),
	);
	await userEvent.click(
		await within(await screen.findByRole("dialog")).findByRole("option", {
			name: "Solve",
		}),
	);

	// Assert
	expect(
		await within(drawn).findByRole("treeitem", { name: /^Solve step / }),
	).toBeVisible();
	expect(draftForm()?.functions?.[1]?.steps.map((node) => node.kind)).toEqual([
		"step",
	]);
});

test("clears the selection when deleting the loop around a call whose step is selected", async () => {
	// Arrange
	const { router } = await open("?step=top-up/add-gas-change");
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty(
			"step",
			"top-up/add-gas-change",
		),
	);
	await pressOpen(
		await screen.findByRole("button", { name: "More for top-up-loop" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /^Delete/ }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("step"),
	);
	expect(
		draftForm()?.steps.map((node) => ("id" in node ? node.id : node.kind)),
	).toEqual(["load", "head-start"]);
});

test("keeps an unused function's frame open when the selected step in it is deleted", async () => {
	// Arrange
	const change = (id: string) => ({
		kind: "step" as const,
		id,
		step: "workflow.change",
	});
	serve({
		...TOP_UP_GAS,
		functions: [
			...(TOP_UP_GAS.functions ?? []),
			{
				name: "spare",
				parameters: [{ name: "net", type: "Network" }],
				steps: [change("spare-a"), change("spare-b")],
				result: null,
			},
		],
	});
	const { router } = await open("?function=spare");
	const drawn = await frame(/^spare\b/);
	const item = within(drawn).getByRole("treeitem", {
		name: "Change step spare-a",
	});
	await userEvent.click(item);
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("step", "spare-a"),
	);

	// Act
	fireEvent.keyDown(item, { key: "Backspace" });

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("step"),
	);
	expect(router.state.location.search).toHaveProperty("function", "spare");
	expect(
		within(await frame(/^spare\b/)).getByRole("treeitem", {
			name: "Change step spare-b",
		}),
	).toBeVisible();
});

test("clears the selection on Escape in a function's steps", async () => {
	// Arrange
	const { router } = await open("?function=add-gas&step=add-gas-change");
	const item = within(await frame()).getByRole("treeitem", {
		name: "Change step add-gas-change",
	});
	item.focus();

	// Act
	fireEvent.keyDown(item, { key: "Escape" });

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("function"),
	);
	expect(router.state.location.search).not.toHaveProperty("step");
});

test("offers no run action in a function's frame", async () => {
	// Act
	await open("?function=add-gas");

	// Assert
	const drawn = await frame();
	expect(
		within(drawn).getByRole("treeitem", { name: "Change step add-gas-change" }),
	).toBeVisible();
	expect(
		within(screen.getByRole("tree", { name: "Workflow steps" })).getAllByRole(
			"button",
			{ name: "Run to here" },
		).length,
	).toBeGreaterThan(0);
	expect(
		within(drawn).queryByRole("button", { name: "Run to here" }),
	).toBeNull();
	expect(
		within(drawn).queryByRole("button", { name: "Run from here" }),
	).toBeNull();
});

test("shows the strip without New function in a run view", async () => {
	// Arrange
	const run = workflowRun({
		name: "top-up-gas",
		workflow_version_id: "top-up-gas-v1",
	});
	server.use(
		getListWorkflowRunsMockHandler(runPage(run)),
		getGetWorkflowRunMockHandler(run),
		getGetWorkflowRunGraphMockHandler(runGraph(TOP_UP_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);

	// Act
	await open(`?run=${RUN_ID}`);

	// Assert
	await screen.findByRole("status", { name: /^Viewing/ });
	const drawn = await strip();
	expect(
		within(drawn).getByRole("button", { name: "add-gas 2 uses" }),
	).toBeVisible();
	expect(
		within(drawn).queryByRole("button", { name: "New function" }),
	).toBeNull();
});
