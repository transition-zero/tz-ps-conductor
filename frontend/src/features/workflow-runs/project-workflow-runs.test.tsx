import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import {
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetWorkflowRunMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	capabilities,
	network,
	networkPage,
	project,
	projectPage,
	workflowRun,
	workflowRunPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

function arrangeDemo() {
	const demo = project("Demo");
	server.use(
		getListProjectsMockHandler(projectPage([project("_unassigned"), demo])),
		getGetProjectMockHandler(demo),
		getListNetworksMockHandler(
			networkPage([network("Demo", "short-of-supply")]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
	);
}

function arrangeRuns(runs: WorkflowRun[]) {
	const asked: URL[] = [];
	server.use(
		getListWorkflowRunsMockHandler(({ request }) => {
			asked.push(new URL(request.url));
			return workflowRunPage(runs);
		}),
	);
	return asked;
}

function runsSection() {
	return screen.findByRole("region", { name: "Workflow runs" });
}

async function shownRuns() {
	const section = await runsSection();
	return within(section).findAllByRole("listitem");
}

function runNames(rows: HTMLElement[]) {
	return rows.map((row) => within(row).getByRole("link").textContent);
}

test("the project page lists its workflow runs in the order the server answers, newest first", async () => {
	// Arrange
	arrangeDemo();
	const asked = arrangeRuns([
		workflowRun("run-3", { name: "raise-gas" }),
		workflowRun("run-2", { name: "check-gas" }),
		workflowRun("run-1", { name: "base-case" }),
	]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	expect(runNames(await shownRuns())).toEqual([
		"raise-gas",
		"check-gas",
		"base-case",
	]);
	expect(asked[0]?.pathname).toBe("/api/projects/Demo/workflow-runs");
	expect(asked[0]?.searchParams.get("offset")).toBe("0");
});

test("a workflow run opens its run page", async () => {
	// Arrange
	arrangeDemo();
	const run = workflowRun("3f2a9c0d5e", { name: "raise-gas" });
	arrangeRuns([run]);
	server.use(getGetWorkflowRunMockHandler(run));
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Demo",
	});
	const [row] = await shownRuns();

	// Act
	await userEvent.click(within(row as HTMLElement).getByRole("link"));

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "raise-gas" }),
	).toBeInTheDocument();
	expect(router.state.location.pathname).toBe("/workflow-runs/3f2a9c0d5e");
});

test("a workflow run has a workflow icon, and a network has none", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([workflowRun("run-2"), workflowRun("run-1")]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	for (const row of await shownRuns()) {
		expect(
			within(row).getByRole("img", { name: "Workflow run" }),
		).toBeInTheDocument();
	}
	const networkRow = await screen.findByTestId(
		gridTestId.rowNode("short-of-supply"),
	);
	expect(
		within(networkRow).queryByRole("img", { name: "Workflow run" }),
	).not.toBeInTheDocument();
});

test("the list shows no run id", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([workflowRun("3f2a9c0d5e", { name: "raise-gas" })]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	await shownRuns();
	expect(await runsSection()).not.toHaveTextContent("3f2a9c0d5e");
});

test("each run shows its status", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([
		workflowRun("run-6", { status: "queued", started_at: null }),
		workflowRun("run-5", { status: "running" }),
		workflowRun("run-4", { status: "succeeded" }),
		workflowRun("run-3", { status: "not_converged" }),
		workflowRun("run-2", { status: "failed" }),
		workflowRun("run-1", { status: "cancelled" }),
		workflowRun("run-0", { status: "stopped" }),
	]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	const rows = await shownRuns();
	const words = [
		"Queued",
		"Running",
		"Succeeded",
		"Not converged",
		"Failed",
		"Cancelled",
		"Stopped",
	];
	expect(rows).toHaveLength(words.length);
	words.forEach((word, index) => {
		expect(rows[index]).toHaveTextContent(word);
	});
});

test("a run shows when it started, and how long it took once it ended", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([
		workflowRun("run-4", {
			status: "queued",
			submitted_at: "2026-11-21T08:30:00Z",
			started_at: null,
		}),
		workflowRun("run-3", {
			status: "running",
			started_at: "2026-11-20T09:00:01Z",
		}),
		workflowRun("run-2", {
			status: "failed",
			started_at: "2026-11-19T15:00:01Z",
			finished_at: "2026-11-19T15:00:01.400Z",
		}),
		workflowRun("run-1", {
			status: "succeeded",
			started_at: "2026-11-19T14:00:01Z",
			finished_at: "2026-11-19T14:04:13Z",
		}),
	]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	const [queued, running, quick, ended] = await shownRuns();
	expect(queued).toHaveTextContent("21 Nov 2026 08:30:00");
	expect(running).toHaveTextContent("20 Nov 2026 09:00:01");
	expect(quick).toHaveTextContent("19 Nov 2026 15:00:01 · took 0.4s");
	expect(ended).toHaveTextContent("19 Nov 2026 14:00:01 · took 4m 12s");
	expect(queued).not.toHaveTextContent("took");
	expect(running).not.toHaveTextContent("took");
});

test("a run with no name says so", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([workflowRun("run-1", { name: null })]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	expect(runNames(await shownRuns())).toEqual(["Unnamed run"]);
});

function arrangeTwelveRuns(project = "Demo") {
	const runs = Array.from({ length: 12 }, (_, index) =>
		workflowRun(`run-${12 - index}`, { name: `run ${12 - index}`, project }),
	);
	const offsets: string[] = [];
	server.use(
		getListWorkflowRunsMockHandler(({ request, params: path }) => {
			const query = new URL(request.url).searchParams;
			const offset = Number(query.get("offset"));
			const limit = Number(query.get("limit"));
			offsets.push(`${path.project} ${offset}`);
			return workflowRunPage(runs.slice(offset, offset + limit), {
				total: runs.length,
				offset,
			});
		}),
	);
	return offsets;
}

async function runPager() {
	const section = await runsSection();
	return within(section).findByRole("navigation", {
		name: "Pages of workflow runs",
	});
}

async function shownRunNames() {
	return runNames(await shownRuns());
}

test("Next shows the next page of runs", async () => {
	// Arrange
	arrangeDemo();
	const offsets = arrangeTwelveRuns();
	await renderWithRouter({ initialLocation: "/projects/Demo" });
	const pager = await runPager();
	expect(pager).toHaveTextContent("1 to 10 of 12");

	// Act
	await userEvent.click(within(pager).getByRole("button", { name: "Next" }));

	// Assert
	await waitFor(async () =>
		expect(await shownRunNames()).toEqual(["run 2", "run 1"]),
	);
	expect(pager).toHaveTextContent("11 to 12 of 12");
	expect(within(pager).getByRole("button", { name: "Next" })).toBeDisabled();
	expect(offsets).toEqual(["Demo 0", "Demo 10"]);
});

test("Previous shows the page before", async () => {
	// Arrange
	arrangeDemo();
	arrangeTwelveRuns();
	await renderWithRouter({ initialLocation: "/projects/Demo" });
	const pager = await runPager();
	await userEvent.click(within(pager).getByRole("button", { name: "Next" }));
	await waitFor(() => expect(pager).toHaveTextContent("11 to 12 of 12"));

	// Act
	await userEvent.click(
		within(pager).getByRole("button", { name: "Previous" }),
	);

	// Assert
	await waitFor(() => expect(pager).toHaveTextContent("1 to 10 of 12"));
	expect((await shownRunNames())[0]).toBe("run 12");
});

test("a page that cannot be read keeps Previous, which shows the page before", async () => {
	// Arrange
	arrangeDemo();
	arrangeTwelveRuns();
	server.use(
		http.get("*/projects/:project/workflow-runs", ({ request }) =>
			new URL(request.url).searchParams.get("offset") === "10"
				? problemResponse(
						503,
						"storage-unavailable",
						"The store is unreachable.",
					)
				: undefined,
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Demo" });
	await userEvent.click(
		within(await runPager()).getByRole("button", { name: "Next" }),
	);
	await within(await runsSection()).findByText(
		"The workflow runs could not be read.",
	);

	// Act
	await userEvent.click(
		within(await runPager()).getByRole("button", { name: "Previous" }),
	);

	// Assert
	await waitFor(async () =>
		expect(await runPager()).toHaveTextContent("1 to 10 of 12"),
	);
	expect((await shownRunNames())[0]).toBe("run 12");
});

test("another project's runs open at their first page", async () => {
	// Arrange
	arrangeDemo();
	const offsets = arrangeTwelveRuns();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Demo",
	});
	const pager = await runPager();
	await userEvent.click(within(pager).getByRole("button", { name: "Next" }));
	await waitFor(() => expect(pager).toHaveTextContent("11 to 12 of 12"));
	server.use(getGetProjectMockHandler(project("Iberia")));

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Iberia" },
		}),
	);

	// Assert
	await waitFor(async () =>
		expect(await runPager()).toHaveTextContent("1 to 10 of 12"),
	);
	expect(offsets.filter((asked) => asked.startsWith("Iberia"))).toEqual([
		"Iberia 0",
	]);
});

test("one page of runs shows no pager", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([workflowRun("run-1")]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	const section = await runsSection();
	await shownRuns();
	expect(within(section).queryByRole("navigation")).not.toBeInTheDocument();
});

test("a project with no workflow runs shows no Workflow runs section", async () => {
	// Arrange
	arrangeDemo();
	const asked = arrangeRuns([]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("short-of-supply")),
	).toBeInTheDocument();
	await waitFor(() => expect(asked).toHaveLength(1));
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Workflow runs" }),
		).not.toBeInTheDocument(),
	);
});

test("a list that cannot be read says so, and the networks still show", async () => {
	// Arrange
	arrangeDemo();
	server.use(
		http.get("*/projects/:project/workflow-runs", () =>
			problemResponse(503, "storage-unavailable", "The store is unreachable."),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	expect(
		await within(await runsSection()).findByText(
			"The workflow runs could not be read.",
		),
	).toBeInTheDocument();
	expect(
		await screen.findByTestId(gridTestId.rowNode("short-of-supply")),
	).toBeInTheDocument();
});

function arrangeKeptRuns(keptRuns: "latest" | "every") {
	server.use(getGetCapabilitiesMockHandler(capabilities("kept", keptRuns)));
}

test("the runs say that only the latest run of each workflow is kept", async () => {
	// Arrange
	arrangeDemo();
	arrangeKeptRuns("latest");
	arrangeRuns([workflowRun("run-1")]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	expect(await runsSection()).toHaveTextContent(
		"Only the latest run of each workflow is kept, for 30 days.",
	);
});

test("where every run is kept the runs say nothing about what is kept", async () => {
	// Arrange
	arrangeDemo();
	arrangeKeptRuns("every");
	arrangeRuns([workflowRun("run-1")]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	await shownRuns();
	expect(await runsSection()).not.toHaveTextContent(
		"keeps only the latest run",
	);
});

test("an ended run says the day it is kept until", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([
		workflowRun("run-1", {
			status: "succeeded",
			finished_at: "2026-11-20T09:05:00Z",
			expires_at: "2026-12-20T09:05:00Z",
		}),
	]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	const [row] = await shownRuns();
	expect(row).toHaveTextContent("kept until 20 Dec 2026");
});

test("a run that has not ended says nothing about being kept", async () => {
	// Arrange
	arrangeDemo();
	arrangeRuns([workflowRun("run-1", { status: "running" })]);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	const [row] = await shownRuns();
	expect(row).not.toHaveTextContent("kept until");
});
