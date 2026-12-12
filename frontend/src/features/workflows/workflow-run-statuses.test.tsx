import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test, vi } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "@/test/render";
import { server } from "@/test/server";
import {
	EMPTY_WORKFLOW,
	RAISE_GAS,
	runNodes,
	runPage,
	runSteps,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const ago = (seconds: number) =>
	new Date(Date.now() - seconds * 1000).toISOString();

function serveRun(
	nodes: WorkflowRunNodes,
	steps = runSteps([]),
	run = workflowRun({
		status: nodes.status,
		finished_at:
			nodes.status === "queued" || nodes.status === "running"
				? null
				: "2026-12-12T10:00:30Z",
	}),
) {
	server.use(
		getListWorkflowRunsMockHandler(runPage(run)),
		getListWorkflowRunNodesMockHandler(nodes),
		getListWorkflowRunStepsMockHandler(steps),
	);
}

const statusOf = (node: HTMLElement) => {
	const status = node.querySelector<HTMLElement>(
		"[data-slot=workflow-node-status]",
	);
	if (status === null) throw new Error("No status dot");
	return status;
};

const pill = (name: RegExp) => screen.findByRole("treeitem", { name });

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(V7));
});

test("draws each step's status from the newest run", async () => {
	// Arrange
	serveRun(
		runNodes("failed", [
			{ step_key: "load", status: "succeeded" },
			{ step_key: "raise-loop", status: "failed", detail: "Solver error" },
			{
				step_key: "raise-loop/1/solve",
				status: "failed",
				detail: "Solver error",
			},
			{ step_key: "raise-loop/1/raise", status: "not_started" },
			{ step_key: "save", status: "not_started" },
		]),
		runSteps([
			{ step_key: "load" },
			{ step_key: "raise-loop/1/solve", status: "failed" },
		]),
	);
	await open();

	// Act
	const load = await pill(/^Load step load, Succeeded · 2s$/);
	const solve = await pill(/^Solve step solve, Failed · Solver error$/);
	await userEvent.hover(statusOf(solve));

	// Assert
	expect(load).toBeVisible();
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Failed · Solver error"),
	);
});

test("marks a reused step with a hollow dot and its source run", async () => {
	// Arrange
	serveRun(
		runNodes("succeeded", [{ step_key: "load", status: "reused" }]),
		runSteps([
			{
				step_key: "load",
				status: "reused",
				reused_from_run_id: "a1b2c3d4-0000-4000-8000-000000000000",
			},
		]),
	);
	await open();

	// Act
	const load = await pill(/^Load step load, Reused from run a1b2c3d4$/);

	// Assert
	const dot = statusOf(load).firstChild;
	expect(dot).toHaveClass("border-2", "border-success");
});

test("fades the steps a live run has not reached, and rings the running one", async () => {
	// Arrange
	serveRun(
		runNodes("running", [
			{ step_key: "load", status: "succeeded" },
			{ step_key: "raise-loop", status: "running" },
			{ step_key: "raise-loop/1/solve", status: "running" },
			{ step_key: "raise-loop/1/raise", status: "not_started" },
			{ step_key: "save", status: "not_started" },
		]),
		runSteps([
			{ step_key: "load" },
			{ step_key: "raise-loop", started_at: ago(50), finished_at: null },
			{
				step_key: "raise-loop/1/solve",
				status: "running",
				started_at: ago(48),
				finished_at: null,
			},
		]),
	);
	await open();

	// Act
	const save = await pill(/^Save step save, Queued$/);
	const solve = await pill(/^Solve step solve, Running$/);
	await userEvent.hover(statusOf(solve));

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(/^Running · 4[89]s$/),
	);
	expect(save).toHaveClass("opacity-60");
	expect(solve).not.toHaveClass("opacity-60");
	expect(solve.firstElementChild).toHaveClass("border-warning");
});

test("reads Not run for a step an ended run never reached", async () => {
	// Arrange
	serveRun(
		runNodes("failed", [
			{ step_key: "load", status: "failed", detail: "No such network" },
			{ step_key: "save", status: "not_started" },
		]),
	);
	await open();

	// Act
	const save = await pill(/^Save step save, Not run$/);

	// Assert
	expect(save).not.toHaveClass("opacity-60");
});

test("shows the loop's status in its header, from its newest pass", async () => {
	// Arrange
	serveRun(
		runNodes("running", [
			{ step_key: "load", status: "succeeded" },
			{ step_key: "raise-loop", status: "running" },
			{ step_key: "raise-loop/1/solve", status: "infeasible" },
			{ step_key: "raise-loop/2/solve", status: "infeasible" },
			{ step_key: "raise-loop/3/solve", status: "running" },
			{ step_key: "save", status: "not_started" },
		]),
	);
	await open();

	// Act
	const loop = await pill(/^Loop until raise-loop, Running/);

	// Assert
	expect(loop).toBeVisible();
	expect(loop).not.toHaveClass("border-warning");
	expect(await pill(/^Solve step solve, Running/)).toBeVisible();
});

test("draws no status on a step the run does not have", async () => {
	// Arrange
	serveRun(runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]));
	await open();
	await pill(/^Load step load, Succeeded$/);

	// Act
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => ({
				...form,
				steps: [
					...form.steps,
					{ kind: "step", id: "again", step: "workflow.solve" },
				],
			}),
			{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
		),
	);

	// Assert
	expect(await pill(/^Solve step again$/)).toBeVisible();
	expect(
		screen.getByRole("treeitem", { name: /^Save step save$/ }),
	).toBeVisible();
});

test("polls a live run until it ends, then reads the runs again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let ended = false;
	const reads = { runs: 0, nodes: 0 };
	const live = workflowRun({ status: "running", finished_at: null });
	server.use(
		getListWorkflowRunsMockHandler(() => {
			reads.runs += 1;
			return runPage(ended ? workflowRun() : live);
		}),
		getListWorkflowRunNodesMockHandler(() => {
			reads.nodes += 1;
			return runNodes(ended ? "succeeded" : "running", [
				{ step_key: "load", status: ended ? "succeeded" : "running" },
			]);
		}),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { queryClient } = await open();
	queryClient.setQueryData(getListWorkflowsQueryKey("Demo"), { items: [] });
	await pill(/^Load step load, Running$/);
	const before = { ...reads };

	// Act
	ended = true;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});
	await pill(/^Load step load, Succeeded$/);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(10);
	});
	const settled = { ...reads };
	await act(async () => {
		await vi.advanceTimersByTimeAsync(6_000);
	});

	// Assert
	expect(settled.runs).toBeGreaterThan(before.runs);
	expect(
		queryClient.getQueryState(getListWorkflowsQueryKey("Demo"))?.isInvalidated,
	).toBe(true);
	expect(reads.nodes).toBe(settled.nodes);
	expect(reads.runs).toBe(settled.runs);
	vi.useRealTimers();
});

test("reads no runs for a new workflow", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	let reads = 0;
	server.use(
		getListWorkflowRunsMockHandler(() => {
			reads += 1;
			return runPage();
		}),
	);

	// Act
	await open("?draft=true");
	await screen.findByText("Unsaved");

	// Assert
	expect(reads).toBe(0);
});

test("draws no status over an old version", async () => {
	// Arrange
	const v1 = storedWorkflow("raise-gas", RAISE_GAS, 1);
	server.use(
		getGetWorkflowMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === null ? V7 : v1,
		),
	);
	serveRun(runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]));

	// Act
	await open(`?version=${v1.version.version_id}`);
	await screen.findByText(/Viewing version 1/);

	// Assert
	expect(await pill(/^Load step load$/)).toBeVisible();
});

test("reads a late pass's timing past the steps' first page", async () => {
	// Arrange
	const all = runSteps([
		{ step_key: "load" },
		...Array.from({ length: 248 }, (_, index) => ({
			step_key: `raise-loop/2/filler-${index}`,
		})),
		{ step_key: "raise-loop/3/solve" },
	]).items;
	serveRun(
		runNodes("succeeded", [
			{ step_key: "load", status: "succeeded" },
			{ step_key: "raise-loop/1/solve", status: "infeasible" },
			{ step_key: "raise-loop/2/solve", status: "infeasible" },
			{ step_key: "raise-loop/3/solve", status: "succeeded" },
		]),
	);
	server.use(
		getListWorkflowRunStepsMockHandler(({ request }) => {
			const url = new URL(request.url);
			const limit = Number(url.searchParams.get("limit") ?? 50);
			const offset = Number(url.searchParams.get("offset") ?? 0);
			return {
				items: all.slice(offset, offset + limit),
				total: all.length,
				limit,
				offset,
			};
		}),
	);

	// Act
	await open();

	// Assert
	expect(await pill(/^Solve step solve, Succeeded · 2s$/)).toBeVisible();
});

test("reads a live run's steps again only from the first one not finished", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let isSolved = false;
	const offsets: number[] = [];
	const steps = () =>
		runSteps([
			{ step_key: "load" },
			...Array.from({ length: 248 }, (_, index) => ({
				step_key: `raise-loop/2/filler-${index}`,
			})),
			isSolved
				? { step_key: "raise-loop/3/solve" }
				: {
						step_key: "raise-loop/3/solve",
						status: "running",
						finished_at: null,
					},
		]).items;
	const nodes = () =>
		runNodes("running", [
			{ step_key: "load", status: "succeeded" },
			{
				step_key: "raise-loop/3/solve",
				status: isSolved ? "succeeded" : "running",
			},
		]);
	serveRun(nodes());
	server.use(
		getListWorkflowRunNodesMockHandler(() => nodes()),
		getListWorkflowRunStepsMockHandler(({ request }) => {
			const url = new URL(request.url);
			const limit = Number(url.searchParams.get("limit") ?? 50);
			const offset = Number(url.searchParams.get("offset") ?? 0);
			offsets.push(offset);
			const all = steps();
			return {
				items: all.slice(offset, offset + limit),
				total: all.length,
				limit,
				offset,
			};
		}),
	);
	await open();
	await pill(/^Solve step solve, Running/);
	await waitFor(() => expect(offsets).toEqual([0, 200]));

	// Act
	isSolved = true;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

	// Assert
	expect(await pill(/^Solve step solve, Succeeded · 2s$/)).toBeVisible();
	expect(offsets.slice(2)).toEqual([249]);
	vi.useRealTimers();
});

test("reads an ending run's steps afresh past a first read sent before it ended", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let stepsAsked = () => {};
	const isStepsAsked = new Promise<void>((resolve) => {
		stepsAsked = resolve;
	});
	let isEnded = false;
	let runReads = 0;
	server.use(
		getListWorkflowRunsMockHandler(() => {
			runReads += 1;
			return runPage(workflowRun({ status: "running", finished_at: null }));
		}),
		getListWorkflowRunNodesMockHandler(async () => {
			await isStepsAsked;
			isEnded = true;
			return runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]);
		}),
		getListWorkflowRunStepsMockHandler(async () => {
			if (isEnded) return runSteps([{ step_key: "load" }]);
			stepsAsked();
			await held;
			return runSteps([
				{ step_key: "load", status: "running", finished_at: null },
			]);
		}),
	);
	await open();
	await waitFor(() => expect(runReads).toBeGreaterThan(1));

	// Act
	release();

	// Assert
	expect(await pill(/^Load step load, Succeeded · 2s$/)).toBeVisible();
});
