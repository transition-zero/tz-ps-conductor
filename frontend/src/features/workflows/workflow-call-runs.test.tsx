import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import {
	getCreateWorkflowRunMockHandler,
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getGetWorkflowRunStepPreviewMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import { setParameterDefault } from "@/features/workflows/functions";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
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
	ADD_GAS,
	pressOpen,
	RUN_ID,
	runGraph,
	runNodes,
	runPage,
	runPasses,
	runSteps,
	stepPreview,
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	workflowRun,
} from "@/test/workflows";

// A default for base, so a run to a step starts without asking for the inputs.
const FORM: WorkflowForm = {
	...TOP_UP_GAS,
	variables: [
		{
			name: "base",
			type: "NetworkRef",
			framework: "pypsa",
			default: { project: "Demo", name: "short-of-supply" },
		},
	],
};

const V7 = storedWorkflow("top-up-gas", FORM, 7);

const RUN = workflowRun({
	name: "top-up-gas",
	workflow_version_id: V7.version.version_id,
	status: "failed",
});

const NODES: WorkflowRunNodes = {
	...runNodes("failed", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "head-start", status: "succeeded" },
		{ step_key: "head-start/add-gas-change", status: "succeeded" },
		{ step_key: "top-up-loop", status: "failed" },
		{ step_key: "top-up-loop/1/top-up-solve", status: "infeasible" },
		{ step_key: "top-up-loop/1/top-up", status: "succeeded" },
		{ step_key: "top-up-loop/1/top-up/add-gas-change", status: "succeeded" },
		{ step_key: "top-up-loop/2/top-up-solve", status: "infeasible" },
		{ step_key: "top-up-loop/2/top-up", status: "failed" },
		{
			step_key: "top-up-loop/2/top-up/add-gas-change",
			status: "failed",
			detail: "No such carrier",
		},
	]),
	passes: runPasses("top-up-loop", ["infeasible", "failed"]),
};

let requested: string[];

function serveRun(nodes: WorkflowRunNodes = NODES, run: WorkflowRun = RUN) {
	server.use(
		getListWorkflowRunsMockHandler(() =>
			runPage({ ...run, status: nodes.status }),
		),
		getListWorkflowRunNodesMockHandler(() => nodes),
		getListWorkflowRunStepsMockHandler(runSteps([])),
		getGetWorkflowRunStepPreviewMockHandler(({ request }) => {
			const key = new URL(request.url).searchParams.get("step") ?? "";
			requested.push(key);
			return stepPreview(key, {
				value: { added: key.startsWith("head-start") ? 10 : 20 },
			});
		}),
	);
}

function answerStarts() {
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push(await request.json());
			return workflowRun({
				id: "7c1e9b20-4d3a-4f6e-8b2c-9a0d1e2f3a4b",
				name: "top-up-gas",
				status: "running",
				finished_at: null,
			});
		}),
	);
	return sent;
}

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/top-up-gas${search}`,
	});

const call = (name: RegExp) => screen.findByRole("treeitem", { name });

const unfold = async (id: string) =>
	userEvent.click(await screen.findByRole("button", { name: `Unfold ${id}` }));

const card = (id: string) =>
	screen.findByRole("region", { name: `Output of ${id}` });

const pane = () => screen.getByRole("tabpanel", { name: "Output" });

const moreWays = () =>
	screen.findByRole("button", { name: "More ways to run" });

const selected = (router: Awaited<ReturnType<typeof open>>["router"]) =>
	(router.state.location.search as { step?: string }).step;

beforeEach(() => {
	requested = [];
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	server.use(
		getGetWorkflowMockHandler(V7),
		getListWorkflowVersionsMockHandler({ items: [V7.version] }),
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

test("shows the status of each use of a function's step", async () => {
	// Arrange
	serveRun();
	await open();

	// Act
	await unfold("head-start");
	await unfold("top-up");

	// Assert
	const head = await call(/^add-gas head-start, Succeeded/);
	const top = await call(/^add-gas top-up, Failed/);
	expect(
		within(head).getByRole("treeitem", {
			name: /^Change step add-gas-change, Succeeded/,
		}),
	).toBeVisible();
	expect(
		within(top).getByRole("treeitem", {
			name: /^Change step add-gas-change, Failed · No such carrier/,
		}),
	).toBeVisible();
});

test("shows a call's output under it", async () => {
	// Arrange
	serveRun();

	// Act
	await open();
	const output = await card("head-start");

	// Assert
	expect(requested).toContain("head-start");
	expect(within(output).getByText("head-start")).toHaveClass("font-mono");
	expect(within(output).getByText("added")).toBeVisible();
	expect(within(output).getByText("10")).toBeVisible();
});

test("shows the output of a not-converged call", async () => {
	// Arrange
	serveRun({
		...runNodes("succeeded", [
			{ step_key: "load", status: "succeeded" },
			{
				step_key: "head-start",
				status: "not_converged",
				detail: "The loop ran out of passes.",
			},
			{ step_key: "head-start/add-gas-change", status: "succeeded" },
		]),
	});

	// Act
	await open("?tab=output&step=head-start");

	// Assert
	expect(await within(pane()).findByText("added")).toBeVisible();
	expect(within(pane()).getByText("add-gas")).toBeVisible();
	expect(within(pane()).getByText("The loop ran out of passes.")).toBeVisible();
	expect(requested).toContain("head-start");
});

test.each([
	["stops the run", "stop", false],
	["lets the run go on", "continue", true],
] as const)(
	"a call whose function's loop that %s at its pass limit",
	async (_, onLimit, hasOutput) => {
		// Arrange
		const [change] = ADD_GAS.steps;
		if (change === undefined) throw new Error("add-gas has no step");
		const form: WorkflowForm = {
			...FORM,
			functions: [
				{
					...ADD_GAS,
					steps: [
						{
							kind: "loop_until",
							id: "gas-loop",
							max_passes: 3,
							on_limit: onLimit,
							body: [change],
						},
					],
				},
			],
		};
		const stored = storedWorkflow("top-up-gas", form, 7);
		server.use(
			getGetWorkflowMockHandler(stored),
			getListWorkflowVersionsMockHandler({ items: [stored.version] }),
		);
		serveRun(
			{
				...runNodes("not_converged", [
					{ step_key: "load", status: "succeeded" },
					{ step_key: "head-start", status: "not_converged" },
					{ step_key: "head-start/gas-loop", status: "not_converged" },
				]),
			},
			{ ...RUN, workflow_version_id: stored.version.version_id },
		);

		// Act
		await open("?tab=output&step=head-start");

		// Assert
		if (hasOutput)
			expect(await within(pane()).findByText("added")).toBeVisible();
		else
			expect(
				await within(pane()).findByText("add-gas has no output in this run."),
			).toBeVisible();
		expect(requested.includes("head-start")).toBe(hasOutput);
	},
);

test.each([
	["stop", "continue", false],
	["continue", "stop", true],
] as const)(
	"keeps a call's output as the run left it when its function's loop is edited from %s to %s",
	async (ran, edited, hasOutput) => {
		// Arrange
		const [change] = ADD_GAS.steps;
		if (change === undefined) throw new Error("add-gas has no step");
		const withLimit = (onLimit: "stop" | "continue"): WorkflowForm => ({
			...FORM,
			functions: [
				{
					...ADD_GAS,
					steps: [
						{
							kind: "loop_until",
							id: "gas-loop",
							max_passes: 3,
							on_limit: onLimit,
							body: [change],
						},
					],
				},
			],
		});
		const stored = storedWorkflow("top-up-gas", withLimit(ran), 7);
		server.use(
			getGetWorkflowMockHandler(stored),
			getListWorkflowVersionsMockHandler({ items: [stored.version] }),
		);
		serveRun(
			runNodes("not_converged", [
				{ step_key: "load", status: "succeeded" },
				{ step_key: "head-start", status: "not_converged" },
				{ step_key: "head-start/gas-loop", status: "not_converged" },
			]),
			{ ...RUN, workflow_version_id: stored.version.version_id },
		);
		await open("?tab=output&step=head-start");
		if (hasOutput)
			expect(await within(pane()).findByText("added")).toBeVisible();
		else
			expect(
				await within(pane()).findByText("add-gas has no output in this run."),
			).toBeVisible();

		// Act
		act(() =>
			useWorkflowDrafts
				.getState()
				.edit("Demo", "top-up-gas", "stored", () => withLimit(edited), {
					base: {
						form: withLimit(ran),
						baseVersionId: stored.version.version_id,
					},
				}),
		);

		// Assert
		await waitFor(() =>
			expect(useWorkflowDrafts.getState().drafts).not.toEqual({}),
		);
		if (hasOutput)
			expect(await within(pane()).findByText("added")).toBeVisible();
		else
			expect(
				await within(pane()).findByText("add-gas has no output in this run."),
			).toBeVisible();
		expect(requested.includes("head-start")).toBe(hasOutput);
	},
);

test("runs to a step inside a call", async () => {
	// Arrange
	serveRun();
	const sent = answerStarts();
	await open("?step=head-start/add-gas-change");

	// Act
	await pressOpen(await moreWays());
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: /^Run to head-start › add-gas-change/,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([{ up_to: "head-start/add-gas-change" }]),
	);
});

test("runs from a step inside the second use", async () => {
	// Arrange
	serveRun();
	const sent = answerStarts();
	await open("?step=top-up/add-gas-change");
	await call(/^add-gas top-up, Failed/);

	// Act
	await pressOpen(await moreWays());
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: /^Run from top-up-loop\/2\/top-up › add-gas-change/,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			{
				from_run_id: RUN_ID,
				from_step_key: "top-up-loop/2/top-up/add-gas-change",
			},
		]),
	);
});

test("follows a live run into a call", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let nodes = runNodes("running", [{ step_key: "load", status: "running" }]);
	server.use(
		getListWorkflowRunsMockHandler(() =>
			runPage({ ...RUN, status: "running", finished_at: null }),
		),
		getListWorkflowRunNodesMockHandler(() => nodes),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router } = await open();
	await expect.poll(() => selected(router)).toBe("load");

	// Act
	nodes = runNodes("running", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "head-start", status: "succeeded" },
		{ step_key: "head-start/add-gas-change", status: "succeeded" },
		{ step_key: "top-up-loop", status: "running" },
		{ step_key: "top-up-loop/1/top-up-solve", status: "infeasible" },
		{ step_key: "top-up-loop/1/top-up", status: "running" },
		{ step_key: "top-up-loop/1/top-up/add-gas-change", status: "running" },
	]);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

	// Assert
	await expect.poll(() => selected(router)).toBe("top-up/add-gas-change");
	const top = await call(/^add-gas top-up, Running/);
	expect(top).toHaveAttribute("aria-expanded", "true");
	expect(
		within(top).getByRole("treeitem", { name: /^Change step add-gas-change/ }),
	).toHaveAttribute("aria-selected", "true");
});

test("stops following a live run once a function is selected", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let nodes = runNodes("running", [{ step_key: "load", status: "running" }]);
	server.use(
		getListWorkflowRunsMockHandler(() =>
			runPage({ ...RUN, status: "running", finished_at: null }),
		),
		getListWorkflowRunNodesMockHandler(() => nodes),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router } = await open();
	await expect.poll(() => selected(router)).toBe("load");

	// Act
	await userEvent.click(
		within(await screen.findByRole("group", { name: "Functions" })).getByRole(
			"button",
			{ name: "add-gas 2 uses" },
		),
	);
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("function", "add-gas"),
	);
	nodes = runNodes("running", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "head-start", status: "running" },
		{ step_key: "head-start/add-gas-change", status: "running" },
	]);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

	// Assert
	expect(router.state.location.search).toHaveProperty("function", "add-gas");
	expect(selected(router)).toBeUndefined();
});

test("marks each call of an edited function out of date", async () => {
	// Arrange
	serveRun(
		runNodes("succeeded", [
			{ step_key: "load", status: "succeeded" },
			{ step_key: "head-start", status: "succeeded" },
			{ step_key: "head-start/add-gas-change", status: "succeeded" },
			{ step_key: "top-up-loop", status: "succeeded" },
			{ step_key: "top-up-loop/1/top-up-solve", status: "succeeded" },
			{ step_key: "top-up-loop/1/top-up", status: "succeeded" },
			{ step_key: "top-up-loop/1/top-up/add-gas-change", status: "succeeded" },
		]),
	);
	await open("?tab=output&step=top-up/add-gas-change");
	await card("head-start");

	// Act
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit(
				"Demo",
				"top-up-gas",
				"stored",
				(form) => setParameterDefault(form, "add-gas", "mw", 30),
				{ base: { form: FORM, baseVersionId: V7.version.version_id } },
			),
	);

	// Assert
	expect(
		await within(await card("head-start")).findByText(
			"before your edit to head-start",
		),
	).toBeVisible();
	expect(
		within(await card("top-up")).getByText("before your edit to head-start"),
	).toBeVisible();
	expect(
		await within(pane()).findByText("Before your edit to head-start"),
	).toBeVisible();
});

test("labels a call's steps in the graph-unreadable list", async () => {
	// Arrange
	const unreadable = () =>
		HttpResponse.json(
			{
				type: "/problems/workflow-run-unreadable",
				title: "Unreadable",
				status: 409,
				detail: "No installed package announces the step module.",
			},
			{ status: 409 },
		);
	server.use(
		getListWorkflowRunsMockHandler(runPage(RUN)),
		getGetWorkflowRunMockHandler(RUN),
		getGetWorkflowRunGraphMockHandler(() => {
			throw unreadable();
		}),
		getListWorkflowRunNodesMockHandler(() => {
			throw unreadable();
		}),
		getListWorkflowRunStepsMockHandler(
			runSteps([
				{ step_key: "head-start" },
				{ step_key: "head-start/add-gas-change" },
				{ step_key: "top-up-loop/1/top-up/add-gas-change" },
			]),
		),
	);

	// Act
	await open(`?run=${RUN.id}`);

	// Assert
	const grid = await screen.findByRole("grid", { name: "Steps of the run" });
	await waitFor(() =>
		expect(
			within(grid)
				.getAllByRole("row")
				.slice(1)
				.map((row) => row.querySelector(".font-mono")?.textContent),
		).toEqual([
			"head-start",
			"head-start › add-gas-change",
			"top-up › add-gas-change",
		]),
	);
});

test("views a run of a workflow with functions read-only", async () => {
	// Arrange
	serveRun();
	server.use(
		getGetWorkflowRunMockHandler(RUN),
		getGetWorkflowRunGraphMockHandler(runGraph(FORM, { id: RUN.id })),
	);

	// Act
	await open(`?run=${RUN.id}`);
	await unfold("top-up");

	// Assert
	const top = await call(/^add-gas top-up, Failed/);
	expect(
		within(top).getByRole("treeitem", {
			name: /^Change step add-gas-change, Failed/,
		}),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
	expect(await card("head-start")).toBeVisible();
});
