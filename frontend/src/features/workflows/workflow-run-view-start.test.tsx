import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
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
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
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
	runGraph,
	runNodes,
	runPage,
	runPasses,
	runSteps,
	stepPreview,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);
const V8 = storedWorkflow("raise-gas", RAISE_GAS, 8);

const R1 = workflowRun({
	id: "d1d1d1d1-0000-4000-8000-000000000001",
	workflow_version_id: V7.version.version_id,
	status: "stopped",
	note: "after 'raise-loop/10'",
});

const NEW_RUN = workflowRun({
	id: "e5e5e5e5-0000-4000-8000-000000000005",
	status: "running",
	started_at: new Date().toISOString(),
	finished_at: null,
});

const PASSES = 10;

const R1_NODES: WorkflowRunNodes = {
	...runNodes("stopped", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "raise-loop", status: "succeeded" },
		...Array.from({ length: PASSES }, (_, index) => [
			{
				step_key: `raise-loop/${index + 1}/solve`,
				status: "infeasible" as const,
			},
			...(index + 1 < PASSES
				? [
						{
							step_key: `raise-loop/${index + 1}/raise`,
							status: "succeeded" as const,
						},
					]
				: []),
		]).flat(),
		{ step_key: "save", status: "not_started" },
	]),
	passes: runPasses(
		"raise-loop",
		Array.from({ length: PASSES }, () => "infeasible" as const),
	),
};

type Sent = { body: WorkflowRunCreate; ifMatch: string | null };

function serveRuns(viewed: WorkflowRun = R1) {
	const listed: WorkflowRun[] = [viewed];
	server.use(
		getListWorkflowRunsMockHandler(() => runPage(...listed)),
		getGetWorkflowRunMockHandler(({ params }) => {
			const found = listed.find((run) => run.id === params.id);
			if (found === undefined) throw new Error(`No run ${params.id}`);
			return found;
		}),
		getGetWorkflowRunGraphMockHandler(({ params }) =>
			runGraph(RAISE_GAS, { id: params.id }),
		),
		getListWorkflowRunNodesMockHandler(({ params }) =>
			params.id === NEW_RUN.id
				? runNodes("running", [{ step_key: "load", status: "running" }])
				: viewed.status === "running"
					? runNodes("running", [{ step_key: "load", status: "running" }])
					: R1_NODES,
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
		getGetWorkflowRunStepPreviewMockHandler(({ request }) =>
			stepPreview(new URL(request.url).searchParams.get("step") ?? ""),
		),
	);
	const sent: Sent[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push({
				body: await request.json(),
				ifMatch: request.headers.get("If-Match"),
			});
			listed.unshift(NEW_RUN);
			return NEW_RUN;
		}),
	);
	return sent;
}

function answerSaves() {
	const saved: WorkflowForm[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			saved.push(body.workflow);
			const next = storedWorkflow("raise-gas", body.workflow, 8);
			server.use(getGetWorkflowMockHandler(next));
			return next;
		}),
	);
	return saved;
}

const editStored = (change: (form: WorkflowForm) => WorkflowForm) =>
	act(() =>
		useWorkflowDrafts.getState().edit("Demo", "raise-gas", "stored", change, {
			base: { form: RAISE_GAS, baseVersionId: V7.version.version_id },
		}),
	);

const priced = (price: number) => (form: WorkflowForm) => ({
	...form,
	variables: form.variables.map((variable) =>
		variable.name === "gas_price" ? { ...variable, default: price } : variable,
	),
});

const open = (search: string) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const toolbarOf = async (name: RegExp) =>
	within(await screen.findByRole("treeitem", { name }));

const banner = () => screen.queryByRole("status", { name: /^Viewing/ });

const gate = () => {
	let resolve = () => {};
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};

beforeEach(() => {
	server.use(
		getGetWorkflowMockHandler(V7),
		getListWorkflowVersionsMockHandler({ items: [V7.version] }),
	);
});

test("runs from a step of the viewed run", async () => {
	// Arrange
	const sent = serveRuns();
	await open(`?run=${R1.id}`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);

	// Act
	await userEvent.click(
		await solve.findByRole("button", { name: "Run from here" }),
	);

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			{
				body: { from_run_id: R1.id, from_step_key: "raise-loop/10/solve" },
				ifMatch: '"raise-gas-v7"',
			},
		]),
	);
});

test("runs from the selected step from the bar", async () => {
	// Arrange
	const sent = serveRuns();
	await open(`?run=${R1.id}&step=solve`);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Run from solve" }),
	);

	// Assert
	await waitFor(() =>
		expect(sent.map(({ body }) => body)).toEqual([
			{ from_run_id: R1.id, from_step_key: "raise-loop/10/solve" },
		]),
	);
});

test("offers no run actions in a viewed run until the workflow's runs are read", async () => {
	// Arrange
	serveRuns();
	const runs = gate();
	server.use(
		getListWorkflowRunsMockHandler(async () => {
			await runs.promise;
			return runPage(R1);
		}),
	);

	// Act
	await open(`?run=${R1.id}&step=solve`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Run from solve" }),
	).toBeDisabled();
	expect(solve.getByRole("button", { name: "Run from here" })).toBeDisabled();
	expect(solve.getByRole("button", { name: "Run to here" })).toBeDisabled();
	runs.resolve();
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Run from solve" }),
		).toBeEnabled(),
	);
});

test("keeps run actions off in a viewed run while the workflow's runs failed to read, until Try again reads them", async () => {
	// Arrange
	serveRuns();
	let isFailing = true;
	server.use(
		getListWorkflowRunsMockHandler(() => {
			if (isFailing)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				);
			return runPage(R1);
		}),
	);
	await open(`?run=${R1.id}&step=solve&tab=runs`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);
	const tab = await screen.findByRole("tabpanel", { name: "Runs" });
	await within(tab).findByText("Could not load the runs. Try again.");

	// Assert
	expect(screen.getByRole("button", { name: "Run from solve" })).toBeDisabled();
	expect(solve.getByRole("button", { name: "Run from here" })).toBeDisabled();

	// Act
	isFailing = false;
	await userEvent.click(within(tab).getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Run from solve" }),
		).toBeEnabled(),
	);
});

test("offers no Run from over a viewed run that was not made from a saved version", async () => {
	// Arrange
	serveRuns({ ...R1, workflow_version_id: null });
	await open(`?run=${R1.id}&step=solve&tab=runs`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);
	const reason =
		"This run was not made from a saved version, so it cannot be run from.";

	// Assert
	expect(await screen.findByRole("button", { name: "Run" })).toBeEnabled();
	const fromHere = solve.getByRole("button", { name: "Run from here" });
	expect(fromHere).toHaveAttribute("aria-disabled", "true");
	const listed = await screen.findAllByRole("button", {
		name: /^Run from (?!here)/,
	});
	expect(listed).toHaveLength(1);
	expect(listed[0]).toHaveAttribute("aria-disabled", "true");

	// Act
	await userEvent.hover(fromHere);

	// Assert
	expect(await screen.findByText(reason)).toBeVisible();
});

test("reads Run on the bar with no step selected in a viewed run", async () => {
	// Arrange
	serveRuns();

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	expect(await screen.findByRole("button", { name: "Run" })).toBeEnabled();
});

test("runs to a step from the viewed run's toolbar", async () => {
	// Arrange
	const sent = serveRuns();
	await open(`?run=${R1.id}`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);

	// Act
	await userEvent.click(
		await solve.findByRole("button", { name: "Run to here" }),
	);

	// Assert
	await waitFor(() =>
		expect(sent.map(({ body }) => body)).toEqual([
			{ up_to: "raise-loop/10/solve" },
		]),
	);
});

test("offers no ⋯ menu on a viewed run's step", async () => {
	// Arrange
	serveRuns();
	await open(`?run=${R1.id}`);

	// Act
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);

	// Assert
	expect(
		await solve.findByRole("button", { name: "Run from here" }),
	).toBeVisible();
	expect(solve.queryByRole("button", { name: /^More for/ })).toBeNull();
});

test("saves the draft's edits before running from a viewed run", async () => {
	// Arrange
	const saved = answerSaves();
	const sent = serveRuns();
	editStored(priced(50));
	editStored(priced(55));
	const { router } = await open(`?run=${R1.id}`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);

	// Act
	await userEvent.click(
		await solve.findByRole("button", { name: "Run from here" }),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(saved).toHaveLength(1);
	expect(sent[0]).toEqual({
		body: { from_run_id: R1.id, from_step_key: "raise-loop/10/solve" },
		ifMatch: '"raise-gas-v8"',
	});
	await waitFor(() => expect(banner()).toBeNull());
	expect(router.state.location.search).not.toHaveProperty("run");
	expect(
		await screen.findByRole("treeitem", { name: /^Load step load, Running/ }),
	).toBeVisible();
	expect(screen.queryByText(/^Unsaved/)).toBeNull();
});

test("says why nothing ran when a newer version refuses the save in a run view", async () => {
	// Arrange
	const sent = serveRuns();
	server.use(
		getSaveWorkflowMockHandler(() => {
			server.use(getGetWorkflowMockHandler(V8));
			throw HttpResponse.json(
				{
					type: "/problems/version-mismatch",
					title: "Precondition failed",
					status: 412,
				},
				{ status: 412 },
			);
		}),
	);
	editStored(priced(50));
	await open(`?run=${R1.id}`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);

	// Act
	await userEvent.click(
		await solve.findByRole("button", { name: "Run from here" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"This workflow changed since you opened it. Go back to editing to choose what to do with your changes.",
		),
	).toBeVisible();
	expect(sent).toEqual([]);
});

test("stays on the run shown now when a Run from is answered late", async () => {
	// Arrange
	const R0 = { ...R1, id: "c0c0c0c0-0000-4000-8000-000000000000" };
	const sent = serveRuns();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetWorkflowRunMockHandler(({ params }) =>
			params.id === R0.id ? R0 : R1,
		),
		getCreateWorkflowRunMockHandler(async () => {
			sent.push({ body: {}, ifMatch: null });
			await held;
			return NEW_RUN;
		}),
	);
	const { router } = await open(`?run=${R1.id}`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);
	await userEvent.click(
		await solve.findByRole("button", { name: "Run from here" }),
	);
	await waitFor(() => expect(sent).toHaveLength(1));
	await act(async () => {
		await router.navigate({
			to: ".",
			search: (prev: Record<string, unknown>) => ({ ...prev, run: R0.id }),
		});
	});

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Run from here" })).toBeNull(),
	);
	expect(router.state.location.search).toMatchObject({ run: R0.id });
	expect(banner()).toHaveAccessibleName("Viewing run c0c0c0c0");
});

test("leaves a navigation in flight alone when a Run from is answered late", async () => {
	// Arrange
	const sent = serveRuns();
	const start = gate();
	const networks = gate();
	server.use(
		getCreateWorkflowRunMockHandler(async () => {
			sent.push({ body: {}, ifMatch: null });
			await start.promise;
			return NEW_RUN;
		}),
		getListNetworksMockHandler(async () => {
			await networks.promise;
			return { items: [], total: 0, limit: 50, offset: 0 };
		}),
	);
	const { router, queryClient } = await open(`?run=${R1.id}`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);
	await userEvent.click(
		await solve.findByRole("button", { name: "Run from here" }),
	);
	await waitFor(() => expect(sent).toHaveLength(1));
	let leaving: Promise<void> = Promise.resolve();
	act(() => {
		leaving = router.navigate({
			to: "/projects/$project",
			params: { project: "Demo" },
		});
	});
	await waitFor(() => expect(router.state.status).toBe("pending"));

	// Act
	start.resolve();
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));
	networks.resolve();
	await act(async () => {
		await leaving;
	});

	// Assert
	await waitFor(() => expect(router.state.status).toBe("idle"));
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("says a Run from's refused inputs, not asking for them, once its run is no longer shown", async () => {
	// Arrange
	const R0 = { ...R1, id: "c0c0c0c0-0000-4000-8000-000000000000" };
	const sent = serveRuns();
	const answer = gate();
	server.use(
		getGetWorkflowRunMockHandler(({ params }) =>
			params.id === R0.id ? R0 : R1,
		),
		getCreateWorkflowRunMockHandler(async () => {
			sent.push({ body: {}, ifMatch: null });
			await answer.promise;
			throw HttpResponse.json(
				{
					type: "/problems/invalid-workflow-values",
					title: "Invalid workflow values",
					status: 422,
					detail: "the run values hold 1 problem",
					errors: [{ location: "body.values.rate", message: "Required." }],
				},
				{ status: 422 },
			);
		}),
	);
	const { router } = await open(`?run=${R1.id}`);
	const solve = await toolbarOf(/^Solve step solve, Infeasible/);
	await userEvent.click(
		await solve.findByRole("button", { name: "Run from here" }),
	);
	await waitFor(() => expect(sent).toHaveLength(1));
	await act(async () => {
		await router.navigate({
			to: ".",
			search: (prev: Record<string, unknown>) => ({ ...prev, run: R0.id }),
		});
	});

	// Act
	answer.resolve();

	// Assert
	expect(
		await screen.findByText("the run values hold 1 problem"),
	).toBeVisible();
	expect(screen.getByText("Could not start the run")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Run raise-gas" })).toBeNull();
	expect(router.state.location.search).toMatchObject({ run: R0.id });
});

test("asks for inputs over the draft's form", async () => {
	// Arrange
	serveRuns();
	editStored((form) => ({
		...form,
		variables: [{ name: "rate", type: "float" }, ...form.variables],
	}));
	await open(`?run=${R1.id}`);
	await toolbarOf(/^Solve step solve, Infeasible/);

	// Act
	const more = await screen.findByRole("button", { name: "More ways to run" });
	more.focus();
	await userEvent.keyboard("{Enter}");
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Run with other inputs…" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", { name: "Run raise-gas" });
	expect(within(dialog).getByLabelText("rate")).toBeVisible();
});

test("offers no run actions from a viewed live run", async () => {
	// Arrange
	serveRuns({ ...R1, status: "running", finished_at: null });

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const load = await toolbarOf(/^Load step load, Running/);
	expect(screen.getByRole("button", { name: "Cancel run" })).toBeVisible();
	expect(load.queryByRole("button", { name: "Run from here" })).toBeNull();
	expect(load.queryByRole("button", { name: "Run to here" })).toBeNull();
	expect(screen.queryByRole("button", { name: /^Run/ })).toBeNull();
});

test("names the viewed run in the Output tab's badge", async () => {
	// Arrange
	serveRuns();
	const { router } = await open(`?run=${R1.id}&step=solve`);
	const output = await screen.findByRole("tabpanel", { name: "Output" });

	// Assert
	expect(
		await within(output).findByText("Infeasible · pass 10 of run d1d1d1d1"),
	).toBeVisible();

	// Act
	await act(async () => {
		await router.navigate({
			to: ".",
			search: (prev: Record<string, unknown>) => ({ ...prev, step: "load" }),
		});
	});

	// Assert
	expect(
		await within(output).findByText("Succeeded · run d1d1d1d1"),
	).toBeVisible();
});
