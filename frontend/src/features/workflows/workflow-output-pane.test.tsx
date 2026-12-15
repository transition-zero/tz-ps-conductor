import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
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
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { setArgument } from "@/features/workflows/form";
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
	conditionNode,
	PREVIEW_TABLES,
	pressOpen,
	RAISE_GAS,
	RUN_ID,
	runGraph,
	runNodes,
	runPage,
	runPasses,
	runSteps,
	SOLVE_PREVIEW,
	stepPreview,
	storedWorkflow,
	TOP_UP_GAS,
	workflowRun,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);
const SOLVE_URL = "?tab=output&step=solve";
const DETAIL = "HiGHS found no solution that meets every constraint.";

const ended = (detail: string | null = null): WorkflowRunNodes => ({
	...runNodes("succeeded", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "raise-loop", status: "stopped" },
		...[1, 2, 3].flatMap((pass) => [
			{
				step_key: `raise-loop/${pass}/solve`,
				status: "infeasible" as const,
				detail: pass === 3 ? detail : null,
			},
			{ step_key: `raise-loop/${pass}/raise`, status: "succeeded" as const },
		]),
		{ step_key: "save", status: "not_started" },
	]),
	passes: runPasses("raise-loop", ["infeasible", "infeasible", "infeasible"]),
});

const refusal = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type: `/problems/${type}`, title: type, status, detail },
		{ status },
	);

let requested: string[];

function serveRun(
	nodes: WorkflowRunNodes = ended(),
	preview: (
		key: string,
	) => StepPreview | Response | Promise<StepPreview | Response> = (key) =>
		key.endsWith("solve")
			? { ...SOLVE_PREVIEW, step_key: key }
			: stepPreview(key, { tables: PREVIEW_TABLES }),
	run = workflowRun({
		status: nodes.status,
		finished_at: nodes.status === "running" ? null : "2026-12-12T10:00:30Z",
	}),
) {
	server.use(
		getListWorkflowRunsMockHandler(runPage(run)),
		getListWorkflowRunNodesMockHandler(nodes),
		getListWorkflowRunStepsMockHandler(runSteps([])),
		getGetWorkflowRunStepPreviewMockHandler(async ({ request }) => {
			const key = new URL(request.url).searchParams.get("step") ?? "";
			requested.push(key);
			const answer = await preview(key);
			if (answer instanceof Response) throw answer;
			return answer;
		}),
	);
}

const open = (search = SOLVE_URL) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const pane = () => screen.getByRole("tabpanel", { name: "Output" });

const editLoad = () =>
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit(
				"Demo",
				"raise-gas",
				"stored",
				(form) => setArgument(form, "load", "network", { $var: "other" }, true),
				{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
			),
	);

beforeEach(() => {
	requested = [];
	server.use(getGetWorkflowMockHandler(V7));
});

test("shows the selected step's output in full", async () => {
	// Arrange
	serveRun();

	// Act
	await open();
	const tables = await within(pane()).findByRole("grid", { name: "Tables" });

	// Assert
	const output = pane();
	expect(within(output).getByText("Solve")).toBeVisible();
	expect(within(output).getByText("solve")).toHaveClass("font-mono");
	expect(within(output).getByText("Infeasible · pass 3")).toBeVisible();
	const passes = within(output).getByRole("group", {
		name: "Passes of raise-loop",
	});
	expect(within(passes).getByRole("button", { name: "3" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(within(output).getByText("showing pass 3")).toBeVisible();
	expect(within(output).getByText("is feasible")).toBeVisible();
	expect(within(output).getByText("No")).toBeVisible();
	expect(
		within(tables).getByRole("gridcell", { name: "Generator · p" }),
	).toBeVisible();
	expect(
		within(tables).getAllByRole("gridcell", { name: "8,760 × 12" }),
	).toHaveLength(1);
	expect(within(tables).getAllByRole("row")).toHaveLength(4);
});

test("shows the node's detail under its values", async () => {
	// Arrange
	serveRun(ended(DETAIL));

	// Act
	await open();

	// Assert
	expect(await within(pane()).findByText(DETAIL)).toBeVisible();
	expect(within(pane()).getByText("Infeasible · pass 3")).toBeVisible();
});

test("opens a table's first rows", async () => {
	// Arrange
	serveRun();
	await open();
	const tables = await within(pane()).findByRole("grid", { name: "Tables" });

	// Act
	await userEvent.click(
		within(tables).getByRole("gridcell", { name: "Generator · p" }),
	);

	// Assert
	const rows = await within(pane()).findByRole("grid", {
		name: "Generator · p",
	});
	expect(
		within(rows).getByRole("columnheader", { name: "snapshot" }),
	).toBeVisible();
	expect(within(pane()).getByText("First 10 of 8,760 rows")).toBeVisible();
});

test("shows a cell's list or mapping as compact JSON", async () => {
	// Arrange
	serveRun(undefined, (key) =>
		stepPreview(key, {
			tables: [
				{
					name: "Generator.profile",
					columns: ["name", "values", "meta"],
					rows: [["gas", [0, 10, 5, 20], { carrier: "gas", rank: 1 }]],
					row_count: 1,
				},
			],
		}),
	);
	await open();
	const tables = await within(pane()).findByRole("grid", { name: "Tables" });

	// Act
	await userEvent.click(
		within(tables).getByRole("gridcell", { name: "Generator · profile" }),
	);

	// Assert
	const rows = await within(pane()).findByRole("grid", {
		name: "Generator · profile",
	});
	expect(within(rows).getByText("[0,10,5,20]")).toBeVisible();
	expect(within(rows).getByText('{"carrier":"gas","rank":1}')).toBeVisible();
});

test("opens the table the card's menu picked", async () => {
	// Arrange
	serveRun();
	await open("?tab=code");
	const card = await screen.findByRole("region", { name: "Output of solve" });

	// Act
	await pressOpen(within(card).getByRole("button", { name: /Tables · 3/ }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Bus · marginal_price/ }),
	);

	// Assert
	expect(
		await within(pane()).findByRole("grid", { name: "Bus · marginal_price" }),
	).toBeVisible();
});

test("picks a pass from the tab, and the canvas follows", async () => {
	// Arrange
	serveRun();
	await open();
	await within(pane()).findByText("Infeasible · pass 3");
	const passes = within(pane()).getByRole("group", {
		name: "Passes of raise-loop",
	});

	// Act
	await userEvent.click(within(passes).getByRole("button", { name: "2" }));

	// Assert
	expect(await within(pane()).findByText("Infeasible · pass 2")).toBeVisible();
	for (const group of screen.getAllByRole("group", {
		name: "Passes of raise-loop",
	}))
		expect(within(group).getByRole("button", { name: "2" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	expect(requested).toContain("raise-loop/2/solve");
});

test("reads each pass's preview once as passes are picked back and forth", async () => {
	// Arrange
	serveRun();
	await open();
	await within(pane()).findByText("Infeasible · pass 3");
	const pass = (number: string) =>
		within(
			within(pane()).getByRole("group", { name: "Passes of raise-loop" }),
		).getByRole("button", { name: number });

	// Act
	await userEvent.click(pass("2"));
	await within(pane()).findByText("Infeasible · pass 2");
	await userEvent.click(pass("3"));
	await within(pane()).findByText("Infeasible · pass 3");
	await userEvent.click(pass("2"));
	await within(pane()).findByText("Infeasible · pass 2");

	// Assert
	expect(requested.filter((key) => key === "raise-loop/2/solve")).toHaveLength(
		1,
	);
});

test("reads a refused preview once as its step is selected again", async () => {
	// Arrange
	const detail = "This run no longer keeps the output of its steps.";
	serveRun(undefined, (key) =>
		key.endsWith("solve")
			? refusal(410, "step-output-expired", detail)
			: stepPreview(key),
	);
	await open();
	await within(pane()).findByText(detail);

	// Act
	await userEvent.click(
		await screen.findByRole("treeitem", { name: /^Load step load, / }),
	);
	await within(pane()).findByText("load");
	await userEvent.click(
		await screen.findByRole("treeitem", { name: /^Solve step solve, / }),
	);
	await within(pane()).findByText(detail);

	// Assert
	expect(requested.filter((key) => key === "raise-loop/3/solve")).toHaveLength(
		1,
	);
});

test("shows skeletons while the preview loads", async () => {
	// Arrange
	serveRun(undefined, async (key) => {
		if (key.endsWith("solve")) await delay("infinite");
		return stepPreview(key);
	});

	// Act
	await open();
	await waitFor(() => expect(requested).toContain("raise-loop/3/solve"));

	// Assert
	expect(within(pane()).getByText("Solve")).toBeVisible();
	expect(pane().querySelectorAll("[data-slot=skeleton]")).toHaveLength(3);
});

const LIVE = (solve: "not_started" | "running"): WorkflowRunNodes => ({
	...runNodes("running", [
		{ step_key: "load", status: solve === "running" ? "succeeded" : "running" },
		{
			step_key: "raise-loop",
			status: solve === "running" ? "running" : "not_started",
		},
		{ step_key: "raise-loop/1/solve", status: solve },
	]),
	passes: runPasses("raise-loop", [solve]),
});

test.each([
	{
		case: "live and not started",
		nodes: LIVE("not_started"),
		sentence: "Solve has not finished, so it has no output to show yet.",
	},
	{
		case: "running",
		nodes: LIVE("running"),
		sentence: "Solve has not finished, so it has no output to show yet.",
	},
	{
		case: "ended and not started",
		nodes: runNodes("failed", [
			{ step_key: "load", status: "failed" },
			{ step_key: "raise-loop/1/solve", status: "not_started" },
		]),
		sentence: "Run 3f9a2c71 ended before Solve.",
	},
	{
		case: "skipped",
		nodes: runNodes("succeeded", [
			{ step_key: "raise-loop/1/solve", status: "skipped" },
		]),
		sentence: "Solve was skipped: the run took the other branch.",
	},
	{
		case: "failed",
		nodes: runNodes("failed", [
			{
				step_key: "raise-loop/1/solve",
				status: "failed",
				detail: "Solver error",
			},
		]),
		sentence: "Solve failed, so it has no output.",
		detail: "Solver error",
	},
	{
		case: "cancelled",
		nodes: runNodes("cancelled", [
			{ step_key: "raise-loop/1/solve", status: "cancelled" },
		]),
		sentence: "Run 3f9a2c71 was cancelled before Solve ended.",
	},
])(
	"says why a step has no output: $case",
	async ({ nodes, sentence, detail }) => {
		// Arrange
		serveRun(nodes);
		await open();

		// Act
		await userEvent.click(
			await screen.findByRole("treeitem", { name: /^Solve step solve, / }),
		);

		// Assert
		expect(await within(pane()).findByText(sentence)).toBeVisible();
		expect(within(pane()).getByText("· run 3f9a2c71")).toBeVisible();
		if (detail !== undefined)
			expect(within(pane()).getByText(detail)).toBeVisible();
		expect(requested).not.toContain("raise-loop/1/solve");
	},
);

test("offers Save and run when the workflow has not run", async () => {
	// Arrange
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push((await request.json()) as WorkflowRunCreate);
			return workflowRun({ status: "queued", finished_at: null });
		}),
	);
	await open();
	const sentence = await within(pane()).findByText(
		"This workflow has not run yet.",
	);
	expect(sentence).toBeVisible();

	// Act
	await userEvent.click(
		within(pane()).getByRole("button", { name: "Save and run" }),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
});

test("points a loop to its steps", async () => {
	// Arrange
	serveRun();

	// Act
	await open("?tab=output&step=raise-loop");

	// Assert
	expect(
		await within(pane()).findByText(
			"Select a step inside raise-loop to see its output.",
		),
	).toBeVisible();
	expect(await within(pane()).findByText("Stopped")).toBeVisible();
	expect(
		within(pane()).getByRole("group", { name: "Passes of raise-loop" }),
	).toBeVisible();
	expect(requested).not.toContain("raise-loop");
});

test("says a step in a function's own frame gives an output only inside a call", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("top-up-gas", TOP_UP_GAS, 7)),
	);
	serveRun();

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Demo/workflows/top-up-gas?tab=output&step=add-gas-change",
	});

	// Assert
	expect(
		await within(pane()).findByText(
			"A function's step gives an output only inside a call.",
		),
	).toBeVisible();
	expect(requested).toEqual([]);
});

test("says a condition gives no output", async () => {
	// Arrange
	const branched: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps,
			conditionNode("check", { $var: "gas_price" }, []),
		],
	};
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", branched, 7)),
	);
	serveRun();

	// Act
	await open("?tab=output&step=check");

	// Assert
	expect(
		await within(pane()).findByText("A condition gives no output."),
	).toBeVisible();
});

test.each([
	[404, "step-preview-not-found", "No preview was written for this step."],
	[409, "workflow-run-unreadable", "This run's record cannot be read."],
	[422, "validation-failed", "The step key is malformed."],
])(
	"shows the server's detail on a %i refusal",
	async (status, type, detail) => {
		// Arrange
		serveRun(undefined, (key) =>
			key.endsWith("solve") ? refusal(status, type, detail) : stepPreview(key),
		);

		// Act
		await open();

		// Assert
		expect(await within(pane()).findByText(detail)).toBeVisible();
		expect(within(pane()).getByText("· run 3f9a2c71")).toBeVisible();
	},
);

test("shows the server's detail when the run's outputs have expired", async () => {
	// Arrange
	const detail = "This run no longer keeps the output of its steps.";
	serveRun(undefined, () => refusal(410, "step-output-expired", detail));

	// Act
	await open();
	await within(pane()).findByText(detail);
	await waitFor(() => expect(requested).toContain("load"));

	// Assert
	expect(new Set(requested).size).toBe(requested.length);
	expect(screen.queryByRole("region", { name: /^Output of / })).toBeNull();
});

test("offers Try again when the preview could not be read", async () => {
	// Arrange
	let fails = true;
	serveRun(undefined, (key) =>
		key.endsWith("solve") && fails
			? new HttpResponse(null, { status: 500 })
			: key.endsWith("solve")
				? { ...SOLVE_PREVIEW, step_key: key }
				: stepPreview(key),
	);
	await open();
	const again = await within(pane()).findByRole("button", {
		name: "Try again",
	});
	expect(within(pane()).getByText("Could not load the output.")).toBeVisible();

	// Act
	fails = false;
	await userEvent.click(again);

	// Assert
	expect(await within(pane()).findByText("is feasible")).toBeVisible();
});

test("shows a viewed run's output though the workflow's runs could not be read", async () => {
	// Arrange
	serveRun();
	server.use(
		getListWorkflowRunsMockHandler(() => {
			throw new HttpResponse(null, { status: 500 });
		}),
		getGetWorkflowRunMockHandler(workflowRun({ status: "succeeded" })),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS, { id: RUN_ID })),
	);

	// Act
	await open(`${SOLVE_URL}&run=${RUN_ID}`);

	// Assert
	expect(await within(pane()).findByText("is feasible")).toBeVisible();
});

test("offers Try again when the workflow's runs could not be read", async () => {
	// Arrange
	serveRun();
	let fails = true;
	server.use(
		getListWorkflowRunsMockHandler(() => {
			if (fails) throw new HttpResponse(null, { status: 500 });
			return runPage(workflowRun({ status: "succeeded" }));
		}),
	);
	await open();
	const again = await within(pane()).findByRole("button", {
		name: "Try again",
	});
	expect(
		within(pane()).getByText("Could not load the runs. Try again."),
	).toBeVisible();

	// Act
	fails = false;
	await userEvent.click(again);

	// Assert
	expect(await within(pane()).findByText("is feasible")).toBeVisible();
});

test.each([
	[500, "internal-error", "Something went wrong."],
	[503, "storage-unavailable", "The run store is not answering."],
])(
	"offers Try again on a %i with a problem body",
	async (status, type, detail) => {
		// Arrange
		serveRun(undefined, (key) =>
			key.endsWith("solve") ? refusal(status, type, detail) : stepPreview(key),
		);

		// Act
		await open();

		// Assert
		expect(
			await within(pane()).findByRole("button", { name: "Try again" }),
		).toBeVisible();
		expect(
			within(pane()).getByText("Could not load the output."),
		).toBeVisible();
		expect(within(pane()).queryByText(detail)).toBeNull();
	},
);

test("shows the server's detail when the run's nodes are refused", async () => {
	// Arrange
	const detail = "This run's record cannot be read.";
	serveRun();
	server.use(
		getListWorkflowRunNodesMockHandler(() => {
			throw refusal(409, "workflow-run-unreadable", detail);
		}),
	);

	// Act
	await open();

	// Assert
	expect(await within(pane()).findByText(detail)).toBeVisible();
	expect(within(pane()).getByText("· run 3f9a2c71")).toBeVisible();
});

test("offers Try again when the run's nodes could not be read", async () => {
	// Arrange
	let fails = true;
	serveRun();
	server.use(
		getListWorkflowRunNodesMockHandler(() => {
			if (fails) throw refusal(500, "internal-error", "boom");
			return ended();
		}),
	);
	await open();
	const again = await within(pane()).findByRole("button", {
		name: "Try again",
	});
	expect(within(pane()).getByText("Could not load the output.")).toBeVisible();
	expect(within(pane()).queryByText("boom")).toBeNull();

	// Act
	fails = false;
	await userEvent.click(again);

	// Assert
	expect(await within(pane()).findByText("is feasible")).toBeVisible();
});

test("shows skeletons while the run's nodes are first read", async () => {
	// Arrange
	serveRun();
	server.use(
		getListWorkflowRunNodesMockHandler(async () => {
			await delay("infinite");
			return ended();
		}),
	);

	// Act
	await open();
	await within(pane()).findByText("· run 3f9a2c71");

	// Assert
	expect(pane().querySelectorAll("[data-slot=skeleton]")).toHaveLength(3);
});

test("marks the output out of date, and runs to it", async () => {
	// Arrange
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			const next = storedWorkflow("raise-gas", body.workflow, 8);
			server.use(getGetWorkflowMockHandler(next));
			return next;
		}),
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push((await request.json()) as WorkflowRunCreate);
			return workflowRun({ status: "queued", finished_at: null });
		}),
	);
	serveRun();
	await open();
	await within(pane()).findByText("Infeasible · pass 3");

	// Act
	editLoad();
	const box = await within(pane()).findByText("Out of date");
	const badge = within(pane()).getByText("Before your edit to load");
	await userEvent.click(
		within(pane()).getByRole("button", { name: "Run to here" }),
	);

	// Assert
	expect(box).toHaveTextContent("Out of date");
	expect(badge).toHaveClass("text-warning-text");
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({ up_to: "raise-loop/3/solve" });
});

const moveRaiseOutOfLoop = () =>
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => {
				const [load, loop, save] = form.steps;
				const raise =
					loop?.kind === "loop_until" ? loop.body.at(-1) : undefined;
				if (
					load === undefined ||
					loop?.kind !== "loop_until" ||
					raise === undefined ||
					save === undefined
				)
					return form;
				return {
					...form,
					steps: [load, { ...loop, body: loop.body.slice(0, -1) }, raise, save],
				};
			},
			{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
		),
	);

test("shows a moved step's output from where the run ran it", async () => {
	// Arrange
	serveRun();
	await open("?tab=output&step=raise");
	await waitFor(() => expect(requested).toContain("raise-loop/3/raise"));

	// Act
	moveRaiseOutOfLoop();

	// Assert
	expect(
		await within(pane()).findByText("Before your edit to raise"),
	).toBeVisible();
	expect(
		await within(pane()).findByRole("grid", { name: "Tables" }),
	).toBeVisible();
	expect(requested).not.toContain("raise");
});

test("runs a moved step to where the draft holds it", async () => {
	// Arrange
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			const next = storedWorkflow("raise-gas", body.workflow, 8);
			server.use(getGetWorkflowMockHandler(next));
			return next;
		}),
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push((await request.json()) as WorkflowRunCreate);
			return workflowRun({ status: "queued", finished_at: null });
		}),
	);
	serveRun();
	await open("?tab=output&step=raise");
	await waitFor(() => expect(requested).toContain("raise-loop/3/raise"));
	moveRaiseOutOfLoop();
	const box = await within(pane()).findByText("Out of date");

	// Act
	await userEvent.click(
		within(box.parentElement ?? pane()).getByRole("button", {
			name: "Run to here",
		}),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({ up_to: "raise" });
});

test("picks a pass of a loop moved into another loop, where the run ran it", async () => {
	// Arrange
	serveRun();
	await open();
	await within(pane()).findByText("Infeasible · pass 3");
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => {
				const [load, loop, save] = form.steps;
				if (load === undefined || loop === undefined || save === undefined)
					return form;
				return {
					...form,
					steps: [
						load,
						{ kind: "for_each", id: "years", items: [2030], body: [loop] },
						save,
					],
				};
			},
			{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
		),
	);
	await within(pane()).findByText("Before your edit to years");

	// Act
	await userEvent.click(
		within(
			within(pane()).getByRole("group", { name: "Passes of raise-loop" }),
		).getByRole("button", { name: "2" }),
	);

	// Assert
	const groups = screen.getAllByRole("group", { name: "Passes of raise-loop" });
	expect(groups).toHaveLength(2);
	for (const group of groups)
		expect(within(group).getByRole("button", { name: "2" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	await waitFor(() => expect(requested).toContain("raise-loop/2/solve"));
});

const TWO_LOOPS: WorkflowForm = {
	...RAISE_GAS,
	steps: [
		...RAISE_GAS.steps.slice(0, -1),
		{
			kind: "loop_until",
			id: "check-loop",
			max_passes: 5,
			on_limit: "stop",
			body: [
				{
					kind: "step",
					id: "check",
					step: "workflow.solve",
					keywords: { on_infeasible: "continue" },
				},
			],
		},
		...RAISE_GAS.steps.slice(-1),
	],
};

const twoLoopsRan = (): WorkflowRunNodes => ({
	...runNodes("succeeded", [
		{ step_key: "load", status: "succeeded" },
		...[1, 2, 3].flatMap((pass) => [
			{ step_key: `raise-loop/${pass}/solve`, status: "infeasible" as const },
			{ step_key: `raise-loop/${pass}/raise`, status: "succeeded" as const },
		]),
		...[1, 2].map((pass) => ({
			step_key: `check-loop/${pass}/check`,
			status: "succeeded" as const,
		})),
		{ step_key: "save", status: "succeeded" },
	]),
	passes: [
		...runPasses("raise-loop", ["infeasible", "infeasible", "infeasible"]),
		...runPasses("check-loop", ["succeeded", "succeeded"]),
	],
});

function captureRuns() {
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			const next = storedWorkflow("raise-gas", body.workflow, 8);
			server.use(getGetWorkflowMockHandler(next));
			return next;
		}),
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push((await request.json()) as WorkflowRunCreate);
			return workflowRun({ status: "queued", finished_at: null });
		}),
	);
	return sent;
}

test("says which pass Run to here runs when a step moved to another loop", async () => {
	// Arrange
	const v7 = storedWorkflow("raise-gas", TWO_LOOPS, 7);
	server.use(getGetWorkflowMockHandler(v7));
	const sent = captureRuns();
	serveRun(twoLoopsRan());
	await open("?tab=output&step=raise");
	await waitFor(() => expect(requested).toContain("raise-loop/3/raise"));
	await userEvent.click(
		within(
			within(pane()).getByRole("group", { name: "Passes of raise-loop" }),
		).getByRole("button", { name: "2" }),
	);
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => {
				const [load, loop, check, save] = form.steps;
				if (
					load === undefined ||
					loop?.kind !== "loop_until" ||
					check?.kind !== "loop_until" ||
					save === undefined
				)
					return form;
				const raise = loop.body.at(-1);
				if (raise === undefined) return form;
				return {
					...form,
					steps: [
						load,
						{ ...loop, body: loop.body.slice(0, -1) },
						{ ...check, body: [...check.body, raise] },
						save,
					],
				};
			},
			{ base: { form: TWO_LOOPS, baseVersionId: v7.version.version_id } },
		),
	);
	const box = await within(pane()).findByText("Out of date");
	const note = within(box.parentElement ?? pane()).queryByText(
		"Runs to pass 2 of check-loop",
	);

	// Act
	await userEvent.click(
		within(box.parentElement ?? pane()).getByRole("button", {
			name: "Run to here",
		}),
	);

	// Assert
	expect(note).not.toBeNull();
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({ up_to: "check-loop/2/raise" });
});

test("says which pass Run to here runs when its loop moved into another loop", async () => {
	// Arrange
	const sent = captureRuns();
	serveRun();
	await open();
	await within(pane()).findByText("Infeasible · pass 3");
	await userEvent.click(
		within(
			within(pane()).getByRole("group", { name: "Passes of raise-loop" }),
		).getByRole("button", { name: "2" }),
	);
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => {
				const [load, loop, save] = form.steps;
				if (load === undefined || loop === undefined || save === undefined)
					return form;
				return {
					...form,
					steps: [
						load,
						{ kind: "for_each", id: "years", items: [2030], body: [loop] },
						save,
					],
				};
			},
			{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
		),
	);
	const box = await within(pane()).findByText("Out of date");
	const note = within(box.parentElement ?? pane()).queryByText(
		"Runs to pass 1 of raise-loop",
	);

	// Act
	await userEvent.click(
		within(box.parentElement ?? pane()).getByRole("button", {
			name: "Run to here",
		}),
	);

	// Assert
	expect(note).not.toBeNull();
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({ up_to: "years/1/raise-loop/1/solve" });
});

test("offers the passes over a failed pass, though the step's loop was removed", async () => {
	// Arrange
	const nodes = ended();
	serveRun({
		...nodes,
		nodes: nodes.nodes.map((node) =>
			node.step_key === "raise-loop/3/raise"
				? { ...node, status: "failed" }
				: node,
		),
	});
	await open("?tab=output&step=raise");
	await within(pane()).findByText(/failed, so it has no output/);
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => {
				const [load, loop, save] = form.steps;
				const raise =
					loop?.kind === "loop_until" ? loop.body.at(-1) : undefined;
				if (load === undefined || raise === undefined || save === undefined)
					return form;
				return {
					...form,
					steps: [
						load,
						{
							kind: "loop_until",
							id: "other-loop",
							max_passes: 3,
							on_limit: "stop",
							body: [raise],
						},
						save,
					],
				};
			},
			{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
		),
	);

	// Act
	await userEvent.click(
		within(
			await within(pane()).findByRole("group", {
				name: "Passes of raise-loop",
			}),
		).getByRole("button", { name: "2" }),
	);

	// Assert
	await waitFor(() => expect(requested).toContain("raise-loop/2/raise"));
});

test("says an earlier version shows no run", async () => {
	// Arrange
	const v6 = storedWorkflow("raise-gas", RAISE_GAS, 6);
	server.use(
		getGetWorkflowMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === null ? V7 : v6,
		),
	);
	serveRun();

	// Act
	await open(`?version=${v6.version.version_id}&tab=output&step=solve`);

	// Assert
	expect(
		await within(pane()).findByText("An earlier version shows no run."),
	).toBeVisible();
	expect(requested).toEqual([]);
});
