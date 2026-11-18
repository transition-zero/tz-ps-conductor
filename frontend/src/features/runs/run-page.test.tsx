import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkResults } from "@tz-ps-conductor/sdk/generated/model/networkResults";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesIndexMockHandler,
	getGetNetworkResultsMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	capabilities,
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	run,
	version,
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
import { FakeLog } from "#/test/run-log";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const ID = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
const PAGE = `/runs/${ID}`;
const REFRESH_FAILED =
	"The status could not be refreshed. It shows the last answer.";
const SOLVED = {
	project: "Iberia 2035",
	name: "iberia-base",
	version_id: "v-9",
};

const QUEUED = run(ID, {
	network: SOLVED,
	submitted_at: "2026-10-07T14:02:11Z",
});
const RUNNING: Run = {
	...QUEUED,
	status: "running",
	started_at: "2026-10-07T14:02:12Z",
};
const FAILED: Run = {
	...RUNNING,
	status: "failed",
	finished_at: "2026-10-07T14:06:40Z",
	failure_reason: "infeasible",
	error:
		"pypsa solve warning: infeasible\nTermination condition: infeasible\nModel status        : Infeasible",
};
const SUCCEEDED: Run = {
	...RUNNING,
	status: "succeeded",
	finished_at: "2026-10-07T14:06:40Z",
	objective: 1_234_567_890.12,
	solve_seconds: 268,
	output_version_id: "v-10",
};

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", {
			display_name: "P Nom",
			unit: "MW",
			default: 0,
			group: "capacity",
			default_rank: 1,
		}),
		field("marginal_cost", { display_name: "Marginal Cost", default: 0 }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			unit: "per unit",
			default: 1,
			series_support: "optional",
		}),
		field("p_nom_opt", {
			display_name: "P Nom Opt",
			unit: "MW",
			is_output: true,
			paired_input: "p_nom",
			group: "capacity",
		}),
		field("p_max_out", { display_name: "P Max Out", is_output: true }),
		field("p", {
			display_name: "P",
			unit: "MW",
			is_output: true,
			series_support: "optional",
		}),
	],
});
const BUS = componentTypeDescription("Bus", "buses", {
	fields: [field("v_nom", { display_name: "V Nom", unit: "kV" })],
});

const ROWS: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
		component("Generator", "ES1-ccgt", { bus: "ES1", p_nom: 3600 }),
	],
	buses: [component("Bus", "ES1", { v_nom: 380 })],
};

// A version's constants come from its results without series, never its component
// bodies: a constant such as p_nom_opt is one number.
const VERSION_RESULTS: NetworkResults = {
	version_id: "v-10",
	authoring_run_id: ID,
	objective: 1_234_567_890.12,
	snapshots: ["t1", "t2", "t3"],
	outputs: {
		generators: { p_nom_opt: { "ES1-solar": 6912, "ES1-ccgt": 3600 } },
	},
};

const OUTPUT_INDEX = {
	version_id: "v-10",
	series: { generators: { p: { "ES1-solar": 3, "ES1-ccgt": 3 } } },
};

afterEach(() => {
	vi.useRealTimers();
});

function arrangeRun(...answers: Run[]) {
	const reads: string[] = [];
	server.use(
		http.get("*/runs/:id", ({ params }) => {
			reads.push(String(params.id));
			const answer = answers[Math.min(reads.length - 1, answers.length - 1)];
			return HttpResponse.json(answer);
		}),
	);
	return reads;
}

function arrangeNetwork({
	counts = { generators: 2, buses: 1 },
}: {
	counts?: Record<string, number>;
} = {}) {
	const atVersion = (versionId: string | null): Network =>
		network("Iberia 2035", "iberia-base", {
			version_id: versionId ?? "v-10",
			timesteps: ["t1", "t2", "t3"],
			component_counts: counts,
		});
	const networkReads: (string | null)[] = [];
	const componentReads: URL[] = [];
	const versionReads: number[] = [];
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const versionId = new URL(request.url).searchParams.get("version");
			networkReads.push(versionId);
			return atVersion(versionId);
		}),
		getListNetworksMockHandler(networkPage([atVersion(null)])),
		getListNetworkVersionsMockHandler(() => {
			versionReads.push(1);
			return {
				items: [
					version(10, "Results of run 3f2a91c4", {
						version_id: "v-10",
						authoring_run_id: ID,
					}),
					version(9, "Edit 3 generators", { version_id: "v-9" }),
				],
			};
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Carrier", "carriers"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			params.type === "buses" ? BUS : GENERATOR,
		),
		getListComponentsMockHandler(({ params, request }) => {
			componentReads.push(new URL(request.url));
			return componentPage(ROWS[String(params.type)] ?? [], {
				versionId: "v-10",
			});
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-10", series: {} }),
		getGetNetworkResultsMockHandler(VERSION_RESULTS),
		getGetNetworkOutputSeriesIndexMockHandler(OUTPUT_INDEX),
		getGetNetworkVersionMockHandler(
			version(10, "Results of run 3f2a91c4", {
				version_id: "v-10",
				authoring_run_id: ID,
			}),
		),
	);
	return { networkReads, componentReads, versionReads };
}

async function renderRun(location = PAGE) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}

function header() {
	return within(screen.getByRole("banner"));
}

function timeline() {
	return within(screen.getByRole("list", { name: "Timeline" }))
		.getAllByRole("listitem")
		.map((item) => item.textContent);
}

function tab(name: "Log") {
	return screen.getByRole("tab", { name });
}

test("a queued run names itself, its status, the network and version it solves, linking to that version's page, when it was submitted, and its id beside its Copy button", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	const heading = screen.getByRole("heading", { level: 1 });
	await waitFor(() => expect(heading).toHaveTextContent("Optimize run of v9"));
	const idWithCopy = header().getByText(ID).parentElement as HTMLElement;
	expect(
		within(idWithCopy).getByRole("button", { name: "Copy" }),
	).toBeInTheDocument();
	expect(idWithCopy).not.toHaveTextContent("Queued");
	expect(header().getByText("Queued")).toBeInTheDocument();
	expect(
		screen.getByRole("link", { name: "Iberia 2035 / iberia-base" }),
	).toHaveAttribute("href", "/projects/Iberia%202035/networks/iberia-base");
	expect(
		await header().findByRole("link", { name: "v9 Edit 3 generators" }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/versions/v-9",
	);
	expect(screen.getByText("submitted 7 Oct 2026 14:02:11")).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: /Run again/ })).toBeNull();
});

test("the breadcrumbs mark only the run's title as the current page, under a link to Runs", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	const trail = screen.getByRole("navigation", { name: "breadcrumb" });
	await within(trail).findByText("Optimize run of v9");
	const current = trail.querySelectorAll('[aria-current="page"]');
	expect([...current].map((crumb) => crumb.textContent)).toEqual([
		"Optimize run of v9",
	]);
	expect(within(trail).getByRole("link", { name: "Runs" })).toHaveAttribute(
		"href",
		"/runs",
	);
});

function solveOptions() {
	const list = header().queryByRole("list", { name: "Solve options" });
	return list === null
		? []
		: within(list)
				.getAllByRole("listitem")
				.map((item) => item.textContent);
}

test("a run's header lists the solve options it was submitted with", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun({
		...QUEUED,
		solve_params: {
			algorithm: "hipo",
			threads: 8,
			crossover: true,
			solver_options: { presolve: "off", random_seed: 7 },
		},
	});

	// Act
	await renderRun();

	// Assert
	expect(solveOptions()).toEqual([
		"algorithm hipo",
		"threads 8",
		"crossover true",
		"solver_options presolve=off, random_seed=7",
	]);
});

test("a run submitted with no choice says it solved with the defaults", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	expect(header().getByText("Solve options")).toBeInTheDocument();
	expect(header().getByText("Defaults")).toBeInTheDocument();
	expect(solveOptions()).toEqual([]);
});

test("a run whose version is not listed shows the version's id", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun({ ...QUEUED, network: { ...SOLVED, version_id: "v-gone" } });

	// Act
	await renderRun();

	// Assert
	expect(await screen.findByText("v-gone")).toBeInTheDocument();
});

test("a run whose network names no version reads no versions", async () => {
	// Arrange
	const { versionReads } = arrangeNetwork();
	arrangeRun({ ...QUEUED, network: { ...SOLVED, version_id: null } });

	// Act
	await renderRun();
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(
		screen.getByRole("link", { name: "Iberia 2035 / iberia-base" }),
	).toBeInTheDocument();
	expect(versionReads).toEqual([]);
});

test("a queued run opens on its Log, the queue step current, and the solver output waiting for it to start", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		expect.stringMatching(/^Queued.*so far$/),
		"Started",
		"Finished",
	]);
	expect(
		within(screen.getByRole("log", { name: "Solver output" })).getByText(
			"Waiting for the solver to start.",
		),
	).toBeInTheDocument();
});

test("a running run polls every 5 seconds, shows its elapsed time, stops polling once it succeeds, and re-reads the network's versions", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.setSystemTime(new Date("2026-10-07T14:04:26Z"));
	const { versionReads } = arrangeNetwork();
	const reads = arrangeRun(RUNNING, RUNNING, SUCCEEDED);
	await renderRun();
	expect(screen.getByText(/^Running · 2m 1\ds$/)).toBeInTheDocument();
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"Started14:02:12",
		expect.stringMatching(/^Running2m 1\ds so far$/),
		"Finished",
	]);

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(reads).toHaveLength(3));
	await act(() => vi.advanceTimersByTimeAsync(15_000));

	// Assert
	expect(reads).toHaveLength(3);
	expect(await screen.findByText(/^Succeeded · objective/)).toBeInTheDocument();
	await waitFor(() => expect(versionReads).toHaveLength(2));
});

test("a failed poll of a running run shows a note until a read succeeds", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeNetwork();
	let isServerDown = false;
	server.use(
		http.get("*/runs/:id", () =>
			isServerDown ? HttpResponse.error() : HttpResponse.json(RUNNING),
		),
	);
	await renderRun();

	// Act
	isServerDown = true;
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(await screen.findByText(REFRESH_FAILED)).toBeVisible();
	isServerDown = false;
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() =>
		expect(screen.queryByText(REFRESH_FAILED)).not.toBeInTheDocument(),
	);
});

test("the poll of a running run stops after an answer that the next poll cannot change", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeNetwork();
	let reads = 0;
	server.use(
		http.get("*/runs/:id", () => {
			reads += 1;
			return reads === 1
				? HttpResponse.json(RUNNING)
				: problemResponse(404, "run-not-found", "No run 7.");
		}),
	);
	await renderRun();

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(reads).toBe(2));
	await act(() => vi.advanceTimersByTimeAsync(15_000));

	// Assert
	expect(reads).toBe(2);
	expect(screen.getByText(REFRESH_FAILED)).toBeVisible();
});

test("a failed run shows its reason in words and its error verbatim, which Copy puts on the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeNetwork();
	arrangeRun(FAILED);
	await renderRun();

	// Act
	await user.click(
		within(screen.getByRole("main")).getByRole("button", { name: "Copy" }),
	);

	// Assert
	expect(screen.getByText("Failed · infeasible")).toBeInTheDocument();
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"Started14:02:12",
		"Failed14:06:40 · 4m 28s",
	]);
	expect(
		screen.getByRole("heading", { level: 2, name: "Infeasible" }),
	).toBeInTheDocument();
	expect(screen.getByTestId("run-error").textContent).toBe(FAILED.error);
	expect(await navigator.clipboard.readText()).toBe(FAILED.error);
	expect(await screen.findByText("Copied.")).toBeInTheDocument();
});

test("a failed run's error sits in a section named by its reason", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(FAILED);

	// Act
	await renderRun();

	// Assert
	const failure = screen.getByRole("region", { name: "Infeasible" });
	expect(within(failure).getByTestId("run-error").textContent).toBe(
		FAILED.error,
	);
});

test("a run that failed before it started times its duration from submission", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun({
		...FAILED,
		started_at: null,
		failure_reason: "solver_not_provisioned",
		finished_at: "2026-10-07T14:02:16Z",
	});

	// Act
	await renderRun();

	// Assert
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"StartedDid not start",
		"Failed14:02:16 · 5s",
	]);
	expect(
		screen.getByRole("heading", { level: 2, name: "Solver not provisioned" }),
	).toBeInTheDocument();
});

test("opening the network from a succeeded run shows the network page while its read is still in flight", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	server.use(
		http.get("*/projects/:project/networks/:name", async () => {
			await new Promise((resolve) => setTimeout(resolve, 300));
			return HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: "v-10",
					timesteps: ["t1", "t2", "t3"],
					component_counts: { generators: 2, buses: 1 },
				}),
			);
		}),
	);
	await renderRun();

	// Act
	await userEvent.click(
		screen.getByRole("link", { name: "Iberia 2035 / iberia-base" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "iberia-base" }),
	).toBeVisible();
	expect(screen.queryByText("Something went wrong")).toBeNull();
});

test("a succeeded run has only its Log tab, and its Output version card links to its statistics", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);

	// Act
	await renderRun();

	// Assert
	expect(screen.getAllByRole("tab").map((one) => one.textContent)).toEqual([
		"Log",
	]);
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(
		await screen.findByRole("link", { name: "Statistics for this run" }),
	).toHaveAttribute(
		"href",
		`/projects/Iberia%202035/networks/iberia-base/statistics?run=${ID}`,
	);
});

describe("a link to the removed Measures or Derived values tab", () => {
	test.each(["measures", "derived-values"])(
		"?tab=%s opens the Statistics page on this run",
		async (removed) => {
			// Arrange
			arrangeNetwork();
			arrangeRun(SUCCEEDED);

			// Act
			const { router } = await renderRun(`${PAGE}?tab=${removed}`);

			// Assert
			expect(router.state.location.pathname).toBe(
				"/projects/Iberia 2035/networks/iberia-base/statistics",
			);
			expect(router.state.location.search).toEqual({ run: ID });
		},
	);
});

describe("a link to the removed Results tab", () => {
	test("opens the components at the output version, on the first type held, naming no version where it is the latest", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);

		// Act
		const { router } = await renderRun(`${PAGE}?tab=results`);

		// Assert
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-base/components/buses",
		);
		await waitFor(() => expect(router.state.location.search).toEqual({}));
	});

	test("opens the type it names", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);

		// Act
		const { router } = await renderRun(`${PAGE}?tab=results&type=generators`);

		// Assert
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-base/components/generators",
		);
		await waitFor(() => expect(router.state.location.search).toEqual({}));
	});

	test("opens the run's Log where the run stored no results", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(FAILED);

		// Act
		const { router } = await renderRun(`${PAGE}?tab=results`);

		// Assert
		expect(router.state.location.pathname).toBe(`/runs/${ID}`);
		expect(router.state.location.search).toEqual({});
		expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	});

	test("opens the run's Log where the output version can no longer be read", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		server.use(
			http.get("*/projects/:project/networks/:name", ({ request }) =>
				new URL(request.url).searchParams.get("version") === null
					? HttpResponse.json(network("Iberia 2035", "iberia-base"))
					: problemResponse(
							404,
							"version-not-found",
							"network has no version v-10",
						),
			),
		);

		// Act
		const { router } = await renderRun(`${PAGE}?tab=results`);

		// Assert
		expect(router.state.location.pathname).toBe(`/runs/${ID}`);
		expect(router.state.location.search).toEqual({});
		expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	});
});

describe("a link to the removed Constraints tab", () => {
	test("opens the version page at the output version", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);

		// Act
		const { router } = await renderRun(`${PAGE}?tab=constraints`);

		// Assert
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-base/versions/v-10",
		);
		expect(router.state.location.search).toEqual({});
	});

	test("opens the network page on storage that keeps one version", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		server.use(getGetCapabilitiesMockHandler(capabilities("one version")));

		// Act
		const { router } = await renderRun(`${PAGE}?tab=constraints`);

		// Assert
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-base",
		);
		expect(router.state.location.search).toEqual({});
	});

	test("opens the run's Log where the run stored no results", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(FAILED);

		// Act
		const { router } = await renderRun(`${PAGE}?tab=constraints`);

		// Assert
		expect(router.state.location.pathname).toBe(`/runs/${ID}`);
		expect(router.state.location.search).toEqual({});
		expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	});
});

test("the run page shows the objective, the solve time, and the output and solved versions, each linking to its version's page", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);

	// Act
	await renderRun();

	// Assert
	const objective = screen.getByRole("region", { name: "Objective" });
	expect(within(objective).getByText("1,234,567,890")).toBeInTheDocument();
	expect(within(objective).getByText("1,234,567,890.12")).toBeInTheDocument();
	expect(
		within(screen.getByRole("region", { name: "Solve time" })).getByText(
			"4m 28s",
		),
	).toBeInTheDocument();
	const output = screen.getByRole("region", { name: "Output version" });
	expect(
		await within(output).findByRole("link", {
			name: "v10 Results of run 3f2a91c4",
		}),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/versions/v-10",
	);
	expect(
		await within(output).findByRole("link", { name: "Components" }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/components/buses?version=v-10",
	);
	const solvedFrom = within(output).getByText(/^Solved from/);
	expect(solvedFrom).toHaveTextContent("Solved from v9 Edit 3 generators");
	expect(
		within(solvedFrom).getByRole("link", { name: "v9 Edit 3 generators" }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/versions/v-9",
	);
});

describe("a run of each method", () => {
	const POWER_FLOW: Run = {
		...SUCCEEDED,
		method: "pf",
		objective: null,
		solve_seconds: null,
		warnings: [
			{
				type: "pf-not-converged",
				detail:
					"The power flow did not converge at 1 timestep: 2030-01-01 01:00:00.",
			},
		],
	};
	const FIX: Run = {
		...SUCCEEDED,
		method: "fix_optimal_capacities",
		objective: null,
		solve_seconds: null,
	};

	function arrangeOutputMetadata(metadata: Network["metadata"]) {
		server.use(
			getGetNetworkMockHandler(({ request }) =>
				network("Iberia 2035", "iberia-base", {
					version_id:
						new URL(request.url).searchParams.get("version") ?? "v-10",
					timesteps: [
						"2030-01-01T00:00:00",
						"2030-01-01T01:00:00",
						"2030-01-01T02:00:00",
					],
					component_counts: { generators: 2, buses: 1 },
					metadata,
				}),
			),
		);
	}

	test("an optimize run names its method beside its solve options", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);

		// Act
		await renderRun();

		// Assert
		expect(await header().findByText("Optimize")).toBeInTheDocument();
		expect(header().getByText("Method")).toBeInTheDocument();
	});

	test("a power flow run says it has no objective by its method, shows no solve time, and warns in its status", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(POWER_FLOW);

		// Act
		await renderRun();

		// Assert
		expect(await header().findByText("Power flow")).toBeInTheDocument();
		const objective = screen.getByRole("region", { name: "Objective" });
		expect(
			await within(objective).findByText("None for this method"),
		).toBeInTheDocument();
		expect(screen.queryByRole("region", { name: "Solve time" })).toBeNull();
		expect(header().getByText("Succeeded · partly converged")).toHaveAttribute(
			"title",
			"The power flow did not converge at 1 timestep: 2030-01-01 01:00:00.",
		);
		expect(
			await screen.findByRole("link", { name: "Statistics for this run" }),
		).toBeInTheDocument();
	});

	test("a power flow run shows which timesteps did not converge, and the largest error of those that did", async () => {
		// Arrange
		arrangeNetwork();
		arrangeOutputMetadata({
			pf_not_converged: '["2030-01-01 01:00:00"]',
			pf_max_error: 3.2e-7,
		});
		arrangeRun(POWER_FLOW);

		// Act
		await renderRun();

		// Assert
		const convergence = await screen.findByRole("region", {
			name: "Convergence by timestep",
		});
		const strip = within(convergence).getByRole("img", {
			name: "2 of 3 timesteps converged",
		});
		expect(
			[...strip.children].map((cell) => cell.getAttribute("data-converged")),
		).toEqual(["true", "false", "true"]);
		expect(
			within(convergence).getByText(
				"The power flow did not converge at 1 timestep: 2030-01-01 01:00:00.",
			),
		).toBeInTheDocument();
		expect(
			within(convergence).getByText("2030-01-01T00:00:00"),
		).toBeInTheDocument();
		expect(
			within(convergence).getByText("2030-01-01T02:00:00"),
		).toBeInTheDocument();
		const error = within(convergence).getByText("3.2e-7 MW");
		expect(error).toHaveAttribute("title", "0.00000032 MW");
		expect(
			within(convergence).getByText("Largest error where converged"),
		).toBeInTheDocument();
	});

	test("a power flow run that converged everywhere shows no convergence section", async () => {
		// Arrange
		arrangeNetwork();
		arrangeOutputMetadata({ pf_not_converged: "[]", pf_max_error: 1e-9 });
		arrangeRun({ ...POWER_FLOW, warnings: [] });

		// Act
		await renderRun();

		// Assert
		expect(
			await within(
				screen.getByRole("region", { name: "Objective" }),
			).findByText("None for this method"),
		).toBeInTheDocument();
		expect(header().getByText("Succeeded")).toBeInTheDocument();
		expect(
			screen.queryByRole("region", { name: "Convergence by timestep" }),
		).toBeNull();
	});

	test("a run that fixed capacities links the version it wrote and its components, but no statistics or constraints, since it holds no results", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(FIX);

		// Act
		await renderRun();

		// Assert
		expect(
			await header().findByText("Fix optimal capacities"),
		).toBeInTheDocument();
		expect(
			within(screen.getByRole("region", { name: "Objective" })).getByText(
				"None for this method",
			),
		).toBeInTheDocument();
		const output = screen.getByRole("region", { name: "Output version" });
		expect(
			await within(output).findByRole("link", { name: "Components" }),
		).toHaveAttribute(
			"href",
			"/projects/Iberia%202035/networks/iberia-base/components/buses?version=v-10",
		);
		expect(
			within(output).getByRole("link", { name: "v10 Results of run 3f2a91c4" }),
		).toBeInTheDocument();
		expect(
			within(output).queryByRole("link", { name: "Statistics for this run" }),
		).toBeNull();
		expect(
			within(output).queryByRole("link", { name: "Constraints" }),
		).toBeNull();
		expect(screen.queryByRole("region", { name: "Solve time" })).toBeNull();
	});
});

test("a succeeded run offers no Download results (JSON) button", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);

	// Act
	await renderRun();

	// Assert
	expect(
		await screen.findByRole("button", { name: "Save as new network…" }),
	).toBeVisible();
	expect(
		screen.queryByRole("button", { name: "Download results (JSON)" }),
	).toBeNull();
});

function statusPill(name: RegExp) {
	return header().getByText(name);
}

function preview() {
	return screen.queryByRole("log", { name: "Latest solver output" });
}

test("a running run's status pill previews the log on hover and on keyboard focus", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeNetwork();
	arrangeRun(RUNNING);
	new FakeLog().serve().write(["Running HiGHS 1.11.0"]);
	await renderRun();
	const pill = statusPill(/^Running · /);

	// Act
	await userEvent.hover(pill);
	await act(() => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	await waitFor(() =>
		expect(preview()).toHaveTextContent("Running HiGHS 1.11.0"),
	);
	await userEvent.unhover(pill);
	await act(() => vi.advanceTimersByTimeAsync(1_000));
	await waitFor(() => expect(preview()).not.toBeInTheDocument());

	for (let i = 0; i < 50 && document.activeElement !== pill; i++) {
		await userEvent.tab();
	}
	expect(pill).toHaveFocus();
	await act(() => vi.advanceTimersByTimeAsync(1_000));
	await waitFor(() =>
		expect(preview()).toHaveTextContent("Running HiGHS 1.11.0"),
	);
});

test("the preview drops the lines read before a restart of the attempt", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeNetwork();
	arrangeRun(RUNNING);
	const log = new FakeLog().serve();
	log.write(["first try"]);
	await renderRun();
	await userEvent.hover(statusPill(/^Running · /));
	await act(() => vi.advanceTimersByTimeAsync(1_000));
	await waitFor(() => expect(preview()).toHaveTextContent("first try"));

	// Act
	log.restart("Starting over.");
	log.write(["second try"]);
	await act(() => vi.advanceTimersByTimeAsync(2_000));

	// Assert
	await waitFor(() => expect(preview()).toHaveTextContent("second try"));
	expect(preview()).not.toHaveTextContent("first try");
});

test("a finished run's status pill shows no preview and takes no focus", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeNetwork();
	arrangeRun(FAILED);
	await renderRun();
	const pill = statusPill(/^Failed · /);

	// Act
	await userEvent.hover(pill);
	await act(() => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	expect(preview()).not.toBeInTheDocument();
	expect(pill.closest("[tabindex]")).toBeNull();
});

test("a succeeded run offers save as new network from its output version, not the current one", async () => {
	// Arrange
	arrangeNetwork();
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			network("Iberia 2035", "iberia-base", {
				version_id: new URL(request.url).searchParams.get("version") ?? "v-12",
			}),
		),
	);
	const sent: { version_id?: string } = {};
	server.use(
		getCopyNetworkMockHandler(async ({ request }) => {
			const body = (await request.json()) as {
				name: string;
				project: string;
				version_id?: string;
			};
			sent.version_id = body.version_id;
			return network(body.project, body.name);
		}),
	);
	arrangeRun(SUCCEEDED);
	await renderRun();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Save as new network…" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save as new network",
	});
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 2"),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await waitFor(() => expect(sent.version_id).toBe("v-10"));
});

test("a run that has not succeeded offers no save as new network", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(FAILED);

	// Act
	await renderRun();

	// Assert
	expect(
		screen.queryByRole("button", { name: "Save as new network…" }),
	).toBeNull();
});

describe("Storage that keeps one version", () => {
	const REPLACED =
		"This storage keeps only the current version of each network, and a later edit replaced this run's results.";
	const REMEDY =
		"git is not on the path. Install git, or set storage.warehouse_kind.";

	// The one version this storage keeps is listed as v1 with no title, under the
	// current id; a version id it no longer holds answers 404.
	function arrangeOneVersion(
		history: "one version" | "git missing",
		{ current = "v-11" } = {},
	) {
		arrangeNetwork();
		const outputReads: string[] = [];
		server.use(
			getGetCapabilitiesMockHandler(capabilities(history)),
			http.get("*/projects/:project/networks/:name", ({ request }) => {
				const asked = new URL(request.url).searchParams.get("version");
				if (asked !== null) {
					outputReads.push(asked);
				}
				if (asked !== null && asked !== current) {
					return problemResponse(
						404,
						"version-not-found",
						`network has no version ${asked}`,
					);
				}
				return HttpResponse.json(
					network("Iberia 2035", "iberia-base", {
						version_id: asked ?? current,
						timesteps: ["t1", "t2", "t3"],
						component_counts: { generators: 2, buses: 1 },
					}),
				);
			}),
			getListNetworkVersionsMockHandler({
				items: [version(1, "", { version_id: current })],
			}),
		);
		arrangeRun(SUCCEEDED);
		return outputReads;
	}

	test("after a later edit, the run page says the edit replaced the results, and reads no results", async () => {
		// Arrange
		const outputReads = arrangeOneVersion("one version");

		// Act
		await renderRun();

		// Assert
		expect(await screen.findByText(REPLACED)).toBeVisible();
		expect(screen.queryByText(REMEDY)).toBeNull();
		expect(screen.queryByText("Could not read the solved network.")).toBeNull();
		expect(outputReads).toEqual([]);
	});

	test("when the server chose this storage for want of git, the note says what to do", async () => {
		// Arrange
		arrangeOneVersion("git missing");

		// Act
		await renderRun();

		// Assert
		expect(await screen.findByText(`${REPLACED} ${REMEDY}`)).toBeVisible();
	});

	test("after a later edit, the run offers no save as new network", async () => {
		// Arrange
		arrangeOneVersion("one version");

		// Act
		await renderRun();

		// Assert
		await screen.findByText(REPLACED);
		expect(
			screen.queryByRole("button", { name: "Save as new network…" }),
		).toBeNull();
	});

	test("after a later edit, the output version card says the edit replaced it, and shows no id", async () => {
		// Arrange
		arrangeOneVersion("one version");

		// Act
		await renderRun();

		// Assert
		const output = screen.getByRole("region", { name: "Output version" });
		expect(
			await within(output).findByText("A later edit replaced this version."),
		).toBeVisible();
		expect(output).not.toHaveTextContent("v-10");
		expect(
			within(output).getByText(
				"Solved from the network as it was at 7 Oct 2026 14:02:12",
			),
		).toBeVisible();
	});

	test("the run header names the network as it was when the run started", async () => {
		// Arrange
		arrangeOneVersion("one version");

		// Act
		await renderRun();

		// Assert
		expect(
			header().getByText("the network as it was at 7 Oct 2026 14:02:12"),
		).toBeVisible();
		expect(header().queryByText("v-9")).toBeNull();
	});

	test("a queued run whose input version a later edit replaced names the network as it was when submitted", async () => {
		// Arrange
		arrangeOneVersion("one version");
		arrangeRun(QUEUED);

		// Act
		await renderRun();

		// Assert
		expect(
			header().getByText("the network as it was at 7 Oct 2026 14:02:11"),
		).toBeVisible();
		expect(header().queryByText("v-9")).toBeNull();
	});

	test("a navigation after an edit elsewhere reads the current version afresh, and stops offering the replaced results", async () => {
		// Arrange
		let current = "v-10";
		arrangeOneVersion("one version", { current: "v-10" });
		server.use(
			http.get("*/projects/:project/networks/:name", ({ request }) => {
				const asked = new URL(request.url).searchParams.get("version");
				return HttpResponse.json(
					network("Iberia 2035", "iberia-base", {
						version_id: asked ?? current,
						timesteps: ["t1", "t2", "t3"],
						component_counts: { generators: 2, buses: 1 },
					}),
				);
			}),
		);
		const { router } = await renderRun();
		expect(
			await screen.findByRole("button", { name: "Save as new network…" }),
		).toBeVisible();
		current = "v-11";

		// Act
		await act(() =>
			router.navigate({
				to: "/projects/$project/networks/$name",
				params: { project: "Iberia 2035", name: "iberia-base" },
			}),
		);
		await act(() => router.navigate({ to: "/runs/$id", params: { id: ID } }));

		// Assert
		expect(await screen.findByText(REPLACED)).toBeVisible();
		expect(
			screen.queryByRole("button", { name: "Save as new network…" }),
		).toBeNull();
	});

	test("each navigation to the run page reads the capabilities again, so a restart onto this storage shows", async () => {
		// Arrange
		arrangeOneVersion("one version");
		const answers = [capabilities("kept"), capabilities("one version")];
		const reads: number[] = [];
		server.use(
			getGetCapabilitiesMockHandler(() => {
				reads.push(reads.length);
				return answers[Math.min(reads.length - 1, 1)] ?? capabilities();
			}),
		);
		const { router } = await renderRun();
		expect(screen.queryByText(REPLACED)).toBeNull();

		// Act
		await act(() =>
			router.navigate({
				to: "/projects/$project/networks/$name",
				params: { project: "Iberia 2035", name: "iberia-base" },
			}),
		);
		await act(() => router.navigate({ to: "/runs/$id", params: { id: ID } }));

		// Assert
		expect(await screen.findByText(REPLACED)).toBeVisible();
		expect(reads).toHaveLength(2);
	});

	test("while the run's version is current, the run offers save as new network and names it the current version", async () => {
		// Arrange
		arrangeOneVersion("one version", { current: "v-10" });

		// Act
		await renderRun();

		// Assert
		const output = screen.getByRole("region", { name: "Output version" });
		expect(
			await within(output).findByRole("link", { name: "Current version" }),
		).toBeVisible();
		expect(
			screen.getByRole("button", { name: "Save as new network…" }),
		).toBeVisible();
		expect(screen.queryByText(REPLACED)).toBeNull();
	});

	test("a version that answers 404 after the page read the current one shows the note", async () => {
		// Arrange
		arrangeOneVersion("one version", { current: "v-10" });
		server.use(
			http.get("*/projects/:project/networks/:name", ({ request }) =>
				new URL(request.url).searchParams.get("version") === null
					? HttpResponse.json(
							network("Iberia 2035", "iberia-base", { version_id: "v-10" }),
						)
					: problemResponse(404, "version-not-found", "no version v-10"),
			),
		);

		// Act
		await renderRun();

		// Assert
		expect(await screen.findByText(REPLACED)).toBeVisible();
		expect(screen.queryByText("Could not read the solved network.")).toBeNull();
	});
});

describe("Cancel run", () => {
	const CANCELLED: Run = {
		...RUNNING,
		status: "cancelled",
		finished_at: "2026-10-07T14:03:00Z",
	};

	function arrangeCancel(answer: () => Response) {
		const posted: string[] = [];
		server.use(
			http.post("*/runs/:id/cancel", ({ params }) => {
				posted.push(String(params.id));
				return answer();
			}),
		);
		return posted;
	}

	async function confirmCancel() {
		await userEvent.click(
			header().getByRole("button", { name: "Cancel run…" }),
		);
		await userEvent.click(
			within(
				await screen.findByRole("alertdialog", { name: "Cancel this run?" }),
			).getByRole("button", { name: "Cancel run" }),
		);
	}

	test.each([
		["queued", QUEUED],
		["running", RUNNING],
	])("a %s run's header offers Cancel run…", async (_status, answer) => {
		// Arrange
		arrangeNetwork();
		arrangeRun(answer);

		// Act
		await renderRun();

		// Assert
		expect(header().getByRole("button", { name: "Cancel run…" })).toBeEnabled();
	});

	test.each([
		["succeeded", SUCCEEDED],
		["failed", FAILED],
		["cancelled", CANCELLED],
	])("a %s run offers no Cancel run…", async (_status, answer) => {
		// Arrange
		arrangeNetwork();
		arrangeRun(answer);

		// Act
		await renderRun();

		// Assert
		expect(
			header().queryByRole("button", { name: "Cancel run…" }),
		).not.toBeInTheDocument();
	});

	test("a cancelled run's timeline ends on Cancelled, marked as a run that did not succeed", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(CANCELLED);

		// Act
		await renderRun();

		// Assert
		expect(timeline().at(-1)).toMatch(/^Cancelled/);
		expect(
			within(screen.getByRole("list", { name: "Timeline" })).getByRole("img", {
				name: "Did not succeed",
			}),
		).toBeInTheDocument();
	});

	test("Cancel run… asks first, then cancels the run, which reads cancelled at once", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(RUNNING);
		const posted = arrangeCancel(() =>
			HttpResponse.json(CANCELLED, { status: 202 }),
		);
		await renderRun();

		// Act
		await confirmCancel();

		// Assert
		expect(await screen.findByText("Run cancelled.")).toBeInTheDocument();
		expect(posted).toEqual([ID]);
		expect(statusPill(/^Cancelled/)).toBeInTheDocument();
		expect(
			header().queryByRole("button", { name: "Cancel run…" }),
		).not.toBeInTheDocument();
	});

	test("Keep running closes the dialog and cancels nothing", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(RUNNING);
		const posted = arrangeCancel(() =>
			HttpResponse.json(CANCELLED, { status: 202 }),
		);
		await renderRun();
		await userEvent.click(
			header().getByRole("button", { name: "Cancel run…" }),
		);

		// Act
		await userEvent.click(
			within(
				await screen.findByRole("alertdialog", { name: "Cancel this run?" }),
			).getByRole("button", { name: "Keep running" }),
		);

		// Assert
		await waitFor(() =>
			expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
		);
		expect(posted).toEqual([]);
	});

	test("a cancel that loses to the run's end says so, and reads the run again", async () => {
		// Arrange
		arrangeNetwork();
		const reads = arrangeRun(RUNNING, SUCCEEDED);
		arrangeCancel(() =>
			problemResponse(
				409,
				"run-finished",
				"run '3f2a91c4' has finished, so it cannot be cancelled",
			),
		);
		await renderRun();

		// Act
		await confirmCancel();

		// Assert
		expect(
			await screen.findByText("The run had finished, so it was not cancelled."),
		).toBeInTheDocument();
		await waitFor(() => expect(reads.length).toBeGreaterThanOrEqual(2));
		await waitFor(() => expect(statusPill(/^Succeeded/)).toBeInTheDocument());
	});

	test("a cancel while the run writes its results says so, and the run still reads running", async () => {
		// Arrange
		arrangeNetwork();
		const reads = arrangeRun(RUNNING);
		arrangeCancel(() =>
			problemResponse(
				409,
				"run-writing-results",
				"run '3f2a91c4' is writing its results, so it cannot be cancelled",
			),
		);
		await renderRun();

		// Act
		await confirmCancel();

		// Assert
		expect(
			await screen.findByText(
				"The run is writing its results, so it was not cancelled.",
			),
		).toBeInTheDocument();
		await waitFor(() => expect(reads.length).toBeGreaterThanOrEqual(2));
		expect(statusPill(/^Running/)).toBeInTheDocument();
	});

	test("any other refusal toasts the problem's detail", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(RUNNING);
		arrangeCancel(() =>
			problemResponse(404, "run-not-found", "Run 3f2a91c4 was not found."),
		);
		await renderRun();

		// Act
		await confirmCancel();

		// Assert
		expect(
			await screen.findByText("Run 3f2a91c4 was not found."),
		).toBeInTheDocument();
	});
});

describe("usage events", () => {
	test("a run seen to succeed sends run_ended once, with the outcome and no name", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const track = startUserpilot();
		arrangeNetwork();
		const reads = arrangeRun(RUNNING, SUCCEEDED);
		await renderRun();

		// Act
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		await waitFor(() => expect(reads).toHaveLength(2));
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(
			await screen.findByText(/^Succeeded · objective/),
		).toBeInTheDocument();
		expect(track.mock.calls.filter(([event]) => event === "run_ended")).toEqual(
			[["run_ended", { outcome: "succeeded" }]],
		);
	});

	test("a run seen to fail as infeasible sends run_ended as infeasible, with its reason", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const track = startUserpilot();
		arrangeNetwork();
		const reads = arrangeRun(RUNNING, FAILED);
		await renderRun();

		// Act
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		await waitFor(() => expect(reads).toHaveLength(2));
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(track.mock.calls.filter(([event]) => event === "run_ended")).toEqual(
			[["run_ended", { outcome: "infeasible", reason: "infeasible" }]],
		);
	});

	test("moving from a running run to one that has already failed sends no run_ended", async () => {
		// Arrange
		const track = startUserpilot();
		const other = "9a8b7c6d-1111-4222-8333-444455556666";
		arrangeNetwork();
		server.use(
			http.get("*/runs/:id", ({ params }) =>
				HttpResponse.json(
					params.id === other ? { ...FAILED, id: other } : RUNNING,
				),
			),
		);
		const { router } = await renderRun();

		// Act
		await act(() =>
			router.navigate({ to: "/runs/$id", params: { id: other } }),
		);

		// Assert
		expect(await screen.findByText(/^Failed · infeasible/)).toBeInTheDocument();
		expect(track).not.toHaveBeenCalledWith("run_ended", expect.anything());
	});

	test("a finished run opened, or reloaded, sends no run_ended", async () => {
		// Arrange
		const track = startUserpilot();
		arrangeNetwork();
		arrangeRun(SUCCEEDED);

		// Act
		await renderRun();

		// Assert
		expect(
			await screen.findByRole("tab", { name: "Log", selected: true }),
		).toBeInTheDocument();
		expect(track).not.toHaveBeenCalledWith("run_ended", expect.anything());
	});
});
