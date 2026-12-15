import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import {
	getCancelWorkflowRunMockHandler,
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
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
	RUN_ID,
	runGraph,
	runNodes,
	runPage,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const open = () =>
	renderWithRouter({ initialLocation: "/projects/Demo/workflows/raise-gas" });

// The run as the server holds it; each read answers what it holds then.
let held: WorkflowRun;

const live = (overrides: Partial<WorkflowRun> = {}) =>
	workflowRun({
		status: "running",
		started_at: new Date(Date.now() - 72_000).toISOString(),
		finished_at: null,
		...overrides,
	});

const end = (
	status: WorkflowRunStatus,
	overrides: Partial<WorkflowRun> = {},
) => {
	held = {
		...held,
		status,
		finished_at: new Date().toISOString(),
		...overrides,
	};
};

const poll = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

const cancelButton = () => screen.findByRole("button", { name: "Cancel run" });

const dialog = () => screen.findByRole("dialog", { name: "Cancel run" });

function serveCancels(answer?: () => Response) {
	const sent: string[] = [];
	server.use(
		getCancelWorkflowRunMockHandler(({ params }) => {
			sent.push(String(params.id));
			if (answer !== undefined) throw answer();
			held = { ...held, is_cancel_requested: true };
			return held;
		}),
	);
	return sent;
}

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	held = live();
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS, 7)),
		getListWorkflowRunsMockHandler(() => runPage(held)),
		getListWorkflowRunNodesMockHandler(() =>
			runNodes(held.status, [
				{
					step_key: "load",
					status: held.status === "running" ? "running" : "succeeded",
				},
			]),
		),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

test("cancels a run after asking", async () => {
	// Arrange
	const sent = serveCancels();
	await open();

	// Act
	await userEvent.click(await cancelButton());
	const asked = await dialog();

	// Assert
	expect(asked).toHaveTextContent("raise-gas · v7");
	expect(asked).toHaveTextContent(/Running · 1m 1\ds/);
	await waitFor(() =>
		expect(
			within(asked).getByRole("button", { name: "Keep running" }),
		).toHaveFocus(),
	);
	await userEvent.click(
		within(asked).getByRole("button", { name: "Cancel run" }),
	);
	await waitFor(() => expect(sent).toEqual([RUN_ID]));
});

test("says Cancelling until the run stops", async () => {
	// Arrange
	serveCancels();
	await open();
	await userEvent.click(await cancelButton());
	await userEvent.click(
		within(await dialog()).getByRole("button", { name: "Cancel run" }),
	);

	// Act
	await waitFor(() =>
		expect(
			screen
				.getAllByRole("status")
				.some((each) => /^Cancelling · /.test(each.textContent ?? "")),
		).toBe(true),
	);
	expect(await cancelButton()).toBeDisabled();
	end("cancelled");
	await poll(1_000);

	// Assert
	expect(await screen.findByRole("button", { name: "Run" })).toBeVisible();
	expect(await screen.findByText("raise-gas: Cancelled")).toBeVisible();
});

test("disables Cancel run in a run view once the cancel is accepted", async () => {
	// Arrange
	serveCancels();
	server.use(
		getGetWorkflowRunMockHandler(() => held),
		getGetWorkflowRunGraphMockHandler(() =>
			runGraph(RAISE_GAS, { id: held.id }),
		),
	);
	await renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas?run=${held.id}`,
	});
	await screen.findByRole("status", { name: /^Viewing run/ });

	// Act
	await userEvent.click(await cancelButton());
	await userEvent.click(
		within(await dialog()).getByRole("button", { name: "Cancel run" }),
	);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(await cancelButton()).toBeDisabled();
});

test("keeps running on Keep running", async () => {
	// Arrange
	const sent = serveCancels();
	await open();
	await userEvent.click(await cancelButton());

	// Act
	await userEvent.click(
		within(await dialog()).getByRole("button", { name: "Keep running" }),
	);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(sent).toEqual([]);
});

test("closes the cancel dialog when the run ends first", async () => {
	// Arrange
	const sent = serveCancels();
	await open();
	await userEvent.click(await cancelButton());
	await dialog();

	// Act
	end("succeeded");
	await poll(1_000);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel run" })).toBeNull(),
	);
	expect(sent).toEqual([]);
});

test("shows a refused cancel", async () => {
	// Arrange
	serveCancels(() =>
		HttpResponse.json(
			{
				type: "/problems/workflow-run-not-found",
				title: "Workflow run not found",
				status: 404,
				detail: "No workflow run has this id.",
			},
			{ status: 404 },
		),
	);
	await open();
	await userEvent.click(await cancelButton());

	// Act
	await userEvent.click(
		within(await dialog()).getByRole("button", { name: "Cancel run" }),
	);

	// Assert
	expect(await screen.findByText("Could not cancel the run")).toBeVisible();
	expect(screen.getByText("No workflow run has this id.")).toBeVisible();
});

test("says why a run failed before any step", async () => {
	// Arrange
	await open();
	await cancelButton();

	// Act
	end("failed", { note: "The network Demo/short-of-supply was not found." });
	await poll(1_000);

	// Assert
	expect(await screen.findByText("raise-gas: Failed")).toBeVisible();
	expect(
		screen.getByText("The network Demo/short-of-supply was not found."),
	).toBeVisible();
});

test("announces an ended run once", async () => {
	// Arrange
	const { queryClient } = await open();
	await cancelButton();

	// Act
	end("succeeded");
	await poll(1_000);
	await screen.findByText("raise-gas: Succeeded");
	await act(async () => {
		await queryClient.refetchQueries();
		await queryClient.refetchQueries();
	});
	await poll(1_000);

	// Assert
	expect(screen.getAllByText("raise-gas: Succeeded")).toHaveLength(1);
});

test("closes the cancel dialog when another run takes the ended one's place", async () => {
	// Arrange
	const sent = serveCancels();
	await open();
	await userEvent.click(await cancelButton());
	await dialog();

	// Act
	held = live({ id: "7c1e9b20-4d3a-4f6e-8b2c-9a0d1e2f3a4b" });
	await poll(5_000);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel run" })).toBeNull(),
	);
	expect(sent).toEqual([]);
	expect(await cancelButton()).toBeEnabled();
});

test("keeps the next run's dialog open when the last run's cancel answers late", async () => {
	// Arrange
	let release = () => {};
	const late = new Promise<void>((resolve) => {
		release = resolve;
	});
	let isAnswered = false;
	const first = held;
	server.use(
		getCancelWorkflowRunMockHandler(async () => {
			await late;
			isAnswered = true;
			return { ...first, is_cancel_requested: true };
		}),
	);
	await open();
	await userEvent.click(await cancelButton());
	await userEvent.click(
		within(await dialog()).getByRole("button", { name: "Cancel run" }),
	);
	held = live({ id: "7c1e9b20-4d3a-4f6e-8b2c-9a0d1e2f3a4b" });
	await poll(5_000);
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel run" })).toBeNull(),
	);

	// Act
	await userEvent.click(await cancelButton());
	const next = await dialog();
	release();
	await waitFor(() => expect(isAnswered).toBe(true));
	await poll(1_000);

	// Assert
	expect(screen.getByRole("dialog", { name: "Cancel run" })).toBe(next);
	expect(
		within(next).getByRole("button", { name: "Cancel run" }),
	).toBeEnabled();
});
