import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import {
	getCreateWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { act, renderWithRouter, screen, userEvent } from "@/test/render";
import { server } from "@/test/server";
import {
	RAISE_GAS,
	runNodes,
	runPage,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const KEYS = ["load", "raise-loop/1/solve", "raise-loop/1/raise", "save"];

// The run's nodes with `running` at the one named, those before it succeeded.
const runningAt = (running: string | undefined): WorkflowRunNodes =>
	runNodes(
		"running",
		KEYS.map((step_key, index) => ({
			step_key,
			status:
				running === undefined
					? index === 0
						? "succeeded"
						: "not_started"
					: step_key === running
						? "running"
						: index < KEYS.indexOf(running)
							? "succeeded"
							: "not_started",
		})),
	);

let nodes: WorkflowRunNodes;
let runId: string;

const poll = () =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

const open = () =>
	renderWithRouter({ initialLocation: "/projects/Demo/workflows/raise-gas" });

const selected = (router: Awaited<ReturnType<typeof open>>["router"]) =>
	(router.state.location.search as { step?: string }).step;

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	nodes = runningAt("load");
	runId = "3f9a2c71-5b1e-4c3d-9a0f-2b7e8c1d4a6f";
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS, 7)),
		getListWorkflowRunsMockHandler(() =>
			runPage(
				workflowRun({
					id: runId,
					status: nodes.status,
					finished_at:
						nodes.status === "running" ? null : "2026-12-12T10:01:00Z",
				}),
			),
		),
		getListWorkflowRunNodesMockHandler(() => nodes),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

test("selects the running step as the run moves", async () => {
	// Arrange
	const { router } = await open();
	await expect.poll(() => selected(router)).toBe("load");
	const entries = router.history.length;

	// Act
	nodes = runningAt("raise-loop/1/solve");
	await poll();
	await expect.poll(() => selected(router)).toBe("solve");
	nodes = runningAt("raise-loop/1/raise");
	await poll();

	// Assert
	await expect.poll(() => selected(router)).toBe("raise");
	expect(router.history.length).toBe(entries);
});

test("unfolds a folded loop to show the running step", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);
	expect(
		screen.queryByRole("treeitem", { name: /^Solve step solve/ }),
	).toBeNull();

	// Act
	nodes = runningAt("raise-loop/1/solve");
	await poll();

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: /^Solve step solve/ }),
	).toBeVisible();
});

test("stops following once a step is selected", async () => {
	// Arrange
	const { router } = await open();
	await expect.poll(() => selected(router)).toBe("load");

	// Act
	await userEvent.click(
		await screen.findByRole("treeitem", { name: /^Save step save/ }),
	);
	await expect.poll(() => selected(router)).toBe("save");
	nodes = runningAt("raise-loop/1/solve");
	await poll();
	await poll();

	// Assert
	expect(selected(router)).toBe("save");
});

test("follows again with the next run", async () => {
	// Arrange
	const { router } = await open();
	await expect.poll(() => selected(router)).toBe("load");
	await userEvent.click(
		await screen.findByRole("treeitem", { name: /^Save step save/ }),
	);
	nodes = { ...runningAt("save"), status: "succeeded" };
	await poll();
	await screen.findByRole("button", { name: "Run" });

	server.use(
		getCreateWorkflowRunMockHandler(() => {
			runId = "7c1e9b20-4d3a-4f6e-8b2c-9a0d1e2f3a4b";
			nodes = runningAt("raise-loop/1/solve");
			return workflowRun({ id: runId, status: "running", finished_at: null });
		}),
	);

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));

	// Assert
	await expect.poll(() => selected(router)).toBe("solve");
});

test("follows on past a running step the draft has deleted", async () => {
	// Arrange
	const { router } = await open();
	await expect.poll(() => selected(router)).toBe("load");
	nodes = runningAt("raise-loop/1/solve");
	await poll();
	await expect.poll(() => selected(router)).toBe("solve");
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => ({
				...form,
				steps: form.steps.map((node) =>
					node.kind === "loop_until"
						? {
								...node,
								body: node.body.filter(
									(each) => each.kind !== "step" || each.id !== "raise",
								),
							}
						: node,
				),
			}),
			{ base: { form: RAISE_GAS, baseVersionId: "raise-gas-v7" } },
		),
	);

	// Act
	nodes = runningAt("raise-loop/1/raise");
	await poll();
	await poll();
	expect(selected(router)).toBe("solve");
	nodes = runningAt("save");
	await poll();

	// Assert
	await expect.poll(() => selected(router)).toBe("save");
});

test("selects the last step with an output when none runs", async () => {
	// Arrange
	nodes = runNodes("running", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "raise-loop/1/solve", status: "infeasible" },
		{ step_key: "raise-loop/1/raise", status: "not_started" },
		{ step_key: "save", status: "not_started" },
	]);

	// Act
	const { router } = await open();

	// Assert
	await expect.poll(() => selected(router)).toBe("solve");
});
