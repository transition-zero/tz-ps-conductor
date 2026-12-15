import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import {
	getCreateWorkflowRunMockHandler,
	getGetWorkflowRunStepPreviewMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setArgument } from "@/features/workflows/form";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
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
	PREVIEW_TABLES,
	pressOpen,
	RAISE_GAS,
	runNodes,
	runPage,
	runPasses,
	runSteps,
	SOLVE_PREVIEW,
	stepPreview,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const ENDED = {
	...runNodes("succeeded", [
		{ step_key: "load", status: "succeeded" },
		{ step_key: "raise-loop", status: "stopped" },
		...[1, 2, 3].flatMap((pass) => [
			{ step_key: `raise-loop/${pass}/solve`, status: "infeasible" as const },
			{ step_key: `raise-loop/${pass}/raise`, status: "succeeded" as const },
		]),
		{ step_key: "save", status: "not_started" },
	]),
	passes: runPasses("raise-loop", ["infeasible", "infeasible", "infeasible"]),
} satisfies WorkflowRunNodes;

const NETWORK_PREVIEW = (key: string) =>
	stepPreview(key, { tables: PREVIEW_TABLES });

const refusal = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type: `/problems/${type}`, title: type, status, detail },
		{ status },
	);

let requested: string[];

function serveRun(
	nodes: WorkflowRunNodes = ENDED,
	preview: (key: string) => StepPreview | Response = (key) =>
		key.endsWith("solve")
			? { ...SOLVE_PREVIEW, step_key: key }
			: NETWORK_PREVIEW(key),
	run = workflowRun(),
) {
	server.use(
		getListWorkflowRunsMockHandler(runPage(run)),
		getListWorkflowRunNodesMockHandler(nodes),
		getListWorkflowRunStepsMockHandler(runSteps([])),
		getGetWorkflowRunStepPreviewMockHandler(({ request }) => {
			const key = new URL(request.url).searchParams.get("step") ?? "";
			requested.push(key);
			const answer = preview(key);
			if (answer instanceof Response) throw answer;
			return answer;
		}),
	);
}

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const card = (id: string) =>
	screen.findByRole("region", { name: `Output of ${id}` });

const noCard = (id: string) =>
	screen.queryByRole("region", { name: `Output of ${id}` });

const pill = (name: RegExp) => screen.findByRole("treeitem", { name });

const outputOf = async (name: RegExp) =>
	within(await pill(name)).getByRole("button", { name: "Output" });

const tooltip = () =>
	waitFor(() => {
		const content = document.querySelector("[data-slot=tooltip-content]");
		if (content === null) throw new Error("No tooltip");
		return content;
	});

const editLoad = () =>
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit(
				"Demo",
				"raise-gas",
				"stored",
				(form) =>
					setArgument(
						form,
						"load",
						"network",
						{ project: "Demo", name: "other" },
						true,
					),
				{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
			),
	);

afterEach(() => {
	vi.useRealTimers();
});

beforeEach(() => {
	requested = [];
	server.use(getGetWorkflowMockHandler(V7));
});

test("shows a step's small output under it", async () => {
	// Arrange
	serveRun();

	// Act
	await open();
	const solve = await card("solve");

	// Assert
	expect(within(solve).getByText("raise-loop/3/solve")).toHaveClass(
		"font-mono",
	);
	expect(within(solve).getByText("is feasible")).toBeVisible();
	expect(within(solve).getByText("No")).toBeVisible();
	expect(within(solve).getByText("objective")).toBeVisible();
	expect(within(solve).getByText("—")).toBeVisible();
	expect(within(solve).getByText("8c1d04b2")).toHaveClass("font-mono");
	await waitFor(() => expect(requested).toContain("load"));
	expect(noCard("load")).toBeNull();
});

test("reads no preview of a step with no output", async () => {
	// Arrange
	serveRun(
		runNodes("failed", [
			{ step_key: "load", status: "succeeded" },
			{ step_key: "raise-loop", status: "failed" },
			{ step_key: "raise-loop/1/solve", status: "failed", detail: "Boom" },
			{ step_key: "raise-loop/1/raise", status: "not_started" },
			{ step_key: "save", status: "not_started" },
		]),
	);

	// Act
	await open();
	await pill(/^Solve step solve, Failed/);
	await waitFor(() => expect(requested).toContain("load"));

	// Assert
	expect(requested).toEqual(["load"]);
});

test("shows a step's card on the poll that sees it end in a live run", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let hasEnded = false;
	const live = () =>
		({
			...runNodes("running", [
				{ step_key: "load", status: "succeeded" },
				{ step_key: "raise-loop", status: "running" },
				{
					step_key: "raise-loop/1/solve",
					status: hasEnded ? "infeasible" : "running",
				},
				...(hasEnded
					? [{ step_key: "raise-loop/1/raise", status: "running" as const }]
					: []),
			]),
			passes: runPasses("raise-loop", ["running"]),
		}) satisfies WorkflowRunNodes;
	serveRun(
		live(),
		undefined,
		workflowRun({ status: "running", finished_at: null }),
	);
	server.use(getListWorkflowRunNodesMockHandler(() => live()));
	await open();
	await pill(/^Solve step solve, Running/);
	expect(noCard("solve")).toBeNull();
	expect(requested).not.toContain("raise-loop/1/solve");

	// Act
	hasEnded = true;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

	// Assert
	expect(
		within(await card("solve")).getByText("raise-loop/1/solve"),
	).toBeVisible();
});

test("opens a card with Output, and closes it again", async () => {
	// Arrange
	serveRun();
	await open();
	const output = await outputOf(/^Load step load, Succeeded/);
	expect(output).toBeEnabled();

	// Act
	await userEvent.click(output);
	const load = await card("load");

	// Assert
	expect(output).toHaveAttribute("aria-pressed", "true");
	expect(
		within(load).getByRole("button", { name: /Tables · 3/ }),
	).toBeVisible();
	await userEvent.click(output);
	await waitFor(() => expect(noCard("load")).toBeNull());
});

test("closes a card shown for its small output with Output, and opens it again", async () => {
	// Arrange
	serveRun();
	await open();
	await card("solve");
	const output = await outputOf(/^Solve step solve, Infeasible/);
	expect(output).toHaveAttribute("aria-pressed", "true");

	// Act
	await userEvent.click(output);

	// Assert
	await waitFor(() => expect(noCard("solve")).toBeNull());
	expect(output).toHaveAttribute("aria-pressed", "false");
	await userEvent.click(output);
	expect(await card("solve")).toBeVisible();
	expect(output).toHaveAttribute("aria-pressed", "true");
});

test("disables Output for a step with no output in the shown pass, and says why on focus", async () => {
	// Arrange
	serveRun();
	await open();
	const output = await outputOf(/^Save step save, Not run/);

	// Act
	act(() => output.focus());

	// Assert
	expect(output).toHaveAttribute("aria-disabled", "true");
	expect(output).toHaveFocus();
	expect(await tooltip()).toHaveTextContent("No output in this run");
	await userEvent.click(output);
	expect(noCard("save")).toBeNull();
});

test("lists the tables in the card's menu, and opens one in the Output tab", async () => {
	// Arrange
	serveRun();
	const { router } = await open("?tab=code");
	const solve = await card("solve");

	// Act
	await pressOpen(within(solve).getByRole("button", { name: /Tables · 3/ }));
	const item = await screen.findByRole("menuitem", { name: /Generator · p/ });
	expect(item).toHaveTextContent("8,760 × 12");
	await userEvent.click(item);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toMatchObject({
			tab: "output",
			step: "solve",
		}),
	);
	expect(useWorkflowPasses.getState().openTable).toEqual({
		id: "solve",
		table: "Generator.p",
	});
});

test("shows the output of the picked pass", async () => {
	// Arrange
	serveRun();
	await open();
	await card("solve");
	const passes = await screen.findByRole("group", {
		name: "Passes of raise-loop",
	});

	// Act
	await userEvent.click(within(passes).getByRole("button", { name: "2" }));

	// Assert
	expect(
		await within(await card("solve")).findByText("raise-loop/2/solve"),
	).toBeVisible();
	expect(requested).toContain("raise-loop/2/solve");
});

test("shows the output of a reused step", async () => {
	// Arrange
	serveRun(
		runNodes("succeeded", [
			{ step_key: "load", status: "reused" },
			{ step_key: "save", status: "not_started" },
		]),
	);
	await open();

	// Act
	await userEvent.click(await outputOf(/^Load step load, Reused/));

	// Assert
	expect(await card("load")).toBeVisible();
});

test("marks an output out of date after an edit above it", async () => {
	// Arrange
	serveRun();
	await open();
	const solve = await card("solve");
	expect(within(solve).queryByText(/before your edit/)).toBeNull();

	// Act
	editLoad();

	// Assert
	expect(
		await within(await card("solve")).findByText("before your edit to load"),
	).toHaveClass("text-warning-text");
	expect(await card("solve")).toHaveClass("opacity-75");
});

test("compares with the version the run ran", async () => {
	// Arrange
	const versions: (string | null)[] = [];
	const v6 = storedWorkflow(
		"raise-gas",
		setArgument(RAISE_GAS, "raise", "p_nom", { $add: 10 }, false),
		6,
	);
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			versions.push(version);
			return version === v6.version.version_id ? v6 : V7;
		}),
	);
	serveRun(
		undefined,
		undefined,
		workflowRun({ workflow_version_id: v6.version.version_id }),
	);
	await open();
	await card("solve");

	// Act
	await userEvent.click(await outputOf(/^Change step raise, Succeeded/));

	// Assert
	expect(
		await within(await card("raise")).findByText("before your edit to raise"),
	).toBeVisible();
	expect(versions).toContain(v6.version.version_id);
	expect(
		within(await card("solve")).getByText("before your edit to raise"),
	).toBeVisible();
});

test("marks nothing when the run's version cannot be read", async () => {
	// Arrange
	const versions: (string | null)[] = [];
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			versions.push(version);
			if (version !== null)
				throw refusal(
					404,
					"version-not-found",
					"raise-gas has no version raise-gas-v6.",
				);
			return V7;
		}),
	);
	serveRun(
		undefined,
		undefined,
		workflowRun({ workflow_version_id: "raise-gas-v6" }),
	);
	await open();
	await card("solve");
	await waitFor(() => expect(versions).toContain("raise-gas-v6"));

	// Act
	editLoad();
	await userEvent.click(await outputOf(/^Change step raise, Succeeded/));

	// Assert
	const raise = await card("raise");
	expect(within(raise).queryByText(/before your edit/)).toBeNull();
	expect(
		within(await card("solve")).queryByText(/before your edit/),
	).toBeNull();
});

test("shows no status or output for a step moved to another loop while the run's version cannot be read", async () => {
	// Arrange
	const [load, loop, save] = RAISE_GAS.steps;
	const raise = loop?.kind === "loop_until" ? loop.body.at(-1) : undefined;
	if (
		load === undefined ||
		loop?.kind !== "loop_until" ||
		raise === undefined ||
		save === undefined
	)
		throw new Error("RAISE_GAS has three top-level nodes");
	const moved = storedWorkflow(
		"raise-gas",
		{
			...RAISE_GAS,
			steps: [
				load,
				{ ...loop, body: loop.body.slice(0, -1) },
				{
					kind: "loop_until",
					id: "other-loop",
					max_passes: 3,
					on_limit: "stop",
					body: [raise],
				},
				save,
			],
		},
		7,
	);
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw refusal(
					404,
					"version-not-found",
					"raise-gas has no version raise-gas-v6.",
				);
			return moved;
		}),
	);
	serveRun(
		undefined,
		undefined,
		workflowRun({ workflow_version_id: "raise-gas-v6" }),
	);

	// Act
	await open();
	await card("solve");
	await waitFor(() => expect(requested).toContain("load"));

	// Assert
	expect(await pill(/^Change step raise/)).not.toHaveAccessibleName(
		/Succeeded/,
	);
	expect(requested).not.toContain("other-loop/1/raise");
});

test("shows no card while the preview is refused", async () => {
	// Arrange
	serveRun(undefined, () =>
		refusal(
			410,
			"step-output-expired",
			"This run no longer keeps the output of its steps.",
		),
	);

	// Act
	await open();
	await waitFor(() => expect(requested).toContain("raise-loop/3/solve"));
	await pill(/^Solve step solve/);

	// Assert
	expect(noCard("solve")).toBeNull();
});

test("draws no card in an earlier version", async () => {
	// Arrange
	const v1 = storedWorkflow("raise-gas", RAISE_GAS, 1);
	server.use(
		getGetWorkflowMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === null ? V7 : v1,
		),
	);
	serveRun();

	// Act
	await open(`?version=${v1.version.version_id}`);
	await screen.findByText(/Viewing version 1/);
	await pill(/^Solve step solve$/);

	// Assert
	expect(noCard("solve")).toBeNull();
	expect(requested).toEqual([]);
});

test("runs to the picked pass from the toolbar", async () => {
	// Arrange
	const sent: unknown[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push(await request.json());
			return workflowRun({ status: "queued", finished_at: null });
		}),
	);
	serveRun();
	await open();
	await card("solve");
	const passes = await screen.findByRole("group", {
		name: "Passes of raise-loop",
	});
	await userEvent.click(within(passes).getByRole("button", { name: "2" }));
	const solve = await pill(/^Solve step solve, Infeasible/);

	// Act
	await userEvent.click(
		within(solve).getByRole("button", { name: "Run to here" }),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({ up_to: "raise-loop/2/solve" });
});

test("shows a list's whole numbers as written, and says when it was cut", async () => {
	// Arrange
	serveRun(undefined, (key) =>
		key.endsWith("solve")
			? stepPreview(key, { value: { years: [2030, 2040] }, is_cut: true })
			: stepPreview(key),
	);

	// Act
	await open();
	const solve = await card("solve");

	// Assert
	expect(within(solve).getByText("2030")).toBeVisible();
	expect(within(solve).getByText("2040")).toBeVisible();
	expect(
		within(solve).getByText("Lists are cut to their first 10 items."),
	).toBeVisible();
});

test("links a saved network to the version the run saved", async () => {
	// Arrange
	serveRun(
		{
			...ENDED,
			nodes: ENDED.nodes.map((node) =>
				node.step_key === "save" ? { ...node, status: "succeeded" } : node,
			),
		},
		(key) =>
			key === "save"
				? stepPreview(key, {
						value: { project: "Demo", name: "raised", version_id: "v-9" },
					})
				: stepPreview(key),
	);

	// Act
	await open();
	const save = await card("save");

	// Assert
	expect(
		within(save).getByRole("link", { name: "Demo / raised" }),
	).toHaveAttribute("href", "/projects/Demo/networks/raised/versions/v-9");
});

test("leaves the selection alone when plain text in a looped step's output is clicked", async () => {
	// Arrange
	serveRun();
	const { router } = await open("?step=solve");
	const solve = await card("solve");

	// Act
	await userEvent.click(within(solve).getByText("is feasible"));

	// Assert
	expect(router.state.location.search).toEqual({ step: "solve" });
});
