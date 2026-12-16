import type {
	FailureReason,
	Network,
	Run,
	RunMethod,
	SolveOption,
	SolveOptionGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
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
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { recentRunsQueryOptions } from "@/features/runs/utils";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const SOLVE = "/projects/gb/networks/zonal/solve";
const PYPSA: SolveOptionGroup = { slug: "pypsa", label: "PyPSA" };

function option(
	name: string,
	value_type: SolveOption["value_type"],
	extra: Partial<SolveOption> = {},
): SolveOption {
	return {
		name,
		label: name,
		value_type,
		default: null,
		group: PYPSA,
		writes_inputs: false,
		...extra,
	};
}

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
			option("solver", "string", {
				default: "highs",
				allowed_values: [
					{ value: "highs", label: "HiGHS" },
					{ value: "gurobi", label: "Gurobi" },
				],
			}),
			option("algorithm", "string", {
				allowed_values: [
					{ value: "simplex", label: "Simplex" },
					{ value: "ipm", label: "Interior point (ipm)" },
				],
			}),
			option("threads", "integer"),
		],
	},
	{
		name: "pf",
		label: "Power flow",
		description: "Solve the power flow.",
		preconditions: [],
		writes: "results",
		has_objective: false,
		is_offered: true,
		options: [option("x_tol", "number")],
	},
	{
		name: "fix_capacities",
		label: "Fix optimal capacities",
		description: "Copy the optimised capacities into a new version as inputs.",
		preconditions: ["has_results"],
		writes: "inputs",
		has_objective: false,
		is_offered: true,
		options: [],
	},
] as RunMethod[];

// Local times, so the clock the page draws is the same in any time zone.
const at = (seconds: number) =>
	new Date(2026, 10, 11, 15, 20, seconds).toISOString();

let listed: Run[];
let runsAnswer: () => Response | undefined;
let currentVersion: string;
let keepsHistory: boolean;
let versionBodies: Record<string, Partial<Network>>;

beforeEach(() => {
	listed = [];
	versionBodies = {};
	runsAnswer = () => undefined;
	currentVersion = "id5";
	keepsHistory = true;
	server.use(
		getGetNetworkMockHandler(({ params, request }) => {
			const version = new URL(request.url).searchParams.get("version");
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				framework: "PyPSA",
				version_id: version ?? currentVersion,
				results_run_id: null,
				metadata: {},
				...(version === null ? {} : versionBodies[version]),
			});
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		http.get("*/capabilities", () => {
			const capability = {
				is_available: keepsHistory,
				reason: keepsHistory ? "configured" : "storage-keeps-no-history",
				detail: "",
			};
			return HttpResponse.json({
				network_history: capability,
				run_measures: capability,
				network_files: { ...capability, formats: [] },
				workflow_runs: { is_available: true, reason: "configured", detail: "" },
				mcp_server: { ...capability, allows_deletes: false },
			});
		}),
		http.get(
			"*/runs",
			() =>
				runsAnswer() ??
				HttpResponse.json({
					items: listed,
					total: listed.length,
					limit: 1,
					offset: 0,
				}),
		),
		getListFrameworkMethodsMockHandler({ items: METHODS }),
		getListNetworkMethodsMockHandler(() => ({
			version_id: currentVersion,
			items: METHODS.map(({ name }) => ({
				name,
				is_available: true,
				reason: null,
				warnings: [],
				detail: "This method can run on this version.",
			})),
		})),
	);
});

function run(status: Run["status"], extra: Partial<Run> = {}): Run {
	return getGetRunResponseMock({
		id: "4f2a9c1e-0000-4000-8000-000000000001",
		status,
		method: "optimize",
		solve_params: {},
		submitted_at: at(0),
		started_at: status === "queued" ? null : at(1),
		finished_at: status === "queued" || status === "running" ? null : at(3),
		objective: null,
		solve_seconds: null,
		error: null,
		failure_reason: null,
		output_version_id: null,
		warnings: [],
		...extra,
		network: { project: "gb", name: "zonal", version_id: "id4" },
	}) as Run;
}

async function openCard() {
	await renderWithRouter({ initialLocation: SOLVE });
	const card = await screen.findByRole("region", { name: "Run" });
	await waitFor(() => expect(card).not.toHaveAttribute("aria-busy"));
	return within(card);
}

const runRegion = () => screen.getByRole("region", { name: "Run" });

const optionsLine = (card: ReturnType<typeof within>) =>
	card.getByText(
		(_: string, element: Element | null) =>
			element?.tagName === "DIV" && /^Optimise/.test(element.textContent ?? ""),
	).textContent;

const steps = (card: ReturnType<typeof within>) =>
	within(card.getByRole("list", { name: "Timeline" }))
		.getAllByRole("listitem")
		.map((step) => step.textContent);

test("a succeeded run's header names its status, its id, its method, its solver and its options", async () => {
	// Arrange
	listed = [run("succeeded", { output_version_id: "id5" })];

	// Act
	const card = await openCard();

	// Assert
	expect(runRegion()).toHaveAccessibleDescription("Succeeded");
	expect(card.getByText("4f2a9c1e")).toBeVisible();
	expect(optionsLine(card)).toBe("Optimise·HiGHS·Solve options: Defaults");
	expect(
		card.getByRole("link", { name: "View visualisations" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5/visualisation",
	);
});

test("a run's header shows the name the server gives the solver it ran on", async () => {
	// Arrange
	listed = [run("succeeded", { output_version_id: "id5" })];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: METHODS.map((method) =>
				method.name === "optimize"
					? {
							...method,
							options: [
								option("solver", "string", {
									default: "highs",
									allowed_values: [{ value: "highs", label: "TZ-HiGHS" }],
								}),
							],
						}
					: method,
			) as RunMethod[],
		}),
	);

	// Act
	const card = await openCard();

	// Assert
	expect(optionsLine(card)).toBe("Optimise·TZ-HiGHS·Solve options: Defaults");
});

test("a Calliope run's header names the backend the server named", async () => {
	// Arrange
	listed = [run("succeeded", { output_version_id: "id5" })];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: METHODS.map((method) =>
				method.name === "optimize"
					? {
							...method,
							options: [
								option("backend", "string", {
									default: "highs",
									allowed_values: [{ value: "highs", label: "TZ-HiGHS" }],
								}),
							],
						}
					: method,
			) as RunMethod[],
		}),
	);

	// Act
	const card = await openCard();

	// Assert
	expect(optionsLine(card)).toBe("Optimise·TZ-HiGHS·Solve options: Defaults");
});

test("a succeeded run that wrote no version offers no View visualisations", async () => {
	// Arrange
	listed = [run("succeeded", { output_version_id: null })];

	// Act
	const card = await openCard();

	// Assert
	expect(runRegion()).toHaveAccessibleDescription("Succeeded");
	expect(card.queryByRole("link", { name: "View visualisations" })).toBeNull();
});

test("a run's chosen options are chips, one per option, with the solver it chose named before them", async () => {
	// Arrange
	listed = [
		run("succeeded", {
			solve_params: { solver: "gurobi", algorithm: "ipm", threads: 8 },
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(optionsLine(card)).toMatch(/^Optimise·Gurobi·Solve options:/);
	expect(
		within(card.getByRole("list", { name: "Solve options" }))
			.getAllByRole("listitem")
			.map((chip) => chip.textContent),
	).toEqual(["algorithm ipm", "threads 8"]);
});

test("a chip writes a number in the locale's format, in an option and in a mapping, and a string as sent", async () => {
	// Arrange
	listed = [
		run("succeeded", {
			solve_params: {
				threads: 12_345.5,
				solver_options: { time_limit: 12_345.5, presolve: "on" },
			},
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(
		within(card.getByRole("list", { name: "Solve options" }))
			.getAllByRole("listitem")
			.map((chip) => chip.textContent),
	).toEqual([
		"threads 12,345.5",
		"solver_options time_limit=12,345.5, presolve=on",
	]);
});

test("Copy the run id puts the whole id on the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	listed = [run("succeeded")];
	const card = await openCard();

	// Act
	await user.click(card.getByRole("button", { name: "Copy the run id" }));

	// Assert
	expect(await navigator.clipboard.readText()).toBe(
		"4f2a9c1e-0000-4000-8000-000000000001",
	);
});

test("a succeeded run's outcome row shows its objective, solve time, the version it solved and the version holding its results", async () => {
	// Arrange
	listed = [
		run("succeeded", {
			objective: 3_931_244.75,
			solve_seconds: 3.42,
			output_version_id: "id5",
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	const objective = outcome.getByText("3.931 × 10⁶");
	expect(objective).toHaveAttribute("title", "3,931,244.75");
	expect(outcome.getByText("3.4s")).toBeVisible();
	expect(await outcome.findByRole("link", { name: "v4" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id4",
	);
	expect(await outcome.findByRole("link", { name: "v5" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5/components",
	);
});

test("an objective under a million is written out, and a run that has none shows a dash", async () => {
	// Arrange
	listed = [
		run("succeeded", { objective: 12_345.678, output_version_id: "id5" }),
	];
	const card = await openCard();
	const outcome = within(card.getByRole("region", { name: "Outcome" }));

	// Assert
	expect(outcome.getByText("12,345.7")).toBeVisible();
	await waitFor(() => expect(outcome.getAllByText("—")).toHaveLength(1));
});

test("on storage that keeps no history, results a later edit replaced say so in place of their version", async () => {
	// Arrange
	keepsHistory = false;
	currentVersion = "id6";
	listed = [run("succeeded", { objective: 10, output_version_id: "id5" })];

	// Act
	const card = await openCard();

	// Assert
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(
		await outcome.findByText("A later edit replaced this version."),
	).toBeVisible();
	expect(outcome.queryByRole("link", { name: "v5" })).toBeNull();
});

test("a finished run's timeline shows when it was submitted, started and finished", async () => {
	// Arrange
	listed = [run("succeeded")];

	// Act
	const card = await openCard();

	// Assert
	expect(steps(card)).toEqual([
		"15:20:00Submitted",
		"15:20:01Started",
		"15:20:03 · 2sFinished",
	]);
});

test("a queued run waits on the Queued step, with Cancel solve as its one action", async () => {
	// Arrange
	listed = [run("queued", { submitted_at: new Date().toISOString() })];

	// Act
	const card = await openCard();

	// Assert
	expect(runRegion()).toHaveAccessibleDescription("Queued");
	expect(
		steps(card).map((step) =>
			step?.replace(/\d+:\d+:\d+/, "t").replace(/^\d+s so far/, "Ns so far"),
		),
	).toEqual(["tSubmitted", "Ns so farQueued", "Started", "Finished"]);
	expect(
		within(card.getByRole("list", { name: "Timeline" }))
			.getAllByRole("listitem")[1]
			?.getAttribute("aria-current"),
	).toBe("step");
	expect(card.getByRole("button", { name: "Cancel solve" })).toBeVisible();
	expect(card.queryByRole("link", { name: "View visualisations" })).toBeNull();
});

test("a running run shows its elapsed time and runs on the Running step", async () => {
	// Arrange
	const started = new Date(Date.now() - 61_000).toISOString();
	listed = [run("running", { submitted_at: started, started_at: started })];

	// Act
	const card = await openCard();

	// Assert
	expect(runRegion()).toHaveAccessibleDescription(/^Running · 1m \ds$/);
	expect(steps(card)[2]).toMatch(/^1m \ds so farRunning$/);
});

test("a run that failed before it started reads Did not start", async () => {
	// Arrange
	listed = [
		run("failed", { started_at: null, failure_reason: "dispatch_error" }),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(steps(card)).toEqual([
		"15:20:00Submitted",
		"Did not startStarted",
		"15:20:03 · 3sFailed",
	]);
});

test("a cancelled run ends on Cancelled and offers no action", async () => {
	// Arrange
	listed = [run("cancelled")];

	// Act
	const card = await openCard();

	// Assert
	expect(runRegion()).toHaveAccessibleDescription("Cancelled");
	expect(steps(card)[2]).toBe("15:20:03 · 2sCancelled");
	expect(card.queryByRole("button", { name: "Cancel solve" })).toBeNull();
	expect(card.queryByRole("button", { name: "View log" })).toBeNull();
	expect(card.queryByRole("link", { name: "View visualisations" })).toBeNull();
	expect(
		screen.queryByRole("region", { name: /failed|Infeasible/ }),
	).toBeNull();
});

test("an infeasible run's failure card names the reason, says what it means and shows the error as received", async () => {
	// Arrange
	const user = userEvent.setup();
	listed = [
		run("failed", {
			failure_reason: "infeasible",
			error: "pypsa solve warning: infeasible",
		}),
	];
	await openCard();
	const failure = within(screen.getByRole("region", { name: "Infeasible" }));

	// Act
	await user.click(failure.getByRole("button", { name: "Copy the error" }));

	// Assert
	expect(runRegion()).toHaveAccessibleDescription("Failed · infeasible");
	expect(
		failure.getByText(
			"The solver found no dispatch that meets every constraint.",
		),
	).toBeVisible();
	expect(failure.getByText("pypsa solve warning: infeasible")).toBeVisible();
	expect(await navigator.clipboard.readText()).toBe(
		"pypsa solve warning: infeasible",
	);
});

test("View log on a failed run scrolls to where the log sits", async () => {
	// Arrange
	const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
	listed = [run("failed", { failure_reason: "solver_error" })];
	const card = await openCard();

	// Act
	await userEvent.click(card.getByRole("button", { name: "View log" }));

	// Assert
	expect(scrolled).toHaveBeenCalledOnce();
	expect(scrolled.mock.contexts[0]).toHaveAttribute("data-slot", "run-log");
});

test("View log sends panel_toggled for the solve log, from View log", async () => {
	// Arrange
	vi.spyOn(Element.prototype, "scrollIntoView");
	const track = startUserpilot();
	listed = [run("failed", { failure_reason: "solver_error" })];
	const card = await openCard();

	// Act
	await userEvent.click(card.getByRole("button", { name: "View log" }));

	// Assert
	expect(track).toHaveBeenCalledWith("panel_toggled", {
		panel: "solve_log",
		open: "yes",
		from: "view_log",
		run_status: "failed",
	});
});

test.each<[FailureReason, string]>([
	["infeasible", "Infeasible"],
	["timed_out", "Timed out"],
	["solver_not_provisioned", "Solver not provisioned"],
	["transport_not_configured", "Transport not configured"],
	["no_solver_found", "No solver found"],
	["dispatch_error", "Dispatch error"],
	["storage_error", "Storage error"],
	["solver_error", "Solver error"],
	["retries_exhausted", "Retries exhausted"],
	["out_of_memory", "Out of memory"],
	["unknown", "Unknown failure"],
	["invalid", "Invalid network"],
])(
	"a run that failed as %s has a failure card titled %s, with a line of what it means",
	async (reason, title) => {
		// Arrange
		listed = [run("failed", { failure_reason: reason, error: "detail" })];

		// Act
		await openCard();

		// Assert
		const failure = screen.getByRole("region", { name: title });
		expect(failure.querySelector("p")?.textContent).toMatch(/^[A-Z].+\.$/);
	},
);

test("a failed run with no reason has a failure card titled The run failed, and no error block when it has no error", async () => {
	// Arrange
	listed = [run("failed")];

	// Act
	await openCard();

	// Assert
	const failure = within(
		screen.getByRole("region", { name: "The run failed" }),
	);
	expect(failure.queryByRole("button", { name: "Copy the error" })).toBeNull();
});

test("a network with no runs says so, and how to start one", async () => {
	// Act
	const card = await openCard();

	// Assert
	expect(card.getByText("No runs yet")).toBeVisible();
	expect(card.getByText("Configure the solver and press Solve.")).toBeVisible();
});

test("while the runs are read, the page draws its panels' titles over skeletons", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	listed = [run("succeeded")];
	server.use(
		getListRunsMockHandler(async () => {
			await held;
			return { items: listed, total: 1, limit: 1, offset: 0 };
		}),
	);

	// Act
	const rendering = renderWithRouter({ initialLocation: SOLVE });

	// Assert
	const card = await screen.findByRole("region", { name: "Run" });
	expect(card).toHaveAttribute("aria-busy", "true");
	expect(screen.getByRole("region", { name: "Solver" })).toBeVisible();
	expect(
		screen.getByRole("heading", { level: 1, name: "Solve" }),
	).toBeVisible();
	release();
	await rendering;
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Succeeded"),
	);
});

test("a run read that failed says so in the card, and Try again reads it again", async () => {
	// Arrange
	listed = [run("succeeded")];
	let failing = true;
	runsAnswer = () =>
		failing
			? HttpResponse.json(
					{ type: "/problems/unavailable", title: "Down", status: 503 },
					{ status: 503 },
				)
			: undefined;
	const card = await openCard();
	expect(card.getByText("Could not read the latest run.")).toBeVisible();

	// Act
	failing = false;
	await userEvent.click(card.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Succeeded"),
	);
});

test("a status that could not be refreshed keeps the last answer and says so", async () => {
	// Arrange
	listed = [run("succeeded")];
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Succeeded"),
	);

	// Act
	runsAnswer = () => HttpResponse.error();
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(
		await card.findByText(
			"The status could not be refreshed. It shows the last answer.",
		),
	).toBeVisible();
	expect(runRegion()).toHaveAccessibleDescription("Succeeded");
});

test("Cancel solve from the card cancels the run it was opened for", async () => {
	// Arrange
	const cancelled: string[] = [];
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			listed = [run("cancelled")];
			return listed[0] as Run;
		}),
	);
	listed = [run("running")];
	const card = await openCard();
	await userEvent.click(card.getByRole("button", { name: "Cancel solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Cancel solve" })).toBeNull(),
	);
	expect(cancelled).toEqual(["4f2a9c1e-0000-4000-8000-000000000001"]);
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Cancelled"),
	);
});

test("Cancel solve closes when its run settles, and the next live run does not open it again", async () => {
	// Arrange
	listed = [run("running")];
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	await userEvent.click(
		await card.findByRole("button", { name: "Cancel solve" }),
	);
	await screen.findByRole("dialog", { name: "Cancel solve" });

	// Act
	listed = [run("succeeded")];
	await act(async () => queryClient.refetchQueries());
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	listed = [{ ...run("queued"), id: "r2" }];
	await act(async () => queryClient.refetchQueries());

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Queued"),
	);
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("on storage that keeps no history, results a later edit replaced offer no View visualisations", async () => {
	// Arrange
	keepsHistory = false;
	currentVersion = "id6";
	listed = [run("succeeded", { output_version_id: "id5" })];

	// Act
	const card = await openCard();

	// Assert
	await card.findByText("A later edit replaced this version.");
	expect(card.queryByRole("link", { name: "View visualisations" })).toBeNull();
});

test("a live run is shown over a newer one that has finished, with Cancel solve", async () => {
	// Arrange
	const cancelled: string[] = [];
	server.use(
		getCancelRunMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return run("cancelled");
		}),
	);
	listed = [
		{ ...run("failed", { failure_reason: "solver_error" }), id: "newer" },
		run("running"),
	];

	// Act
	const card = await openCard();
	await userEvent.click(card.getByRole("button", { name: "Cancel solve" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Cancel solve" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Cancel solve" }));

	// Assert
	expect(runRegion()).toHaveAccessibleDescription(/^Running/);
	expect(screen.queryByRole("region", { name: "Solver error" })).toBeNull();
	await waitFor(() =>
		expect(cancelled).toEqual(["4f2a9c1e-0000-4000-8000-000000000001"]),
	);
});

test("a chosen solver stays among the chips while the methods cannot say it is the solver", async () => {
	// Arrange
	server.use(getListFrameworkMethodsMockHandler({ items: [] }));
	listed = [run("succeeded", { solve_params: { solver: "gurobi" } })];

	// Act
	const card = await openCard();

	// Assert
	const chips = card.getByRole("list", { name: "Solve options" });
	expect(
		within(chips)
			.getAllByRole("listitem")
			.map((chip) => chip.textContent),
	).toEqual(["solver gurobi"]);
	expect(chips.closest("p")).toBeNull();
});

test("a failed refresh over no runs keeps No runs yet and says the status could not be refreshed", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	await card.findByText("No runs yet");

	// Act
	runsAnswer = () => HttpResponse.error();
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(
		await card.findByText(
			"The status could not be refreshed. It shows the last answer.",
		),
	).toBeVisible();
	expect(card.getByText("No runs yet")).toBeVisible();
});

test("an objective's full value on hover keeps every digit, however small", async () => {
	// Arrange
	listed = [run("succeeded", { objective: 1.25e-21 })];

	// Act
	const card = await openCard();

	// Assert
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getByText("1.25 × 10⁻²¹")).toHaveAttribute(
		"title",
		"0.00000000000000000000125",
	);
});

test("on storage that keeps no history, a run that lands while the page is open is not read as replaced before the network is read again", async () => {
	// Arrange
	keepsHistory = false;
	currentVersion = "id4";
	listed = [run("running")];
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	await card.findByRole("button", { name: "Cancel solve" });
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
		),
	);

	// Act
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			finished_at: new Date(Date.now() + 1000).toISOString(),
		}),
	];
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(
		await card.findByRole("link", { name: "View visualisations" }),
	).toBeVisible();
	expect(card.queryByText("A later edit replaced this version.")).toBeNull();
});

test("on storage that keeps no history, a network read before the run settled is not read as replaced, however far behind the server's clock", async () => {
	// Arrange
	keepsHistory = false;
	currentVersion = "id4";
	listed = [run("running")];
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	await card.findByRole("button", { name: "Cancel solve" });
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
		),
	);

	// Act
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			finished_at: new Date(Date.now() - 86_400_000).toISOString(),
		}),
	];
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(
		await card.findByRole("link", { name: "View visualisations" }),
	).toBeVisible();
	expect(card.queryByText("A later edit replaced this version.")).toBeNull();
});

test("on storage that keeps no history, a network read after the run settled that names another version reads as replaced, however far ahead the server's clock", async () => {
	// Arrange
	keepsHistory = false;
	currentVersion = "id4";
	listed = [run("running")];
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	await card.findByRole("button", { name: "Cancel solve" });

	// Act
	currentVersion = "id6";
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			finished_at: new Date(Date.now() + 86_400_000).toISOString(),
		}),
	];
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(
		await card.findByText("A later edit replaced this version."),
	).toBeVisible();
	expect(card.queryByRole("link", { name: "View visualisations" })).toBeNull();
});

test("the Solver panel reads Solving… while the card shows a live run under a newer finished one", async () => {
	// Arrange
	listed = [
		{ ...run("failed", { failure_reason: "solver_error" }), id: "newer" },
		run("running"),
	];

	// Act
	await openCard();

	// Assert
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	expect(await panel.findByRole("button", { name: "Solving…" })).toBeDisabled();
});

test("a run Solve starts shows in the card though the runs cannot be read again", async () => {
	// Arrange
	let posted = false;
	server.use(
		http.post("*/projects/:project/networks/:name/runs", () => {
			posted = true;
			return HttpResponse.json(
				{ ...run("queued"), id: "started" },
				{ status: 202 },
			);
		}),
	);
	runsAnswer = () =>
		posted
			? HttpResponse.json(
					{ type: "/problems/unavailable", title: "Down", status: 503 },
					{ status: 503 },
				)
			: undefined;
	await openCard();
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	await panel.findByRole("combobox", { name: "Method" });

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() =>
		expect(runRegion()).toHaveAccessibleDescription("Queued"),
	);
});

test("while the page is read, the Solver panel offers no option to edit and no Solve until the recent runs are in, since an older one may be live", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get("*/runs", async ({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "10") await held;
			return HttpResponse.json({ items: [], total: 0, limit: 1, offset: 0 });
		}),
	);

	// Act
	const rendering = renderWithRouter({ initialLocation: SOLVE });

	// Assert
	// The pending page is drawn only after the router's pending delay, by when every
	// other read is in, so a form it held would be drawn with it.
	const panel = within(await screen.findByRole("region", { name: "Solver" }));
	expect(panel.queryAllByRole("combobox")).toEqual([]);
	expect(panel.queryAllByRole("textbox")).toEqual([]);
	expect(panel.queryAllByRole("switch")).toEqual([]);
	expect(panel.queryByRole("button", { name: "Solve" })).toBeNull();
	release();
	await rendering;
	const loaded = within(screen.getByRole("region", { name: "Solver" }));
	expect(await loaded.findByRole("combobox", { name: "Method" })).toBeEnabled();
	await waitFor(() =>
		expect(loaded.getByRole("button", { name: "Solve" })).toBeEnabled(),
	);
});

const hours = (count: number) =>
	Array.from(
		{ length: count },
		(_, hour) =>
			`2026-01-${String(1 + Math.floor(hour / 24)).padStart(2, "0")} ${String(hour % 24).padStart(2, "0")}:00`,
	);

const NOT_CONVERGED = {
	type: "pf-not-converged",
	detail: "Power flow did not converge at 6 of 24 snapshots.",
} as const;

test("a power flow that did not converge everywhere is partly converged, with a strip across its timesteps, the warning and the largest error where converged", async () => {
	// Arrange
	const timesteps = hours(24);
	versionBodies.id5 = {
		timesteps,
		metadata: {
			pf_not_converged: JSON.stringify(timesteps.slice(14, 20)),
			pf_max_error: 0.004,
		},
	};
	listed = [
		run("succeeded", {
			method: "pf",
			output_version_id: "id5",
			warnings: [NOT_CONVERGED],
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(runRegion()).toHaveAccessibleDescription(
		"Succeeded · partly converged",
	);
	const note = card.getByRole("region", { name: NOT_CONVERGED.detail });
	const strip = await within(note).findByRole("img", {
		name: "18 of 24 timesteps converged",
	});
	const cells = [...strip.querySelectorAll("[data-converged]")].map(
		(cell) => cell.getAttribute("data-converged") === "true",
	);
	expect(cells).toEqual(timesteps.map((_, at) => at < 14 || at >= 20));
	expect(within(note).getByText("2026-01-01 00:00")).toBeVisible();
	expect(within(note).getByText("2026-01-01 23:00")).toBeVisible();
	expect(
		within(note).getByText("Largest error where converged: 0.004 MW"),
	).toBeVisible();
	expect(card.getByRole("link", { name: "View visualisations" })).toBeVisible();
});

test("a strip over more timesteps than it has cells marks a cell not converged when any timestep in it did not", async () => {
	// Arrange
	const timesteps = hours(200);
	versionBodies.id5 = {
		timesteps,
		metadata: { pf_not_converged: JSON.stringify([timesteps[4]]) },
	};
	listed = [
		run("succeeded", {
			method: "pf",
			output_version_id: "id5",
			warnings: [NOT_CONVERGED],
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	const strip = await card.findByRole("img", {
		name: "199 of 200 timesteps converged",
	});
	const cells = [...strip.querySelectorAll("[data-converged]")];
	expect(cells).toHaveLength(67);
	expect(
		cells.map((cell) => cell.getAttribute("data-converged") === "true"),
	).toEqual(cells.map((_, at) => at !== 1));
});

test("a method with no objective reads None for this method for its objective, and for its solve time when it gives none", async () => {
	// Arrange
	listed = [
		run("succeeded", {
			method: "pf",
			output_version_id: "id5",
			solve_seconds: null,
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getAllByText("None for this method")).toHaveLength(2);
	expect(runRegion()).toHaveAccessibleDescription("Succeeded");
});

test("a method with no objective that gives a solve time shows it", async () => {
	// Arrange
	listed = [
		run("succeeded", {
			method: "pf",
			output_version_id: "id5",
			solve_seconds: 1.2,
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getByText("1.2s")).toBeVisible();
	expect(outcome.getAllByText("None for this method")).toHaveLength(1);
});

test("a run whose method writes inputs offers Open vN to that version's Overview, and no View visualisations", async () => {
	// Arrange
	currentVersion = "id6";
	listed = [
		run("succeeded", { method: "fix_capacities", output_version_id: "id5" }),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(await card.findByRole("link", { name: "Open v5" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5",
	);
	expect(card.queryByRole("link", { name: "View visualisations" })).toBeNull();
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getByText("Wrote inputs to")).toBeVisible();
	expect(outcome.queryByText("Results in")).toBeNull();
	expect(outcome.getByRole("link", { name: "v5" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5",
	);
});

test("Open vN on the version the network holds now opens that version, not whatever is current when it is followed", async () => {
	// Arrange
	listed = [
		run("succeeded", { method: "fix_capacities", output_version_id: "id5" }),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(await card.findByRole("link", { name: "Open v5" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5",
	);
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getByRole("link", { name: "v5" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5",
	);
});

test("while the methods cannot be read, a finished run offers neither View visualisations nor Open vN, and reads None for this method where it has no objective", async () => {
	// Arrange
	server.use(
		getListFrameworkMethodsMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	listed = [
		run("succeeded", { method: "fix_capacities", output_version_id: "id5" }),
	];

	// Act
	const card = await openCard();

	// Assert
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(await outcome.findAllByText("None for this method")).toHaveLength(2);
	expect(card.queryByRole("link", { name: "View visualisations" })).toBeNull();
	expect(card.queryByRole("link", { name: /^Open/ })).toBeNull();
});

test.each([
	["is still being read", () => new Promise<never>(() => {})],
	[
		"could not be read",
		() =>
			HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			),
	],
])(
	"while the version a fix run wrote %s, the card offers to open it by name, and Solve stays primary",
	async (_, answer) => {
		// Arrange
		server.use(
			http.get("*/projects/gb/networks/zonal/versions/id5", () => answer()),
		);
		listed = [
			run("succeeded", { method: "fix_capacities", output_version_id: "id5" }),
		];

		// Act
		const card = await openCard();

		// Assert
		expect(
			await card.findByRole("link", { name: "Open the version it wrote" }),
		).toHaveAttribute("href", "/projects/gb/networks/zonal/versions/id5");
		const outcome = within(card.getByRole("region", { name: "Outcome" }));
		expect(
			outcome.getByRole("link", { name: "the version it wrote" }),
		).toHaveAttribute("href", "/projects/gb/networks/zonal/versions/id5");
		const panel = within(screen.getByRole("region", { name: "Solver" }));
		expect(panel.getByRole("button", { name: "Solve" })).toHaveClass(
			"bg-primary",
		);
	},
);

test("the page's Solve stays primary while the card offers Open vN, which is not", async () => {
	// Arrange
	listed = [
		run("succeeded", { method: "fix_capacities", output_version_id: "id5" }),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(await card.findByRole("link", { name: /^Open v/ })).toHaveClass(
		"border-border-strong",
	);
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	expect(panel.getByRole("button", { name: "Solve" })).toHaveClass(
		"bg-primary",
	);
});

test("the page's Solve is primary when a later edit replaced the results, as the card then offers nothing", async () => {
	// Arrange
	keepsHistory = false;
	currentVersion = "id6";
	listed = [run("succeeded", { output_version_id: "id5" })];

	// Act
	const card = await openCard();
	await card.findByText("A later edit replaced this version.");

	// Assert
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	expect(panel.getByRole("button", { name: "Solve" })).toHaveClass(
		"bg-primary",
	);
});

test("on storage that keeps no history, a network read sent before the run settled that answers after it is not read as replaced", async () => {
	// Arrange
	keepsHistory = false;
	currentVersion = "id4";
	listed = [run("running")];
	const { queryClient } = await renderWithRouter({ initialLocation: SOLVE });
	const card = within(await screen.findByRole("region", { name: "Run" }));
	await card.findByRole("button", { name: "Cancel solve" });
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let holding = true;
	server.use(
		http.get("*/projects/gb/networks/zonal", async ({ request }) => {
			if (new URL(request.url).searchParams.has("version") || !holding)
				return undefined;
			holding = false;
			await held;
			return HttpResponse.json(
				getGetNetworkResponseMock({
					project: "gb",
					name: "zonal",
					framework: "PyPSA",
					version_id: "id4",
					results_run_id: null,
					metadata: {},
				}),
			);
		}),
	);
	void queryClient.refetchQueries({
		queryKey: getGetNetworkQueryKey("gb", "zonal"),
		exact: true,
	});
	await waitFor(() => expect(holding).toBe(false));

	// Act
	currentVersion = "id5";
	const landed = run("succeeded", { output_version_id: "id5" });
	act(() =>
		queryClient.setQueryData(recentRunsQueryOptions("gb", "zonal").queryKey, {
			items: [landed],
			total: 1,
			limit: 10,
			offset: 0,
		}),
	);
	await card.findByRole("link", { name: "View visualisations" });
	release();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));

	// Assert
	expect(card.queryByText("A later edit replaced this version.")).toBeNull();
	expect(card.getByRole("link", { name: "View visualisations" })).toBeVisible();
});

test("a small number in the chips shows as entered, inside a mapping too", async () => {
	// Arrange
	listed = [
		run("succeeded", {
			solve_params: {
				mip_gap: 0.00001,
				solver_options: { primal_feasibility_tolerance: 1e-9 },
			},
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	expect(
		within(card.getByRole("list", { name: "Solve options" }))
			.getAllByRole("listitem")
			.map((chip) => chip.textContent),
	).toEqual([
		"mip_gap 0.00001",
		"solver_options primal_feasibility_tolerance=0.000000001",
	]);
});

const AFTER_THE_SOLVE: SolveOptionGroup = {
	slug: "after-solve",
	label: "After the solve",
};

function withFixTicks() {
	const [optimize, ...others] = METHODS as [RunMethod, ...RunMethod[]];
	const tick = (name: string) =>
		option(name, "boolean", {
			default: false,
			group: AFTER_THE_SOLVE,
			writes_inputs: true,
		});
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimize,
					options: [
						...optimize.options,
						tick("fix_optimal_capacities"),
						tick("fix_optimal_dispatch"),
					],
				},
				...others,
			],
		}),
	);
}

test("a run whose ticked fixes applied names them after its solver, and its outcome reads Results and fixed inputs in", async () => {
	// Arrange
	withFixTicks();
	versionBodies = {
		id5: {
			metadata: {
				"fix_applied:fix_optimal_capacities": "capacities",
				"fix_applied:fix_optimal_dispatch": "dispatch",
			},
		},
	};
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			solve_params: {
				fix_optimal_dispatch: true,
				fix_optimal_capacities: true,
			},
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() =>
		expect(optionsLine(card)).toBe(
			"Optimise·HiGHS·Fix optimal capacities and dispatch·Solve options: Defaults",
		),
	);
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getByText("Results and fixed inputs in")).toBeVisible();
	expect(await outcome.findByRole("link", { name: "v5" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5/components",
	);
});

test("a ticked fix the run did not apply stays among the chosen options, beside the one it applied", async () => {
	// Arrange
	withFixTicks();
	versionBodies = {
		id5: {
			metadata: { "fix_applied:fix_optimal_capacities": "capacities" },
		},
	};
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			solve_params: {
				fix_optimal_capacities: true,
				fix_optimal_dispatch: true,
			},
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() =>
		expect(optionsLine(card)).toBe(
			"Optimise·HiGHS·Fix optimal capacities·Solve options:fix_optimal_dispatch true",
		),
	);
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getByText("Results and fixed inputs in")).toBeVisible();
});

test("a ticked run whose record names no fix reads Results in", async () => {
	// Arrange
	withFixTicks();
	let read = false;
	versionBodies = {
		get id5() {
			read = true;
			return { metadata: {} };
		},
	};
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			solve_params: { fix_optimal_capacities: true },
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() => expect(read).toBe(true));
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(await outcome.findByText("Results in")).toBeVisible();
	expect(optionsLine(card)).toBe(
		"Optimise·HiGHS·Solve options:fix_optimal_capacities true",
	);
});

test("a ticked run whose version cannot be read keeps its ticks among the chosen options and reads Results in", async () => {
	// Arrange
	withFixTicks();
	let refused = false;
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== "id5") return;
			refused = true;
			return HttpResponse.json(
				{
					type: "/problems/version-not-found",
					title: "Not found",
					status: 404,
					detail: "No such version.",
				},
				{ status: 404 },
			);
		}),
	);
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			solve_params: { fix_optimal_capacities: true },
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() => expect(refused).toBe(true));
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(await outcome.findByText("Results in")).toBeVisible();
	expect(optionsLine(card)).toBe(
		"Optimise·HiGHS·Solve options:fix_optimal_capacities true",
	);
});

test("a fix whose option defaults to ticked is named from the record though the run sent no ticks", async () => {
	// Arrange
	const [optimize, ...others] = METHODS as [RunMethod, ...RunMethod[]];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimize,
					options: [
						...optimize.options,
						option("fix_optimal_capacities", "boolean", {
							default: true,
							group: AFTER_THE_SOLVE,
							writes_inputs: true,
						}),
					],
				},
				...others,
			],
		}),
	);
	versionBodies = {
		id5: { metadata: { "fix_applied:fix_optimal_capacities": "capacities" } },
	};
	listed = [run("succeeded", { output_version_id: "id5", solve_params: {} })];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() =>
		expect(optionsLine(card)).toBe(
			"Optimise·HiGHS·Fix optimal capacities·Solve options: Defaults",
		),
	);
});

test("a record that is blank or runs over more than one line names no fix", async () => {
	// Arrange
	withFixTicks();
	let read = false;
	versionBodies = {
		get id5() {
			read = true;
			return {
				metadata: {
					"fix_applied:fix_optimal_capacities": "   ",
					"fix_applied:fix_optimal_dispatch": "dispatch\nand more",
				},
			};
		},
	};
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			solve_params: {
				fix_optimal_capacities: true,
				fix_optimal_dispatch: true,
			},
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() => expect(read).toBe(true));
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(await outcome.findByText("Results in")).toBeVisible();
	expect(optionsLine(card)).toBe(
		"Optimise·HiGHS·Solve options:fix_optimal_capacities truefix_optimal_dispatch true",
	);
});

test.each([
	["a file separator", "capacities\x1cand dispatch"],
	["a group separator", "capacities\x1dand dispatch"],
	["a record separator", "capacities\x1eand dispatch"],
	["a NUL", "capacities\0and dispatch"],
])(
	"a record holding %s names no fix, as the server reads it",
	async (_, noun) => {
		// Arrange
		withFixTicks();
		let read = false;
		versionBodies = {
			get id5() {
				read = true;
				return { metadata: { "fix_applied:fix_optimal_capacities": noun } };
			},
		};
		listed = [
			run("succeeded", {
				output_version_id: "id5",
				solve_params: { fix_optimal_capacities: true },
			}),
		];

		// Act
		const card = await openCard();

		// Assert
		await waitFor(() => expect(read).toBe(true));
		const outcome = within(card.getByRole("region", { name: "Outcome" }));
		expect(await outcome.findByText("Results in")).toBeVisible();
		expect(optionsLine(card)).toBe(
			"Optimise·HiGHS·Solve options:fix_optimal_capacities true",
		);
	},
);

test("a run with no ticks shows its options and outcome while the power flow strip reads its version", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.get("*/projects/:project/networks/:name", async ({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== "id5") return;
			await answered;
			return HttpResponse.json(
				getGetNetworkResponseMock({
					project: "gb",
					name: "zonal",
					framework: "PyPSA",
					version_id: "id5",
					results_run_id: null,
				}),
			);
		}),
	);
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			warnings: [NOT_CONVERGED],
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	const outcome = within(card.getByRole("region", { name: "Outcome" }));
	expect(outcome.getByText("Results in")).toBeVisible();
	expect(optionsLine(card)).toBe("Optimise·HiGHS·Solve options: Defaults");
	await act(async () => answer());
});

test("a fix ticked by sending null shows its effective value among the chosen options", async () => {
	// Arrange
	const [optimize, ...others] = METHODS as [RunMethod, ...RunMethod[]];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimize,
					options: [
						...optimize.options,
						option("fix_optimal_capacities", "boolean", {
							default: true,
							group: AFTER_THE_SOLVE,
							writes_inputs: true,
						}),
					],
				},
				...others,
			],
		}),
	);
	versionBodies = {
		get id5() {
			return { metadata: {} };
		},
	};
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			solve_params: { fix_optimal_capacities: null },
		}),
	];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() =>
		expect(optionsLine(card)).toBe(
			"Optimise·HiGHS·Solve options:fix_optimal_capacities true",
		),
	);
});

test("while the record is read, a ticked run shows neither its ticks as chosen options nor what its outcome wrote", async () => {
	// Arrange
	withFixTicks();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.get("*/projects/:project/networks/:name", async ({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== "id5") return;
			await answered;
			return HttpResponse.json(
				getGetNetworkResponseMock({
					project: "gb",
					name: "zonal",
					framework: "PyPSA",
					version_id: "id5",
					results_run_id: null,
					metadata: { "fix_applied:fix_optimal_capacities": "capacities" },
				}),
			);
		}),
	);
	listed = [
		run("succeeded", {
			output_version_id: "id5",
			solve_params: { fix_optimal_capacities: true },
		}),
	];
	const card = await openCard();
	const outcome = within(card.getByRole("region", { name: "Outcome" }));

	// Act
	const pending = {
		chip: card.queryByText("fix_optimal_capacities"),
		results: outcome.queryByText(/^Results/),
	};
	await act(async () => answer());

	// Assert
	expect(pending).toEqual({ chip: null, results: null });
	expect(await outcome.findByText("Results and fixed inputs in")).toBeVisible();
	expect(optionsLine(card)).toBe(
		"Optimise·HiGHS·Fix optimal capacities·Solve options: Defaults",
	);
});

test("a fix ticked by its default that changed nothing is listed among the chosen options", async () => {
	// Arrange
	const [optimize, ...others] = METHODS as [RunMethod, ...RunMethod[]];
	server.use(
		getListFrameworkMethodsMockHandler({
			items: [
				{
					...optimize,
					options: [
						...optimize.options,
						option("fix_optimal_capacities", "boolean", {
							default: true,
							group: AFTER_THE_SOLVE,
							writes_inputs: true,
						}),
					],
				},
				...others,
			],
		}),
	);
	let read = false;
	versionBodies = {
		get id5() {
			read = true;
			return { metadata: {} };
		},
	};
	listed = [run("succeeded", { output_version_id: "id5", solve_params: {} })];

	// Act
	const card = await openCard();

	// Assert
	await waitFor(() => expect(read).toBe(true));
	await waitFor(() =>
		expect(optionsLine(card)).toBe(
			"Optimise·HiGHS·Solve options:fix_optimal_capacities true",
		),
	);
});
