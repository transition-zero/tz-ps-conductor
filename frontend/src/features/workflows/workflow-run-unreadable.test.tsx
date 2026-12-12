import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunStepPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunStepPage";
import {
	getCancelWorkflowRunMockHandler,
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
	RAISE_GAS,
	runPage,
	runSteps,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const DETAIL = "No installed package announces the step module 'extra.steps'.";

const SOURCE = "a1b2c3d4-0000-4000-8000-000000000000";

const R1 = workflowRun({
	id: "d1d1d1d1-0000-4000-8000-000000000001",
	workflow_version_id: V7.version.version_id,
	status: "running",
	started_at: new Date(Date.now() - 30_000).toISOString(),
	finished_at: null,
});

const unreadable = () =>
	HttpResponse.json(
		{
			type: "/problems/workflow-run-unreadable",
			title: "Unreadable",
			status: 409,
			detail: DETAIL,
		},
		{ status: 409 },
	);

const STEPS = runSteps([
	{ step_key: "load", status: "reused", reused_from_run_id: SOURCE },
	{ step_key: "raise-loop", status: "running", finished_at: null },
	{ step_key: "raise-loop/2", status: "running", finished_at: null },
	{ step_key: "raise-loop/2/solve", status: "infeasible" },
	{ step_key: "raise-loop/2/raise", status: "running", finished_at: null },
]);

function serve(run: () => WorkflowRun, steps: () => WorkflowRunStepPage) {
	const reads = { run: 0, steps: 0 };
	server.use(
		getListWorkflowRunsMockHandler(() => runPage(run())),
		getGetWorkflowRunMockHandler(() => {
			reads.run += 1;
			return run();
		}),
		getGetWorkflowRunGraphMockHandler(() => {
			throw unreadable();
		}),
		getListWorkflowRunNodesMockHandler(() => {
			throw unreadable();
		}),
		getListWorkflowRunStepsMockHandler(() => {
			reads.steps += 1;
			return steps();
		}),
	);
	return reads;
}

const open = (search: string) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const rowsOf = async () => {
	const grid = await screen.findByRole("grid", { name: "Steps of the run" });
	return within(grid)
		.getAllByRole("row")
		.slice(1)
		.map((row) => row.textContent);
};

beforeEach(() => {
	server.use(
		getGetWorkflowMockHandler(V7),
		getListWorkflowVersionsMockHandler({ items: [V7.version] }),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

test("says why a run cannot be shown as steps", async () => {
	// Arrange
	serve(
		() => R1,
		() => STEPS,
	);

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	expect(
		await screen.findByText("This run cannot be shown as steps."),
	).toBeVisible();
	expect(screen.getAllByText(DETAIL).length).toBeGreaterThan(0);
	expect(
		screen.getByRole("status", { name: "Viewing run d1d1d1d1" }),
	).toBeVisible();
});

test("lists the run's steps in the dock", async () => {
	// Arrange
	serve(
		() => R1,
		() => STEPS,
	);

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const output = await screen.findByRole("tabpanel", { name: "Output" });
	expect(await within(output).findByText(DETAIL)).toBeVisible();
	await waitFor(async () =>
		expect(await rowsOf()).toEqual([
			"load—Reused from run a1b2c3d4",
			expect.stringMatching(/^raise-loop—Running/),
			"solve2Infeasible",
			expect.stringMatching(/^raise2Running/),
		]),
	);
});

test("opens the run's steps when the stored workflow cannot be shown as steps either", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", null, 7, {
				unreadable_reason: "The code no longer parses.",
			}),
		),
	);
	serve(
		() => R1,
		() => STEPS,
	);

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const output = await screen.findByRole("tabpanel", { name: "Output" });
	expect(await within(output).findByText(DETAIL)).toBeVisible();
});

test("says the run's code cannot be read", async () => {
	// Arrange
	serve(
		() => R1,
		() => STEPS,
	);

	// Act
	await open(`?run=${R1.id}&tab=code`);

	// Assert
	const code = await screen.findByRole("tabpanel", { name: "Code" });
	expect(
		await within(code).findByText("The run's code cannot be read."),
	).toBeVisible();
	expect(within(code).getByText(DETAIL)).toBeVisible();
});

test("polls an unreadable live run's steps until it ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let ended = false;
	// The steps end only once a read of the run has seen it end, so the last steps come
	// from the read again that ending makes.
	let stepsEnded = false;
	const reads = serve(
		() => {
			if (!ended) return R1;
			stepsEnded = true;
			return {
				...R1,
				status: "succeeded",
				finished_at: new Date().toISOString(),
			};
		},
		() =>
			stepsEnded
				? runSteps([
						{ step_key: "load", status: "reused", reused_from_run_id: SOURCE },
						{ step_key: "raise-loop/2/solve", status: "succeeded" },
					])
				: STEPS,
	);
	await open(`?run=${R1.id}`);
	await waitFor(async () => expect(await rowsOf()).toHaveLength(4));
	const before = reads.steps;

	// Act
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

	// Assert
	expect(reads.steps).toBeGreaterThan(before);

	// Act
	ended = true;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(5_000);
	});

	// Assert
	await waitFor(async () =>
		expect(await rowsOf()).toEqual([
			"load—Reused from run a1b2c3d4",
			"solve2Succeeded · 2s",
		]),
	);
	const settled = { ...reads };
	await act(async () => {
		await vi.advanceTimersByTimeAsync(10_000);
	});
	expect(reads).toEqual(settled);
});

test("reads an unreadable run's steps again when its cancel answers it ended", async () => {
	// Arrange
	let cancelled = false;
	const ended = {
		...R1,
		status: "cancelled" as const,
		finished_at: new Date().toISOString(),
	};
	serve(
		() => (cancelled ? ended : R1),
		() =>
			cancelled
				? runSteps([
						{ step_key: "load", status: "reused", reused_from_run_id: SOURCE },
						{ step_key: "raise-loop/2/solve", status: "cancelled" },
					])
				: STEPS,
	);
	server.use(
		getCancelWorkflowRunMockHandler(() => {
			cancelled = true;
			return ended;
		}),
	);
	await open(`?run=${R1.id}`);
	await waitFor(async () => expect(await rowsOf()).toHaveLength(4));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel run" }),
	);
	await userEvent.click(
		within(await screen.findByRole("dialog", { name: "Cancel run" })).getByRole(
			"button",
			{ name: "Cancel run" },
		),
	);

	// Assert
	await waitFor(async () =>
		expect(await rowsOf()).toEqual([
			"load—Reused from run a1b2c3d4",
			expect.stringMatching(/^solve2Cancelled/),
		]),
	);
});

test("offers no Run to or Run from on an unreadable run", async () => {
	// Arrange
	serve(
		() => ({
			...R1,
			status: "succeeded",
			finished_at: new Date().toISOString(),
		}),
		() => STEPS,
	);
	await open(`?run=${R1.id}&step=solve`);
	await screen.findByText("This run cannot be shown as steps.");

	// Act
	const more = await screen.findByRole("button", { name: "More ways to run" });
	more.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	const menu = await screen.findByRole("menu");
	expect(
		within(menu)
			.getAllByRole("menuitem")
			.map((item) => item.textContent),
	).toEqual([expect.stringMatching(/^Save and run/), "Run with other inputs…"]);
	expect(screen.getByRole("button", { name: "Run" })).toBeVisible();
});
