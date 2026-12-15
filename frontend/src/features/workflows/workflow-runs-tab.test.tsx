import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { getListWorkflowRunsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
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
import { beforeEach, expect, test } from "vitest";
import {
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
	runSteps,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V5 = storedWorkflow("raise-gas", RAISE_GAS, 5);
const V6 = storedWorkflow("raise-gas", RAISE_GAS, 6);
const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const MINUTE = 60_000;

const ranAgo = (
	id: string,
	minutes: number,
	extra: Partial<WorkflowRun>,
): WorkflowRun => {
	const started = Date.now() - minutes * MINUTE;
	return workflowRun({
		id,
		submitted_at: new Date(started - 1_000).toISOString(),
		started_at: new Date(started).toISOString(),
		finished_at: new Date(started + 121_000).toISOString(),
		...extra,
	});
};

const R4 = ranAgo("a4a4a4a4-0000-4000-8000-000000000004", 12, {
	workflow_version_id: V7.version.version_id,
	status: "succeeded",
});
const R3 = ranAgo("b3b3b3b3-0000-4000-8000-000000000003", 3 * 60, {
	workflow_version_id: V6.version.version_id,
	status: "stopped",
	note: "after 'raise-loop/2'",
});
const R2 = ranAgo("c2c2c2c2-0000-4000-8000-000000000002", 24 * 60, {
	workflow_version_id: V6.version.version_id,
	status: "cancelled",
	finished_at: new Date(Date.now() - 24 * 60 * MINUTE + 4_000).toISOString(),
});
const R1 = ranAgo("d1d1d1d1-0000-4000-8000-000000000001", 3 * 24 * 60, {
	workflow_version_id: V5.version.version_id,
	status: "failed",
	note: "Solver error",
});

const RUNS = [R4, R3, R2, R1];

const olderRun = (index: number) =>
	ranAgo(
		`e${String(index).padStart(7, "0")}-0000-4000-8000-000000000000`,
		5 * 24 * 60 + index,
		{
			status: "succeeded",
		},
	);

function serveRuns(runs: WorkflowRun[], total = runs.length) {
	server.use(
		getListWorkflowRunsMockHandler(({ request }) => {
			const url = new URL(request.url);
			const offset = Number(url.searchParams.get("offset") ?? 0);
			const limit = Number(url.searchParams.get("limit") ?? 10);
			return {
				items: runs.slice(offset, offset + limit),
				total,
				limit,
				offset,
			};
		}),
		getGetWorkflowRunMockHandler(({ params }) => {
			const found = runs.find((run) => run.id === params.id);
			if (found === undefined) throw new Error(`No run ${params.id}`);
			return found;
		}),
		getGetWorkflowRunGraphMockHandler(({ params }) =>
			runGraph(RAISE_GAS, { id: params.id }),
		),
		getListWorkflowRunNodesMockHandler(({ params }) =>
			runNodes(
				runs.find((run) => run.id === params.id)?.status ?? "succeeded",
				[{ step_key: "load", status: "succeeded" }],
			),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
}

const open = (search: string) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const earlierRuns = () => screen.findByRole("list", { name: "Earlier runs" });

const rows = async () => within(await earlierRuns()).findAllByRole("link");

const row = async (index: number) => {
	const found = (await rows())[index];
	if (found === undefined) throw new Error(`No row ${index}`);
	return found;
};

beforeEach(() => {
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return (
				[V5, V6, V7].find((each) => each.version.version_id === asked) ?? V7
			);
		}),
		getListWorkflowVersionsMockHandler({
			items: [V5.version, V6.version, V7.version],
		}),
	);
	serveRuns(RUNS);
});

test("lists the earlier runs under the run actions", async () => {
	// Act
	await open("?tab=runs");

	// Assert
	const tab = await screen.findByRole("tabpanel", { name: "Runs" });
	expect(
		await within(tab).findByRole("button", { name: /^Save and run/ }),
	).toBeVisible();
	expect(within(tab).getByText("Earlier runs")).toBeVisible();
	await waitFor(async () =>
		expect((await rows()).map((row) => row.textContent)).toEqual([
			"a4a4a4a4v7Succeeded · 2m 1s12m ago",
			"b3b3b3b3v6Stopped · after 'raise-loop/2'3h ago",
			"c2c2c2c2v6Cancelled · 4s1d ago",
			"d1d1d1d1v5Failed · Solver error3d ago",
		]),
	);
	expect(within(await row(0)).getByText("a4a4a4a4")).toHaveClass("font-mono");
});

test("marks the run on the canvas", async () => {
	// Act
	await open("?tab=runs");

	// Assert
	await waitFor(async () =>
		expect(await row(0)).toHaveAttribute("aria-current", "page"),
	);
	expect(await row(2)).not.toHaveAttribute("aria-current");

	// Act
	await userEvent.click(await row(2));

	// Assert
	await waitFor(async () =>
		expect(await row(2)).toHaveAttribute("aria-current", "page"),
	);
	expect(await row(0)).not.toHaveAttribute("aria-current");
});

test("opens a run from its row", async () => {
	// Arrange
	const { router } = await open("?tab=runs");

	// Act
	await userEvent.click(await row(1));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toMatchObject({
			run: R3.id,
			tab: "runs",
		}),
	);
	expect(
		await screen.findByRole("status", { name: "Viewing run b3b3b3b3" }),
	).toBeVisible();
});

test("shows no version for a run of no stored version", async () => {
	// Arrange
	serveRuns([{ ...R4, workflow_version_id: null }]);

	// Act
	await open("?tab=runs");

	// Assert
	await waitFor(async () =>
		expect(await row(0)).toHaveTextContent("Succeeded"),
	);
	expect(await row(0)).not.toHaveTextContent("v7");
});

test("shows the runs loading, and failing with Try again", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let isFailing = true;
	server.use(
		getListWorkflowRunsMockHandler(async () => {
			await held;
			if (isFailing)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				);
			return { items: RUNS, total: RUNS.length, limit: 10, offset: 0 };
		}),
	);
	await open("?tab=runs");
	const tab = await screen.findByRole("tabpanel", { name: "Runs" });

	// Assert
	await waitFor(() =>
		expect(tab.querySelectorAll("[data-slot=skeleton]")).toHaveLength(3),
	);

	// Act
	release();

	// Assert
	expect(
		await within(tab).findByText("Could not load the runs. Try again."),
	).toBeVisible();

	// Act
	isFailing = false;
	await userEvent.click(within(tab).getByRole("button", { name: "Try again" }));

	// Assert
	expect(await rows()).toHaveLength(4);
});

test("shows older runs", async () => {
	// Arrange
	const runs = [
		...RUNS,
		...Array.from({ length: 19 }, (_, index) => olderRun(index + 1)),
	];
	serveRuns(runs, 23);
	await open("?tab=runs");
	await waitFor(async () => expect(await rows()).toHaveLength(10));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);

	// Assert
	await waitFor(async () => expect(await rows()).toHaveLength(20));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);

	// Assert
	await waitFor(async () => expect(await rows()).toHaveLength(23));
	expect(screen.queryByRole("button", { name: "Show older runs" })).toBeNull();
});

test("keeps every older run listed when a new run starts", async () => {
	// Arrange
	const runs = [
		...RUNS,
		...Array.from({ length: 19 }, (_, index) => olderRun(index + 1)),
	];
	serveRuns(runs, 23);
	const { queryClient } = await open("?tab=runs");
	await waitFor(async () => expect(await rows()).toHaveLength(10));
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);
	await waitFor(async () => expect(await rows()).toHaveLength(20));

	// Act
	runs.unshift(
		ranAgo("f9f9f9f9-0000-4000-8000-000000000009", 1, {
			workflow_version_id: V7.version.version_id,
			status: "succeeded",
		}),
	);
	serveRuns(runs, 24);
	await queryClient.invalidateQueries({
		queryKey: getListWorkflowRunsQueryKey("Demo", {
			workflow: "raise-gas",
			limit: 10,
		}),
	});

	// Assert
	const list = await earlierRuns();
	await within(list).findByText("f9f9f9f9");
	await waitFor(() => expect(within(list).getByText("e0000006")).toBeVisible());
	expect(within(list).getAllByRole("link")).toHaveLength(20);
});

test("keeps every older run listed when a run starts while the first older page is being read", async () => {
	// Arrange
	const runs = [
		...RUNS,
		...Array.from({ length: 19 }, (_, index) => olderRun(index + 1)),
	];
	serveRuns(runs, 23);
	const { queryClient } = await open("?tab=runs");
	await waitFor(async () => expect(await rows()).toHaveLength(10));
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let isFirstOlder = true;
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			const url = new URL(request.url);
			const offset = Number(url.searchParams.get("offset") ?? 0);
			const limit = Number(url.searchParams.get("limit") ?? 10);
			const page = {
				items: runs.slice(offset, offset + limit),
				total: runs.length,
				limit,
				offset,
			};
			if (offset === 10 && isFirstOlder) {
				isFirstOlder = false;
				await held;
			}
			return page;
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);

	// Act
	runs.unshift(
		ranAgo("f9f9f9f9-0000-4000-8000-000000000009", 1, {
			workflow_version_id: V7.version.version_id,
			status: "succeeded",
		}),
	);
	await queryClient.invalidateQueries({
		queryKey: getListWorkflowRunsQueryKey("Demo", {
			workflow: "raise-gas",
			limit: 10,
		}),
	});
	const list = await earlierRuns();
	await within(list).findByText("f9f9f9f9");
	release();

	// Assert
	await waitFor(() =>
		expect(within(list).getAllByRole("link")).toHaveLength(20),
	);
	expect(within(list).getByText("e0000006")).toBeVisible();
});

test("reads older runs afresh when the Runs tab opens again", async () => {
	// Arrange
	const runs = [
		...RUNS,
		...Array.from({ length: 19 }, (_, index) => olderRun(index + 1)),
	];
	serveRuns(runs, 23);
	const { queryClient } = await open("?tab=runs");
	await waitFor(async () => expect(await rows()).toHaveLength(10));
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);
	await waitFor(async () => expect(await rows()).toHaveLength(20));
	await userEvent.click(screen.getByRole("tab", { name: "Output" }));
	runs.unshift(
		ranAgo("f9f9f9f9-0000-4000-8000-000000000009", 1, {
			workflow_version_id: V7.version.version_id,
			status: "succeeded",
		}),
	);
	serveRuns(runs, 24);
	await queryClient.invalidateQueries({
		queryKey: getListWorkflowRunsQueryKey("Demo", {
			workflow: "raise-gas",
			limit: 10,
		}),
	});

	// Act
	await userEvent.click(screen.getByRole("tab", { name: "Runs" }));
	const list = await earlierRuns();
	await within(list).findByText("f9f9f9f9");
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);

	// Assert
	await waitFor(() => expect(within(list).getByText("e0000006")).toBeVisible());
	expect(within(list).getAllByRole("link")).toHaveLength(20);
});

test("offers older runs again when they fail to load", async () => {
	// Arrange
	const runs = [
		...RUNS,
		...Array.from({ length: 19 }, (_, index) => olderRun(index + 1)),
	];
	serveRuns(runs, 23);
	let isFailing = true;
	server.use(
		getListWorkflowRunsMockHandler(({ request }) => {
			const offset = Number(new URL(request.url).searchParams.get("offset"));
			if (offset > 0 && isFailing)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				);
			return {
				items: runs.slice(offset, offset + 10),
				total: 23,
				limit: 10,
				offset,
			};
		}),
	);
	await open("?tab=runs");
	await waitFor(async () => expect(await rows()).toHaveLength(10));
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);

	// Act
	isFailing = false;
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);

	// Assert
	await waitFor(async () => expect(await rows()).toHaveLength(20));
});

test("offers a retry when older runs already read fail to read again", async () => {
	// Arrange
	const runs = [
		...RUNS,
		...Array.from({ length: 19 }, (_, index) => olderRun(index + 1)),
	];
	let isFailing = false;
	let failures = 0;
	const serve = () =>
		server.use(
			getListWorkflowRunsMockHandler(({ request }) => {
				const offset = Number(new URL(request.url).searchParams.get("offset"));
				if (offset > 0 && isFailing) {
					failures += 1;
					throw HttpResponse.json(
						{ type: "about:blank", title: "Server error", status: 500 },
						{ status: 500 },
					);
				}
				return {
					items: runs.slice(offset, offset + 10),
					total: runs.length,
					limit: 10,
					offset,
				};
			}),
		);
	serve();
	const { queryClient } = await open("?tab=runs");
	await waitFor(async () => expect(await rows()).toHaveLength(10));
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);
	await waitFor(async () => expect(await rows()).toHaveLength(20));
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);
	await waitFor(async () => expect(await rows()).toHaveLength(23));
	isFailing = true;
	runs.unshift(
		ranAgo("f9f9f9f9-0000-4000-8000-000000000009", 1, {
			workflow_version_id: V7.version.version_id,
			status: "succeeded",
		}),
	);

	// Act
	await queryClient.invalidateQueries({
		queryKey: getListWorkflowRunsQueryKey("Demo", {
			workflow: "raise-gas",
			limit: 10,
		}),
	});
	await waitFor(() => expect(failures).toBeGreaterThan(0));
	isFailing = false;
	await userEvent.click(
		await screen.findByRole("button", { name: "Show older runs" }),
	);

	// Assert
	await waitFor(async () => expect(await rows()).toHaveLength(24));
});

test("lists the runs without the run actions in an earlier version", async () => {
	// Act
	await open(`?tab=runs&version=${V6.version.version_id}`);

	// Assert
	await screen.findByText(/Viewing version 6/);
	expect(await rows()).toHaveLength(4);
	const tab = screen.getByRole("tabpanel", { name: "Runs" });
	expect(
		within(tab).queryByRole("button", { name: /Save and run/ }),
	).toBeNull();
});

test("disables the run actions while a run is live, in any view", async () => {
	// Arrange
	const live = ranAgo("f5f5f5f5-0000-4000-8000-000000000005", 1, {
		status: "running",
		finished_at: null,
	});
	serveRuns([live, ...RUNS]);

	// Act
	await open(`?tab=runs&run=${R2.id}`);

	// Assert
	await screen.findByRole("status", { name: "Viewing run c2c2c2c2" });
	const tab = screen.getByRole("tabpanel", { name: "Runs" });
	const save = await within(tab).findByRole("button", {
		name: /^Save and run/,
	});
	await waitFor(() => expect(save).toBeDisabled());
});
