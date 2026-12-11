import { getGetComponentColumnsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Run,
	RunMethod,
	SolveOptionGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCancelRunMockHandler,
	getCreateRunMockHandler,
	getGetRunLogMockHandler,
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { recentRunsQueryOptions } from "@/features/runs/utils";
import { buildColumnsBody, networkMap } from "@/test/network-map";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const SOLVE = "/projects/gb/networks/zonal/solve";
const PYPSA: SolveOptionGroup = { slug: "pypsa", label: "PyPSA" };

const METHODS = [
	{
		name: "optimize",
		label: "Optimise",
		description: "Optimise the network.",
		preconditions: [],
		writes: "results",
		has_objective: true,
		is_offered: true,
		options: [
			{
				name: "solver",
				label: "Solver",
				value_type: "string",
				default: "highs",
				allowed_values: [
					{ value: "highs", label: "HiGHS" },
					{ value: "gurobi", label: "Gurobi" },
				],
				group: PYPSA,
				writes_inputs: false,
			},
		],
	},
] as RunMethod[];

function run(id: string, version: string, extra: Partial<Run> = {}): Run {
	return getGetRunResponseMock({
		id,
		status: "succeeded",
		method: "optimize",
		solve_params: {},
		objective: null,
		solve_seconds: null,
		error: null,
		failure_reason: null,
		output_version_id: null,
		warnings: [],
		submitted_at: "2026-11-25T09:00:00Z",
		network: { project: "gb", name: "zonal", version_id: version },
		...extra,
	}) as Run;
}

const EARLIER = run("earlier-run", "id4", {
	status: "failed",
	failure_reason: "infeasible",
});
const LATEST = run("latest-run", "id5", {
	submitted_at: "2026-11-25T15:20:00Z",
});

let listed: Run[];
let posted: boolean;

beforeEach(() => {
	listed = [LATEST, EARLIER];
	posted = false;
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				framework: "PyPSA",
				version_id: "id6",
				results_run_id: null,
				metadata: {},
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getListRunsMockHandler(({ request }) => {
			const limit = Number(new URL(request.url).searchParams.get("limit"));
			return {
				items: listed.slice(0, limit),
				total: listed.length,
				limit,
				offset: 0,
			};
		}),
		getGetRunMockHandler(({ params }) => {
			const found = listed.find((each) => each.id === params.id);
			if (found === undefined) throw new Error(`No run ${params.id}`);
			return found;
		}),
		getListFrameworkMethodsMockHandler({ items: METHODS }),
		getListNetworkMethodsMockHandler({
			version_id: "id6",
			items: [
				{
					name: "optimize",
					is_available: true,
					reason: null,
					warnings: [],
					detail: "This method can run on this version.",
				},
			],
		}),
		getCreateRunMockHandler(() => {
			posted = true;
			const started = run("started-run", "id6", {
				status: "queued",
				started_at: null,
				finished_at: null,
			});
			listed = [started, ...listed];
			return started;
		}),
	);
});

const runCard = () => screen.getByRole("region", { name: "Run" });

async function openRun(id: string) {
	const rendered = await renderWithRouter({
		initialLocation: `${SOLVE}?run=${id}`,
	});
	const card = await screen.findByRole("region", { name: "Run" });
	await waitFor(() => expect(card).not.toHaveAttribute("aria-busy"));
	return rendered;
}

test("?run= shows that run, under a note naming its version and the latest run's", async () => {
	// Act
	await openRun("earlier-run");

	// Assert
	expect(runCard()).toHaveAccessibleDescription("Failed · infeasible");
	expect(
		await screen.findByText("An earlier run, of v4. The latest run is of v5."),
	).toBeVisible();
	expect(
		screen.getByRole("link", { name: "Show the latest run" }),
	).toHaveAttribute("href", SOLVE);
});

test("Show the latest run clears ?run= and shows the latest run, with no note", async () => {
	// Arrange
	const { router } = await openRun("earlier-run");

	// Act
	await userEvent.click(
		await screen.findByRole("link", { name: "Show the latest run" }),
	);

	// Assert
	await waitFor(() =>
		expect(runCard()).toHaveAccessibleDescription("Succeeded"),
	);
	expect(router.state.location.href).toBe(SOLVE);
	expect(screen.queryByText(/^An earlier run/)).toBeNull();
});

test("?run= of the run the page would show anyway draws no note", async () => {
	// Act
	await openRun("latest-run");

	// Assert
	expect(runCard()).toHaveAccessibleDescription("Succeeded");
	await screen.findByRole("combobox", { name: "Method" });
	expect(screen.queryByText(/^An earlier run/)).toBeNull();
	expect(
		screen.queryByRole("link", { name: "Show the latest run" }),
	).toBeNull();
});

test("?run= of another network's run is not found", async () => {
	// Arrange
	server.use(
		getGetRunMockHandler(
			run("elsewhere", "id1", {
				network: { project: "gb", name: "nodal", version_id: "id1" },
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${SOLVE}?run=elsewhere` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("?run= of a run the server does not know is not found", async () => {
	// Arrange
	server.use(
		http.get("*/runs/:id", () =>
			HttpResponse.json(
				{ title: "Not Found", status: 404, detail: "No such run." },
				{ status: 404 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${SOLVE}?run=gone` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("an earlier run's card offers View visualisations on the version it wrote, and the page's Solve stays primary", async () => {
	// Arrange
	listed = [LATEST, run("earlier-run", "id4", { output_version_id: "id5" })];

	// Act
	await openRun("earlier-run");

	// Assert
	const results = await within(runCard()).findByRole("link", {
		name: "View visualisations",
	});
	expect(results).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5/visualisation",
	);
	expect(results).toHaveClass("border-border-strong");
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	expect(panel.getByRole("button", { name: "Solve" })).toHaveClass(
		"bg-primary",
	);
});

test("Solve on an earlier run's page shows the run it started, as the page with no run would", async () => {
	// Arrange
	const { router } = await openRun("earlier-run");
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	await panel.findByRole("combobox", { name: "Method" });

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(posted).toBe(true);
	await waitFor(() => expect(runCard()).toHaveAccessibleDescription("Queued"));
	expect(router.state.location.href).toBe(SOLVE);
});

test("a run submitted before its network was renamed shows on the network's page under its new name", async () => {
	// Arrange
	listed = [
		LATEST,
		run("renamed-run", "id4", {
			network: { project: "gb", name: "zonal-before", version_id: "id4" },
		}),
	];

	// Act
	await openRun("renamed-run");

	// Assert
	expect(runCard()).toHaveAccessibleDescription("Succeeded");
});

test("?run= of a run of the network that had this name before a rename is not found", async () => {
	// Arrange
	server.use(getGetRunMockHandler(run("before-rename", "id1")));

	// Act
	await renderWithRouter({ initialLocation: `${SOLVE}?run=before-rename` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a run that could not be read says so in the card, and Try again reads it again", async () => {
	// Arrange
	let down = true;
	server.use(
		http.get("*/runs/:id", ({ params }) =>
			down
				? HttpResponse.json(
						{ type: "/problems/unavailable", title: "Down", status: 503 },
						{ status: 503 },
					)
				: HttpResponse.json(listed.find((each) => each.id === params.id)),
		),
	);
	await renderWithRouter({ initialLocation: `${SOLVE}?run=earlier-run` });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	expect(await card.findByText("Could not read the run.")).toBeVisible();
	down = false;

	// Act
	await userEvent.click(card.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() =>
		expect(runCard()).toHaveAccessibleDescription("Failed · infeasible"),
	);
});

test("Solve on an earlier run's page leaves the user on the tab they are going to while it was sent", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let drawMap = () => {};
	const mapRead = new Promise<void>((resolve) => {
		drawMap = resolve;
	});
	server.use(
		getCreateRunMockHandler(async () => {
			await answered;
			const started = run("started-run", "id6", { status: "queued" });
			listed = [started, ...listed];
			return started;
		}),
		getGetComponentColumnsMockHandler(async ({ request }) => {
			await mapRead;
			return buildColumnsBody(
				{ ...networkMap({}), version_id: "id6" },
				new URL(request.url),
			);
		}),
	);
	const { router, queryClient } = await openRun("earlier-run");
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	await panel.findByRole("combobox", { name: "Method" });
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	void router.navigate({
		to: "/projects/$project/networks/$name/map",
		params: { project: "gb", name: "zonal" },
	});
	await waitFor(() => expect(router.state.status).toBe("pending"));

	// Act
	answer();
	await waitFor(() =>
		expect(
			queryClient
				.getQueryData(recentRunsQueryOptions("gb", "zonal").queryKey)
				?.items.map((each) => each.id),
		).toContain("started-run"),
	);
	drawMap();

	// Assert
	await waitFor(() => expect(router.state.status).toBe("idle"));
	expect(router.state.location.pathname).toBe(
		"/projects/gb/networks/zonal/map",
	);
});

test("a run cancelled from its own ?run= page is read again at once, not at its next poll", async () => {
	// Arrange
	const live = run("live-run", "id4", {
		status: "running",
		finished_at: null,
	});
	listed = [LATEST, live];
	let cancelledAt = Number.NaN;
	let readAfterCancel = Number.NaN;
	server.use(
		getCancelRunMockHandler(() => {
			const cancelled = { ...live, status: "cancelled" as const };
			listed = [LATEST, cancelled];
			cancelledAt = performance.now();
			return cancelled;
		}),
		getGetRunMockHandler(({ params }) => {
			if (Number.isNaN(readAfterCancel) && !Number.isNaN(cancelledAt))
				readAfterCancel = performance.now();
			return listed.find((each) => each.id === params.id) as Run;
		}),
	);
	await openRun("live-run");
	await userEvent.click(
		within(runCard()).getByRole("button", { name: "Cancel solve" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	await waitFor(() =>
		expect(runCard()).toHaveAccessibleDescription("Cancelled"),
	);
	expect(readAfterCancel - cancelledAt).toBeLessThan(RUN_POLL_MS / 2);
});

test("another network's run is not drawn while the page waits to learn whose it is", async () => {
	// Arrange
	const logReads: string[] = [];
	let logRead = () => {};
	const logRequested = new Promise<void>((resolve) => {
		logRead = resolve;
	});
	server.use(
		getGetRunMockHandler(run("before-rename", "id1")),
		getGetRunLogMockHandler(({ params }) => {
			logReads.push(String(params.id));
			logRead();
			return { lines: [], next_after: null, complete: true, attempt: null };
		}),
		getListRunsMockHandler(async ({ request }) => {
			const limit = Number(new URL(request.url).searchParams.get("limit"));
			// The network's whole list is read slowly, unless the run is drawn first.
			if (limit > 10) await Promise.race([logRequested, delay(1500)]);
			return {
				items: listed.slice(0, limit),
				total: listed.length,
				limit,
				offset: 0,
			};
		}),
	);

	const { router } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/map",
	});

	// Act
	await router.navigate({
		to: "/projects/$project/networks/$name/solve",
		params: { project: "gb", name: "zonal" },
		search: { run: "before-rename" },
	});

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
	expect(logReads).toEqual([]);
});

test("a run whose network's runs could not be read is drawn, as nothing says it is another network's", async () => {
	// Arrange
	server.use(
		http.get("*/runs", ({ request }) => {
			const limit = Number(new URL(request.url).searchParams.get("limit"));
			if (limit > 10)
				return HttpResponse.json(
					{ type: "/problems/unavailable", title: "Down", status: 503 },
					{ status: 503 },
				);
			return HttpResponse.json({
				items: listed.slice(0, limit),
				total: listed.length,
				limit,
				offset: 0,
			});
		}),
	);

	// Act
	await openRun("earlier-run");

	// Assert
	expect(runCard()).toHaveAccessibleDescription("Failed · infeasible");
	expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
});

test("Cancel solve from the card of a live run older than the recent runs cancels it", async () => {
	// Arrange
	const old = run("old-live-run", "id3", {
		status: "running",
		finished_at: null,
		submitted_at: "2026-11-24T09:00:00Z",
	});
	const cancelled: string[] = [];
	listed = [
		...Array.from({ length: 10 }, (_, at) =>
			run(`newer-${at}`, "id5", { submitted_at: "2026-11-25T12:00:00Z" }),
		),
		old,
	];
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return { ...old, status: "cancelled" };
		}),
	);
	await openRun("old-live-run");
	await userEvent.click(
		within(runCard()).getByRole("button", { name: "Cancel solve" }),
	);

	// Act
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	await waitFor(() => expect(cancelled).toEqual(["old-live-run"]));
});

test("?run= reads the recent runs afresh, so a run started since they were read is the latest the note names", async () => {
	// Arrange
	const { router } = await openRun("latest-run");
	listed = [
		run("newer-run", "id6", { submitted_at: "2026-11-25T16:00:00Z" }),
		...listed,
	];

	// Act
	await router.navigate({
		to: "/projects/$project/networks/$name/solve",
		params: { project: "gb", name: "zonal" },
		search: { run: "earlier-run" },
	});

	// Assert
	expect(
		await screen.findByText("An earlier run, of v4. The latest run is of v6."),
	).toBeVisible();
});

test("a finished run newer than the run in progress is not called earlier", async () => {
	// Arrange
	listed = [
		run("newer-run", "id6", { submitted_at: "2026-11-25T16:00:00Z" }),
		run("live-run", "id5", {
			status: "running",
			finished_at: null,
			submitted_at: "2026-11-25T15:00:00Z",
		}),
	];

	// Act
	await openRun("newer-run");

	// Assert
	expect(
		await screen.findByText(
			"Not the run in progress. The run in progress is of v5.",
		),
	).toBeVisible();
	expect(
		screen.getByRole("link", { name: "Show the run in progress" }),
	).toHaveAttribute("href", SOLVE);
});

test("Solve on an earlier run's page leaves the user on another run they opened while it was sent", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getCreateRunMockHandler(async () => {
			await answered;
			const started = run("started-run", "id6", { status: "queued" });
			listed = [started, ...listed];
			return started;
		}),
	);
	const { router, queryClient } = await openRun("earlier-run");
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	await panel.findByRole("combobox", { name: "Method" });
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));
	await router.navigate({
		to: "/projects/$project/networks/$name/solve",
		params: { project: "gb", name: "zonal" },
		search: { run: "latest-run" },
	});

	// Act
	answer();
	await waitFor(() =>
		expect(
			queryClient
				.getQueryData(recentRunsQueryOptions("gb", "zonal").queryKey)
				?.items.map((each) => each.id),
		).toContain("started-run"),
	);

	// Assert
	await waitFor(() => expect(router.state.status).toBe("idle"));
	expect(router.state.location.href).toBe(`${SOLVE}?run=latest-run`);
});

test("Cancel solve from a ?run= card works though the recent runs could not be read", async () => {
	// Arrange
	const live = run("live-run", "id4", {
		status: "running",
		finished_at: null,
	});
	listed = [LATEST, live];
	const cancelled: string[] = [];
	server.use(
		http.get("*/runs", ({ request }) => {
			const limit = Number(new URL(request.url).searchParams.get("limit"));
			if (limit <= 10)
				return HttpResponse.json(
					{ type: "/problems/unavailable", title: "Down", status: 503 },
					{ status: 503 },
				);
			return HttpResponse.json({
				items: listed,
				total: listed.length,
				limit,
				offset: 0,
			});
		}),
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return { ...live, status: "cancelled" };
		}),
	);
	await openRun("live-run");
	await userEvent.click(
		within(runCard()).getByRole("button", { name: "Cancel solve" }),
	);

	// Act
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	await waitFor(() => expect(cancelled).toEqual(["live-run"]));
});

test("the note names the run in progress's version without waiting for the shown run's", async () => {
	// Arrange
	let readShown = () => {};
	const shownRead = new Promise<void>((resolve) => {
		readShown = resolve;
	});
	onTestFinished(() => readShown());
	listed = [
		run("newer-run", "id6", { submitted_at: "2026-11-25T16:00:00Z" }),
		run("live-run", "id5", {
			status: "running",
			finished_at: null,
			submitted_at: "2026-11-25T15:00:00Z",
		}),
	];
	server.use(
		getGetNetworkVersionMockHandler(async ({ params }) => {
			if (params.versionId === "id6") await shownRead;
			return getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			});
		}),
	);

	// Act
	await openRun("newer-run");

	// Assert
	expect(
		await screen.findByText(
			"Not the run in progress. The run in progress is of v5.",
		),
	).toBeVisible();
});
