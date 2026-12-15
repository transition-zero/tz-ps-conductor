import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunGraph } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraph";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import type { WorkflowRunStepPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunStepPage";
import {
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
	EMPTY_WORKFLOW,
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

const V6 = storedWorkflow("raise-gas", RAISE_GAS, 6);
const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const R1_FORM: WorkflowForm = {
	...RAISE_GAS,
	steps: RAISE_GAS.steps.map((node) =>
		node.kind === "loop_until"
			? {
					...node,
					body: node.body.filter(
						(each) => each.kind !== "step" || each.id !== "raise",
					),
				}
			: node,
	),
};

const R1_CODE = "# raise_gas.py as run r1\ndef raise_gas(): ...\n";

const TWO_HOURS_AGO = Date.now() - 2 * 60 * 60_000;

const R1 = workflowRun({
	id: "a1a1a1a1-0000-4000-8000-000000000001",
	workflow_version_id: V6.version.version_id,
	status: "succeeded",
	submitted_at: new Date(TWO_HOURS_AGO - 1_000).toISOString(),
	started_at: new Date(TWO_HOURS_AGO).toISOString(),
	finished_at: new Date(TWO_HOURS_AGO + 121_000).toISOString(),
});
const R2 = workflowRun({
	id: "b2b2b2b2-0000-4000-8000-000000000002",
	workflow_version_id: V7.version.version_id,
	status: "succeeded",
});
const R3 = workflowRun({
	id: "c3c3c3c3-0000-4000-8000-000000000003",
	workflow_version_id: V7.version.version_id,
	status: "running",
	started_at: new Date(Date.now() - 61_000).toISOString(),
	finished_at: null,
});

const loopNodes = (
	status: WorkflowRunNodes["status"],
	passes: number,
	extra: { step_key: string; status: WorkflowRunNodes["status"] }[] = [],
): WorkflowRunNodes => {
	const nodes = runNodes(status, [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "raise-loop", status: "succeeded" },
		...Array.from({ length: passes }, (_, index) => ({
			step_key: `raise-loop/${index + 1}/solve`,
			status:
				index + 1 === passes ? ("succeeded" as const) : ("infeasible" as const),
		})),
		...(extra as { step_key: string; status: "succeeded" }[]),
	]);
	return {
		...nodes,
		passes: runPasses(
			"raise-loop",
			Array.from({ length: passes }, () => "succeeded" as const),
		),
	};
};

interface Served {
	run: WorkflowRun;
	graph: WorkflowRunGraph | Response;
	nodes: WorkflowRunNodes | (() => WorkflowRunNodes);
	steps?: WorkflowRunStepPage;
}

const R1_SERVED: Served = {
	run: R1,
	graph: runGraph(R1_FORM, { id: R1.id, code: R1_CODE }),
	nodes: runNodes("succeeded", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "raise-loop", status: "succeeded" },
		{ step_key: "raise-loop/1/solve", status: "infeasible" },
		{ step_key: "raise-loop/2/solve", status: "succeeded" },
	]),
};

const R2_SERVED: Served = {
	run: R2,
	graph: runGraph(RAISE_GAS, { id: R2.id }),
	nodes: loopNodes("succeeded", 3),
};

function serveRuns(...served: Served[]) {
	const byId = new Map(served.map((each) => [each.run.id, each]));
	const find = (id: string) => {
		const found = byId.get(id);
		if (found === undefined)
			throw HttpResponse.json(
				{
					type: "/problems/workflow-run-not-found",
					title: "Not found",
					status: 404,
				},
				{ status: 404 },
			);
		return found;
	};
	const nodesOf = (found: Served) =>
		typeof found.nodes === "function" ? found.nodes() : found.nodes;
	server.use(
		getListWorkflowRunsMockHandler(() =>
			runPage(
				...served.map(({ run, nodes }) => {
					const status =
						typeof nodes === "function" ? nodes().status : run.status;
					return { ...run, status };
				}),
			),
		),
		getGetWorkflowRunMockHandler(({ params }) => {
			const found = find(params.id);
			const { status } = nodesOf(found);
			return {
				...found.run,
				status,
				finished_at:
					status === "running" || status === "queued"
						? null
						: (found.run.finished_at ?? "2026-12-12T10:00:30Z"),
			};
		}),
		getGetWorkflowRunGraphMockHandler(({ params }) => {
			const { graph } = find(params.id);
			if (graph instanceof Response) throw graph;
			return graph;
		}),
		getListWorkflowRunNodesMockHandler(({ params }) =>
			nodesOf(find(params.id)),
		),
		getListWorkflowRunStepsMockHandler(
			({ params }) => find(params.id).steps ?? runSteps([]),
		),
	);
}

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const pill = (name: RegExp | string) => screen.findByRole("treeitem", { name });

const banner = () => screen.findByRole("status", { name: /^Viewing/ });

const controlsIn = (element: HTMLElement) => [
	...within(element).queryAllByRole("button"),
	...within(element).queryAllByRole("combobox"),
];

const inputs = () => screen.findByRole("group", { name: "Inputs" });

const passesOf = async (loop = "raise-loop") =>
	within(
		await screen.findByRole("tree", { name: "Workflow steps" }),
	).findByRole("group", { name: `Passes of ${loop}` });

const pressed = (group: HTMLElement) =>
	within(group)
		.getAllByRole("button", { pressed: true })
		.map((button) => button.textContent);

type Router = Awaited<ReturnType<typeof open>>["router"];

const searchFor = (router: Router, search: Record<string, unknown>) =>
	act(async () => {
		await router.navigate({
			to: ".",
			search: (prev: Record<string, unknown>) => ({ ...prev, ...search }),
		});
	});

beforeEach(() => {
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === V6.version.version_id ? V6 : V7;
		}),
		getListWorkflowVersionsMockHandler({
			items: [V6.version, V7.version],
		}),
	);
	serveRuns(R2_SERVED, R1_SERVED);
});

afterEach(() => {
	vi.useRealTimers();
});

test("draws a viewed run's own steps and statuses", async () => {
	// Act
	await open(`?run=${R1.id}`);

	// Assert
	expect(await pill(/^Solve step solve, Succeeded/)).toBeVisible();
	expect(await pill(/^Load step load, Succeeded/)).toBeVisible();
	expect(screen.queryByRole("treeitem", { name: /step raise/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /Add input/ })).toBeNull();
});

test("shows the values the run started with in the Inputs strip", async () => {
	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const strip = await inputs();
	expect(within(strip).getByText("Demo / short-of-supply")).toBeVisible();
	expect(within(strip).getByText("40")).toBeVisible();
	expect(within(strip).queryByText(/version/)).toBeNull();
});

test("shows an input the run's values lack at its default", async () => {
	// Arrange
	serveRuns({
		...R1_SERVED,
		graph: runGraph(R1_FORM, { id: R1.id, values: { gas_price: 40 } }),
	});

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const strip = await inputs();
	expect(within(strip).getByText("Demo / short-of-supply")).toBeVisible();
	expect(within(strip).getByText("40")).toBeVisible();
});

test("shows the run's code in the Code tab", async () => {
	// Arrange
	const checks: unknown[] = [];
	server.use(
		getCheckWorkflowMockHandler(async ({ request }) => {
			checks.push(await request.json());
			return { code: "# checked", refusal: null, functions: [] };
		}),
	);

	// Act
	await open(`?run=${R1.id}&tab=code`);

	// Assert
	expect(await screen.findByText(/as run r1/)).toBeVisible();
	expect(checks).not.toContainEqual({ workflow: R1_FORM });
});

test("shows outputs and pass circles in a viewed run", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunStepPreviewMockHandler(({ params, request }) =>
			stepPreview(new URL(request.url).searchParams.get("step") ?? "", {
				value:
					params.id === R1.id &&
					new URL(request.url).searchParams.get("step") === "raise-loop/2/solve"
						? { is_feasible: true }
						: null,
			}),
		),
	);

	// Act
	await open(`?run=${R1.id}&step=solve`);

	// Assert
	const group = await passesOf();
	await waitFor(() => expect(pressed(group)).toEqual(["2"]));
	expect(within(group).getAllByRole("button")).toHaveLength(2);
	const output = await screen.findByRole("tabpanel", { name: "Output" });
	expect(await within(output).findByText("is feasible")).toBeVisible();
	expect(within(output).getByText("Yes")).toBeVisible();
});

test("asks for no step in the Output tab while the run's graph is read", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunGraphMockHandler(() => new Promise<never>(() => {})),
	);

	// Act
	await open(`?run=${R1.id}&step=solve`);

	// Assert
	await banner();
	const output = await screen.findByRole("tabpanel", { name: "Output" });
	expect(
		within(output).queryByText(/Select a step to see what it gave/),
	).toBeNull();
});

test("shows an older run while a newer one is live", async () => {
	// Arrange
	serveRuns(
		{
			run: R3,
			graph: runGraph(RAISE_GAS, { id: R3.id }),
			nodes: runNodes("running", [{ step_key: "load", status: "running" }]),
		},
		R2_SERVED,
		R1_SERVED,
	);

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const solve = await pill(/^Solve step solve, Succeeded/);
	expect(await screen.findByText(/^Running/)).toBeVisible();
	expect(screen.getByRole("button", { name: "Cancel run" })).toBeVisible();
	expect(
		within(solve).queryByRole("button", { name: "Run from here" }),
	).toBeNull();
	expect(
		within(solve).queryByRole("button", { name: "Run to here" }),
	).toBeNull();
});

test("polls a viewed live run until it ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let ended = false;
	let reads = 0;
	serveRuns(R2_SERVED, {
		run: R3,
		graph: runGraph(RAISE_GAS, { id: R3.id }),
		nodes: () => {
			reads += 1;
			return runNodes(ended ? "succeeded" : "running", [
				{ step_key: "load", status: ended ? "succeeded" : "running" },
			]);
		},
	});
	await open(`?run=${R3.id}`);
	await pill(/^Load step load, Running/);

	// Act
	ended = true;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

	// Assert
	expect(await pill(/^Load step load, Succeeded/)).toBeVisible();
	const settled = reads;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(5_000);
	});
	expect(reads).toBe(settled);
});

test("drops picked passes and keeps the step when another run is viewed", async () => {
	// Arrange
	const { router } = await open(`?run=${R2.id}&step=raise`);
	const group = await passesOf();
	await userEvent.click(within(group).getByRole("button", { name: /^1/ }));
	await waitFor(() => expect(pressed(group)).toEqual(["1"]));

	// Act
	await searchFor(router, { run: R1.id });

	// Assert
	await pill(/^Solve step solve, Succeeded/);
	await waitFor(async () => expect(pressed(await passesOf())).toEqual(["2"]));
	expect(
		within(await passesOf()).getAllByRole("button", { pressed: false }),
	).toHaveLength(1);
	expect(router.state.location.search).toMatchObject({ step: "raise" });
	expect(
		document.querySelector("[role=treeitem][aria-selected=true]"),
	).toBeNull();

	// Act
	await searchFor(router, { run: undefined });

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("treeitem", { name: /^Change step raise/ }),
		).toHaveAttribute("aria-selected", "true"),
	);
});

test("keeps the draft's folds when a run without the folded frame is viewed", async () => {
	// Arrange
	useWorkflowFolds.setState({ folds: {} });
	const noLoop: WorkflowForm = {
		...RAISE_GAS,
		steps: RAISE_GAS.steps.filter((node) => node.kind !== "loop_until"),
	};
	serveRuns(R2_SERVED, {
		...R1_SERVED,
		graph: runGraph(noLoop, { id: R1.id }),
		nodes: runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
	});
	const { router } = await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);
	await searchFor(router, { run: R1.id });
	await pill(/^Load step load, Succeeded/);

	// Act
	await searchFor(router, { run: undefined });

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: /^Loop until raise-loop/ }),
	).toHaveAttribute("aria-expanded", "false");
});

test("edits on a new workflow, dropping run", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "new-flow", EMPTY_WORKFLOW("new-flow"));

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `/projects/Demo/workflows/new-flow?draft=true&run=${R1.id}`,
	});

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("run"),
	);
	expect(router.state.location.search).toMatchObject({ draft: true });
	expect(
		await screen.findByRole("button", { name: /Add input/ }),
	).toBeVisible();
});

test("shows the run when both run and version are named", async () => {
	// Act
	const { router } = await open(
		`?run=${R1.id}&version=${V6.version.version_id}`,
	);

	// Assert
	expect(await pill(/^Solve step solve, Succeeded/)).toBeVisible();
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("version"),
	);
	expect(router.state.location.search).toMatchObject({ run: R1.id });
});

test("drops run from a version link", async () => {
	// Arrange
	const { router } = await open(`?run=${R1.id}`);
	await pill(/^Solve step solve, Succeeded/);
	const badge = await screen.findByRole("button", { name: /open versions/ });

	// Act
	badge.focus();
	await userEvent.keyboard("{Enter}");
	const menu = await screen.findByRole("menu");
	await userEvent.click(
		await within(menu).findByRole("menuitem", { name: /^v6/ }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toMatchObject({
			version: V6.version.version_id,
		}),
	);
	expect(router.state.location.search).not.toHaveProperty("run");
	expect(await screen.findByText("Viewing version 6")).toBeVisible();
});

test("names the run viewed, when it started, its version and its status", async () => {
	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const shown = await banner();
	expect(within(shown).getByText("a1a1a1a1")).toHaveClass("font-mono");
	expect(shown).toHaveAccessibleName("Viewing run a1a1a1a1");
	await waitFor(() =>
		expect(shown).toHaveTextContent(
			"Started 2h ago · version 6 · Succeeded · 2m 1s",
		),
	);
	expect(within(shown).getAllByRole("button")).toHaveLength(1);
});

test("says why a failed run failed", async () => {
	// Arrange
	serveRuns(R2_SERVED, {
		...R1_SERVED,
		run: { ...R1, status: "failed", note: "Solver error" },
		nodes: { ...(R1_SERVED.nodes as WorkflowRunNodes), status: "failed" },
	});

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	await waitFor(async () =>
		expect(await banner()).toHaveTextContent("Failed · Solver error"),
	);
});

test("leaves out the version of a run no version names", async () => {
	// Arrange
	serveRuns(R2_SERVED, {
		...R1_SERVED,
		run: { ...R1, workflow_version_id: null },
	});

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	const shown = await banner();
	await waitFor(() => expect(shown).toHaveTextContent("Succeeded"));
	expect(shown).not.toHaveTextContent("version");
});

test("goes back to editing from a run", async () => {
	// Arrange
	const { router } = await open(`?run=${R1.id}&tab=step&step=solve`);

	// Act
	await userEvent.click(
		within(await banner()).getByRole("button", { name: "Back to editing" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /^Viewing/ })).toBeNull(),
	);
	expect(router.state.location.search).not.toHaveProperty("run");
	expect(router.state.location.search).toMatchObject({
		tab: "step",
		step: "solve",
	});
	expect(controlsIn(await pill(/^Solve step solve/)).length).toBeGreaterThan(0);
});

test("shows a run that is not in the server as not found", async () => {
	// Act
	await open("?run=d4d4d4d4-0000-4000-8000-000000000004");

	// Assert
	expect(
		await screen.findByText("This run is not one of this workflow's runs."),
	).toBeVisible();
	const shown = await banner();
	expect(within(shown).getAllByRole("button")).toHaveLength(1);
	expect(
		within(shown).getByRole("button", { name: "Back to editing" }),
	).toBeVisible();
});

test("shows a run of another workflow as not found", async () => {
	// Arrange
	serveRuns(R2_SERVED, { ...R1_SERVED, run: { ...R1, name: "other" } });

	// Act
	await open(`?run=${R1.id}`);

	// Assert
	expect(
		await screen.findByText("This run is not one of this workflow's runs."),
	).toBeVisible();
	expect(screen.queryByRole("tree", { name: "Workflow steps" })).toBeNull();
	expect(document.querySelector("[data-slot=workflow-node-status]")).toBeNull();
});

test("never reads the code of another workflow's run, though it answers first", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const graphReads: string[] = [];
	serveRuns(R2_SERVED, R1_SERVED);
	server.use(
		getGetWorkflowRunMockHandler(async () => {
			await held;
			return { ...R1, name: "other" };
		}),
		getGetWorkflowRunGraphMockHandler(({ params }) => {
			graphReads.push(params.id);
			return runGraph(R1_FORM, { id: R1.id, code: R1_CODE });
		}),
	);
	await open(`?run=${R1.id}&tab=code`);
	await banner();

	// Act
	release();

	// Assert
	expect(
		await screen.findAllByText("This run is not one of this workflow's runs."),
	).not.toHaveLength(0);
	expect(screen.queryByText(/as run r1/)).toBeNull();
	expect(graphReads).toEqual([]);
});

test("offers to try again when a run will not load", async () => {
	// Arrange
	let isFailing = true;
	server.use(
		getGetWorkflowRunMockHandler(() => {
			if (isFailing)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				);
			return R1;
		}),
	);
	await open(`?run=${R1.id}`);

	// Act
	expect(await screen.findByText("Could not load this run.")).toBeVisible();
	isFailing = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await pill(/^Solve step solve, Succeeded/)).toBeVisible();
});
