import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import {
	act,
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
	runNodes,
	runPage,
	runPasses,
	runSteps,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

// A run whose `raise-loop` has one pass for each status, Solve taking that status.
function loopRun(
	statuses: NodeStatus[],
	status: WorkflowRunNodes["status"] = "succeeded",
): WorkflowRunNodes {
	const nodes = runNodes(status, [
		{ step_key: "load", status: "succeeded" },
		{
			step_key: "raise-loop",
			status: statuses.at(-1) ?? "not_started",
		},
		...statuses.map((each, index) => ({
			step_key: `raise-loop/${index + 1}/solve`,
			status: each,
		})),
	]);
	return { ...nodes, passes: runPasses("raise-loop", statuses) };
}

function serveRun(nodes: WorkflowRunNodes | (() => WorkflowRunNodes)) {
	const isLive = (held: WorkflowRunNodes) =>
		held.status === "running" || held.status === "queued";
	server.use(
		getListWorkflowRunsMockHandler(() => {
			const held = typeof nodes === "function" ? nodes() : nodes;
			return runPage(
				workflowRun({
					status: held.status,
					finished_at: isLive(held) ? null : "2026-12-12T10:00:30Z",
				}),
			);
		}),
		getListWorkflowRunNodesMockHandler(() =>
			typeof nodes === "function" ? nodes() : nodes,
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
}

const passes = async (loop = "raise-loop") =>
	within(
		await screen.findByRole("tree", { name: "Workflow steps" }),
	).findByRole("group", { name: `Passes of ${loop}` });

const circle = (group: HTMLElement, name: string) =>
	within(group).getByRole("button", { name });

const pressed = (group: HTMLElement) =>
	within(group)
		.getAllByRole("button", { pressed: true })
		.map((button) => button.textContent);

const numbers = (group: HTMLElement) =>
	within(group)
		.getAllByRole("button")
		.filter((button) => button.hasAttribute("aria-pressed"))
		.map((button) => button.textContent);

const tooltip = () =>
	waitFor(() => {
		const content = document.querySelector("[data-slot=tooltip-content]");
		if (content === null) throw new Error("No tooltip");
		return content;
	});

const poll = () =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(V7));
});

afterEach(() => {
	vi.useRealTimers();
});

test("draws a circle for each pass, the newest shown", async () => {
	// Arrange
	serveRun(loopRun(["infeasible", "infeasible", "succeeded"]));

	// Act
	await open();
	const group = await passes();

	// Assert
	expect(numbers(group)).toEqual(["1", "2", "3"]);
	expect(pressed(group)).toEqual(["3"]);
});

test("shows a picked pass on the canvas", async () => {
	// Arrange
	serveRun(loopRun(["infeasible", "infeasible", "succeeded"]));
	await open();
	const group = await passes();
	await screen.findByRole("treeitem", {
		name: /^Solve step solve, Succeeded$/,
	});

	// Act
	await userEvent.click(circle(group, "2"));

	// Assert
	expect(pressed(group)).toEqual(["2"]);
	expect(
		await screen.findByRole("treeitem", {
			name: /^Solve step solve, Infeasible$/,
		}),
	).toBeVisible();
});

test("follows the newest again when it is picked", async () => {
	// Arrange
	serveRun(loopRun(["infeasible", "infeasible", "succeeded"]));
	await open();
	const group = await passes();
	await userEvent.click(circle(group, "2"));

	// Act
	await userEvent.click(circle(group, "3"));

	// Assert
	expect(pressed(group)).toEqual(["3"]);
	expect(useWorkflowPasses.getState().picked).toEqual({});
});

test("keeps a picked pass while the run adds passes", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let statuses: NodeStatus[] = ["infeasible", "infeasible", "running"];
	serveRun(() => loopRun(statuses, "running"));
	const { queryClient } = await open();
	queryClient.setQueryData(getListWorkflowsQueryKey("Demo"), { items: [] });
	const group = await passes();
	await userEvent.click(circle(group, "2"));

	// Act
	statuses = ["infeasible", "infeasible", "infeasible", "running"];
	await poll();
	await waitFor(() => expect(numbers(group)).toEqual(["1", "2", "3", "4"]));

	// Assert
	expect(pressed(group)).toEqual(["2"]);
	expect(
		screen.getByRole("treeitem", { name: /^Solve step solve, Infeasible$/ }),
	).toBeVisible();
});

test("forgets picked passes when another run is shown", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const first = loopRun(["infeasible", "infeasible", "succeeded"]);
	const second = loopRun(["infeasible", "infeasible", "running"], "running");
	let isNewer = false;
	const newer = workflowRun({
		id: "a1b2c3d4-0000-4000-8000-000000000000",
		status: "running",
		finished_at: null,
	});
	server.use(
		getListWorkflowRunsMockHandler(() =>
			isNewer ? runPage(newer, workflowRun()) : runPage(workflowRun()),
		),
		getListWorkflowRunNodesMockHandler(({ params }) =>
			params.id === newer.id ? second : first,
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { queryClient } = await open();
	queryClient.setQueryData(getListWorkflowsQueryKey("Demo"), { items: [] });
	await userEvent.click(circle(await passes(), "2"));

	// Act
	isNewer = true;
	await act(async () => {
		await queryClient.invalidateQueries();
	});

	// Assert
	await screen.findByRole("treeitem", {
		name: /^Loop until raise-loop, Running/,
	});
	expect(pressed(await passes())).toEqual(["3"]);
});

test("shows the five newest passes, and every pass from …", async () => {
	// Arrange
	serveRun(
		loopRun([
			...Array.from({ length: 9 }, (): NodeStatus => "infeasible"),
			"succeeded",
		]),
	);
	await open();
	const group = await passes();
	expect(numbers(group)).toEqual(["6", "7", "8", "9", "10"]);

	// Act
	await pressOpen(circle(group, "All passes"));
	const items = await screen.findAllByRole("menuitem");
	await userEvent.click(screen.getByRole("menuitem", { name: /^Pass 1 / }));

	// Assert
	expect(items).toHaveLength(10);
	expect(items[0]).toHaveTextContent("Pass 1 · Infeasible");
	expect(numbers(group)).toEqual(["1", "2", "3", "4", "5"]);
	expect(pressed(group)).toEqual(["1"]);
});

test("adds the item to a for-each pass's tooltip", async () => {
	// Arrange
	const yearly: WorkflowForm = {
		name: "raise-gas",
		variables: [],
		steps: [
			{
				kind: "for_each",
				id: "years",
				items: [2025, 2030],
				body: [{ kind: "step", id: "solve", step: "workflow.solve" }],
			},
		],
	};
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", yearly, 7)));
	const nodes = runNodes("succeeded", [
		{ step_key: "years", status: "succeeded" },
		{ step_key: "years/1/solve", status: "succeeded" },
		{ step_key: "years/2/solve", status: "succeeded" },
	]);
	serveRun({
		...nodes,
		passes: runPasses("years", ["succeeded", "succeeded"], [2025, 2030]),
	});
	await open();

	// Act
	await userEvent.hover(circle(await passes("years"), "2"));

	// Assert
	expect(await tooltip()).toHaveTextContent("Pass 2 · 2030 · Succeeded");
});

test("draws no circles for a loop the run has not reached, nor in an earlier version", async () => {
	// Arrange
	const v1 = storedWorkflow("raise-gas", RAISE_GAS, 1);
	server.use(
		getGetWorkflowMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === null ? V7 : v1,
		),
	);
	serveRun(loopRun(["infeasible", "succeeded"]));
	await open(`?version=${v1.version.version_id}`);
	await screen.findByText(/Viewing version 1/);
	await screen.findByRole("treeitem", { name: /^Load step load$/ });
	const unreached = {
		...runNodes("failed", [
			{ step_key: "load", status: "failed" },
			{ step_key: "raise-loop", status: "not_started" },
		]),
		passes: runPasses("raise-loop", ["not_started"]),
	};

	// Act
	const inVersion = screen.queryByRole("group", {
		name: "Passes of raise-loop",
	});
	serveRun(unreached);
	await open();
	await screen.findByRole("treeitem", { name: /^Load step load, Failed$/ });

	// Assert
	expect(inVersion).toBeNull();
	expect(
		screen.queryByRole("group", { name: "Passes of raise-loop" }),
	).toBeNull();
});

test("draws no circles for a loop in a branch the run did not take", async () => {
	// Arrange
	const [load, loop, save] = RAISE_GAS.steps;
	if (load === undefined || loop === undefined || save === undefined)
		throw new Error("RAISE_GAS has three top-level nodes");
	const branched: WorkflowForm = {
		...RAISE_GAS,
		steps: [load, conditionNode("check", { $var: "gas_price" }, [loop]), save],
	};
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", branched, 7)),
	);
	serveRun({
		...runNodes("succeeded", [
			{ step_key: "load", status: "succeeded" },
			{ step_key: "raise-loop", status: "skipped" },
			{ step_key: "save", status: "succeeded" },
		]),
		passes: runPasses("raise-loop", ["skipped"]),
	});

	// Act
	await open();
	await screen.findByRole("treeitem", { name: /^Load step load, Succeeded$/ });

	// Assert
	expect(
		screen.queryByRole("group", { name: "Passes of raise-loop" }),
	).toBeNull();
});
