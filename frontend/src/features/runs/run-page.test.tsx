import { delay, HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getGetCapabilitiesMockHandler } from "#/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkResults } from "#/sdk/generated/model/networkResults";
import type { Run } from "#/sdk/generated/model/run";
import type { RunResults } from "#/sdk/generated/model/runResults";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesIndexMockHandler,
	getGetNetworkResultsMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import { captureDownloads } from "#/test/download";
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
	portFamily,
	run,
	version,
} from "#/test/fixtures";
import { findGrid, headersOf, rowsOf } from "#/test/grid-text";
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
import { stat } from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";
import { readRunPageSearch } from "./run-page";

const ID = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
const PAGE = `/runs/${ID}`;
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
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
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

const RESULTS: RunResults = {
	run_id: ID,
	objective: 1_234_567_890.12,
	snapshots: ["t1", "t2"],
	outputs: { generators: { p: { "ES1-solar": [1, 2] } } },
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

function arrangeResults(
	answer: () => Response = () => HttpResponse.json(RESULTS),
) {
	const reads: string[] = [];
	server.use(
		http.get("*/runs/:id/results", ({ params }) => {
			reads.push(String(params.id));
			return answer();
		}),
	);
	return reads;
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

function tab(name: "Log" | "Results" | "Constraints") {
	return screen.getByRole("tab", { name });
}

test("a queued run names itself, its status, the network and version it solves, linking to that version's page, and when it was submitted", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	const heading = screen.getByRole("heading", { level: 1 });
	expect(heading).toHaveTextContent("Run 3f2a91c4");
	expect(within(heading).getByTitle(ID)).toBeInTheDocument();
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

test("the breadcrumbs mark only the run's id as the current page, under a link to Runs", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	const trail = screen.getByRole("navigation", { name: "breadcrumb" });
	const current = trail.querySelectorAll('[aria-current="page"]');
	expect([...current].map((crumb) => crumb.textContent)).toEqual([ID]);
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
			method: "hipo",
			threads: 8,
			crossover: true,
			solver_options: { presolve: "off", random_seed: 7 },
		},
	});

	// Act
	await renderRun();

	// Assert
	expect(solveOptions()).toEqual([
		"method hipo",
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

test("a queued run opens on its Log, with Results disabled, the queue step current, and the solver output waiting for it to start", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(tab("Results")).toHaveAttribute("aria-disabled", "true");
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
	arrangeResults();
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

test("a failed run shows its reason in words and its error verbatim, which Copy puts on the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeNetwork();
	arrangeRun(FAILED);
	await renderRun();

	// Act
	await user.click(screen.getByRole("button", { name: "Copy" }));

	// Assert
	expect(screen.getByText("Failed · infeasible")).toBeInTheDocument();
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(tab("Results")).toHaveAttribute("aria-disabled", "true");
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

test("a succeeded run opens on its Results, and ?tab=log opens its Log", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const { router } = await renderRun();
	expect(tab("Results")).toHaveAttribute("aria-selected", "true");

	// Act
	await act(() =>
		router.navigate({
			to: "/runs/$id",
			params: { id: ID },
			search: { tab: "log" },
		}),
	);

	// Assert
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"Started14:02:12",
		"Finished14:06:40 · 4m 28s",
	]);
});

test("?tab=constraints is kept as the Constraints tab", () => {
	// Act
	const search = readRunPageSearch({ tab: "constraints" });

	// Assert
	expect(search).toEqual({ tab: "constraints" });
});

test("choosing a tab records it in the URL", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const { router } = await renderRun();

	// Act
	await userEvent.click(tab("Log"));

	// Assert
	expect(router.state.location.search).toEqual({ tab: "log" });
});

test("the Results tab shows the objective, the solve time, and the output and solved versions, each linking to its version's page", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);

	// Act
	await renderRun();

	// Assert
	const objective = screen.getByRole("region", { name: "Objective" });
	expect(within(objective).getByText("1.235 × 10⁹")).toBeInTheDocument();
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
	const solvedFrom = within(output).getByText(/^Solved from/);
	expect(solvedFrom).toHaveTextContent("Solved from v9 Edit 3 generators");
	expect(
		within(solvedFrom).getByRole("link", { name: "v9 Edit 3 generators" }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/versions/v-9",
	);
});

test("the solved grid reads the output version, shows p_nom_opt beside p_nom as an output, and offers no editing", async () => {
	// Arrange
	const { componentReads, networkReads } = arrangeNetwork();
	arrangeRun(SUCCEEDED);

	// Act
	await renderRun(`${PAGE}?type=generators`);
	const cell = await screen.findByTestId(
		gridTestId.cell("ES1-solar", "p_nom_opt"),
	);

	// Assert
	expect(cell).toHaveTextContent("6,912");
	expect(
		await within(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "p")),
		).findByText("Series · 3"),
	).toBeInTheDocument();
	expect(
		screen.getByTestId(gridTestId.cell("ES1-solar", "p_nom")),
	).toHaveTextContent("4,200");
	expect(networkReads).toContain("v-10");
	expect(componentReads.length).toBeGreaterThan(0);
	for (const read of componentReads) {
		expect(read.pathname).toMatch(/\/components\/generators$/);
		expect(read.searchParams.get("version")).toBe("v-10");
	}
	const outputHeader = within(
		screen.getByTestId(gridTestId.headerCell("p_nom_opt")),
	);
	expect(await outputHeader.findByText("MW · output")).toBeInTheDocument();
	const column = (id: string) =>
		Number(
			screen
				.getByTestId(gridTestId.headerCell(id))
				.getAttribute("aria-colindex"),
		);
	expect(column("p_nom_opt")).toBe(column("p_nom") + 1);
	expect(screen.queryByTestId(gridTestId.headerCell("p_max_out"))).toBeNull();
	await userEvent.dblClick(cell);
	expect(screen.queryByRole("textbox", { name: "P Nom Opt" })).toBeNull();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("ES1-solar", "p_nom")),
	);
	expect(screen.queryByRole("textbox", { name: "P Nom" })).toBeNull();
	expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
	expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
	expect(screen.queryByRole("checkbox")).toBeNull();
});

test("the solved grid and the constraints read the results without series, and no output series", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const resultReads: URL[] = [];
	const seriesReads: URL[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name/results", ({ request }) => {
			resultReads.push(new URL(request.url));
			return HttpResponse.json(VERSION_RESULTS);
		}),
		http.get(
			"*/projects/:project/networks/:name/results/series",
			({ request }) => {
				seriesReads.push(new URL(request.url));
				return HttpResponse.json({});
			},
		),
	);

	// Act
	await renderRun(`${PAGE}?type=generators`);
	await within(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p")),
	).findByText("Series · 3");

	// Assert
	expect(resultReads.length).toBeGreaterThan(0);
	for (const read of resultReads) {
		expect(read.searchParams.get("series")).toBe("false");
		expect(read.searchParams.get("version")).toBe("v-10");
	}
	expect(seriesReads).toEqual([]);
});

test("an output series of one value shows its value in the cell, and a longer one a series chip", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	server.use(
		getGetNetworkResultsMockHandler({
			...VERSION_RESULTS,
			outputs: { generators: { p: { "ES1-solar": 5 } } },
		}),
		getGetNetworkOutputSeriesIndexMockHandler({
			version_id: "v-10",
			series: { generators: { p: { "ES1-solar": 1, "ES1-ccgt": 3 } } },
		}),
	);

	// Act
	await renderRun(`${PAGE}?type=generators`);
	const longer = await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p"));

	// Assert
	expect(longer).toHaveTextContent("Series · 3");
	const single = screen.getByTestId(gridTestId.cell("ES1-solar", "p"));
	expect(single).toHaveTextContent("5");
	expect(single).not.toHaveTextContent("Series");
});

test("an output a solved component holds no value for shows a dash, not its default, while an unset input shows its default", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const ranks: Record<string, number> = {
		bus: 1,
		marginal_cost: 2,
		p_nom_opt: 3,
	};
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			params.type === "buses"
				? BUS
				: {
						...GENERATOR,
						fields: GENERATOR.fields.map((described) => ({
							...described,
							default_rank: ranks[described.name] ?? null,
							...(described.name === "p_nom_opt" ? { default: 0 } : {}),
						})),
					},
		),
		getGetNetworkResultsMockHandler({
			...VERSION_RESULTS,
			outputs: { generators: { p_nom_opt: { "ES1-solar": 6912 } } },
		}),
	);

	// Act
	await renderRun(`${PAGE}?type=generators`);
	const held = await screen.findByTestId(
		gridTestId.cell("ES1-solar", "p_nom_opt"),
	);

	// Assert
	expect(held).toHaveTextContent("6,912");
	expect(
		screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_nom_opt")),
	).toHaveTextContent("—");
	expect(
		screen.getByTestId(gridTestId.cell("ES1-ccgt", "marginal_cost")),
	).toHaveTextContent("0");
});

test("an output a solved component holds no value for sorts with the empty cells, not by its default", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			params.type === "buses"
				? BUS
				: {
						...GENERATOR,
						fields: GENERATOR.fields.map((described) =>
							described.name === "p_nom_opt"
								? { ...described, default: 0, default_rank: 1 }
								: described,
						),
					},
		),
		getGetNetworkResultsMockHandler({
			...VERSION_RESULTS,
			outputs: { generators: { p_nom_opt: { "ES1-solar": -5 } } },
		}),
	);
	await renderRun(`${PAGE}?type=generators`);
	const header = within(
		await screen.findByTestId(gridTestId.headerCell("p_nom_opt")),
	);

	// Act
	await userEvent.click(await header.findByText("P Nom Opt"));

	// Assert
	expect(
		screen
			.getByTestId(gridTestId.rowNode("ES1-ccgt"))
			.getAttribute("row-index"),
	).toBe("0");
});

test("the solved grid shows each output family member a row or a series holds, and not the empty base", async () => {
	// Arrange
	arrangeNetwork({ counts: { techs: 1 } });
	arrangeRun(SUCCEEDED);
	// Calliope's members: the family name, then its dimensions in brackets.
	const outputFamily = (name: string) =>
		portFamily(name, name, {
			input: false,
			pattern: `^${name}\\[[^\\]]+\\](?![\\s\\S])`,
		});
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([componentTypeSummary("Tech", "techs")]),
		),
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Tech", "techs", {
				fields: [
					field("flow_cap_max", { display_name: "Flow Cap Max" }),
					field("flow_cap", { display_name: "Flow Cap", is_output: true }),
					field("flow_out", { display_name: "Flow Out", is_output: true }),
				],
				port_families: [outputFamily("flow_cap"), outputFamily("flow_out")],
			}),
		),
		getListComponentsMockHandler(
			componentPage([component("Tech", "ccgt", { flow_cap_max: 50 })], {
				versionId: "v-10",
			}),
		),
		getGetNetworkResultsMockHandler({
			...VERSION_RESULTS,
			outputs: {
				techs: {
					"flow_cap[carriers=power]": { ccgt: 10 },
				},
			},
		}),
		getGetNetworkOutputSeriesIndexMockHandler({
			version_id: "v-10",
			series: { techs: { "flow_out[carriers=power]": { ccgt: 3 } } },
		}),
	);

	// Act
	await renderRun(`${PAGE}?type=techs`);
	const cell = await screen.findByTestId(
		gridTestId.cell("ccgt", "flow_cap[carriers=power]"),
	);

	// Assert
	expect(cell).toHaveTextContent("10");
	expect(
		await within(
			screen.getByTestId(gridTestId.cell("ccgt", "flow_out[carriers=power]")),
		).findByText("Series · 3"),
	).toBeInTheDocument();
	expect(screen.queryByTestId(gridTestId.headerCell("flow_cap"))).toBeNull();
});

test("the solved grid shows the ranked outputs in rank order, after the ranked inputs", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const ranks: Record<string, number> = {
		bus: 1,
		p_nom: 2,
		p_max_out: 2,
		p: 1,
	};
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			params.type === "buses"
				? BUS
				: {
						...GENERATOR,
						fields: GENERATOR.fields.map((described) => ({
							...described,
							default_rank: ranks[described.name] ?? null,
						})),
					},
		),
	);

	// Act
	await renderRun(`${PAGE}?type=generators`);

	// Assert
	await screen.findByTestId(gridTestId.headerCell("p_max_out"));
	const column = (id: string) =>
		Number(
			screen
				.getByTestId(gridTestId.headerCell(id))
				.getAttribute("aria-colindex"),
		);
	const order = ["bus", "p_nom", "p", "p_max_out"];
	expect(order.map(column)).toEqual(order.map(column).sort((a, b) => a - b));
});

test("a succeeded run's solved grid is read before the page shows", async () => {
	// Arrange
	const { componentReads } = arrangeNetwork();
	arrangeRun(SUCCEEDED);
	server.use(
		http.get("*/projects/:project/networks/:name", async () => {
			await delay(200);
			return HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: "v-10",
					timesteps: ["t1", "t2", "t3"],
					component_counts: { generators: 2, buses: 1 },
				}),
			);
		}),
	);

	// Act
	await renderRun();

	// Assert
	expect(
		componentReads.map((read) => [
			read.pathname.split("/").at(-1),
			read.searchParams.get("version"),
		]),
	).toEqual([["buses", "v-10"]]);
});

test("the type rail lists the solved types with their counts, opens on the first, and choosing one shows its grid", async () => {
	// Arrange
	const { componentReads } = arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const { router } = await renderRun();
	const rail = within(
		screen.getByRole("navigation", { name: "Solved components" }),
	);
	expect(rail.getAllByRole("link").map((link) => link.textContent)).toEqual([
		"Bus1",
		"Generator2",
	]);
	expect(
		await screen.findByTestId(gridTestId.cell("ES1", "v_nom")),
	).toHaveTextContent("380");

	// Act
	await userEvent.click(rail.getByRole("link", { name: /Generator/ }));

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_nom")),
	).toHaveTextContent("3,600");
	expect(router.state.location.search).toEqual({ type: "generators" });
	const generatorReads = componentReads.filter((read) =>
		read.pathname.endsWith("/components/generators"),
	);
	expect(
		generatorReads.map((read) => read.searchParams.get("version")),
	).toEqual(["v-10"]);
});

describe("Constraints", () => {
	const downloads = captureDownloads();

	function arrangeConstraints(
		constraints: NetworkResults["constraints"],
		outputs: NetworkResults["outputs"] = VERSION_RESULTS.outputs,
	) {
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		server.use(
			getGetNetworkResultsMockHandler({
				...VERSION_RESULTS,
				outputs,
				constraints,
			}),
		);
	}

	function byHour(values: number[], component: string | null = null) {
		return {
			component_type: component === null ? null : "Generator",
			component,
			total: values.reduce((sum, value) => sum + value, 0),
			values,
		};
	}

	function cellOf(scope: HTMLElement, rowId: string, colId: string) {
		return within(scope).getByTestId(gridTestId.cell(rowId, colId));
	}

	async function openCells(name: string) {
		const table = await findGrid("Constraints");
		await userEvent.click(
			within(cellOf(table, name, "cells")).getByRole("button", {
				name: "Cells",
			}),
		);
		const sheet = await screen.findByRole("dialog");
		await waitFor(() => expect(sheet.querySelector("[row-id]")).not.toBeNull());
		return sheet;
	}

	async function renderConstraints() {
		await renderRun(`${PAGE}?tab=constraints`);
	}

	test("a run with constraints lists each one's dual and whether it was binding", async () => {
		// Arrange
		arrangeConstraints([
			{ name: "Link cap", dual: -12.5, binding: true },
			{ name: "Spare", dual: 0, binding: false },
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(headersOf(table)).toEqual(["Name", "Dual", "Binding", "Cells"]);
		expect(rowsOf(table)).toEqual([
			["Link cap", "-12.5", "Binding", ""],
			["Spare", "0", "", ""],
		]);
	});

	test("a constraint with no dual, as in a mixed-integer solve, shows a dash", async () => {
		// Arrange
		arrangeConstraints([{ name: "Link cap", dual: null, binding: true }]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Link cap", "dual")).toHaveTextContent("—");
	});

	test("a constraint with a row per timestep says in how many timesteps it binds", async () => {
		// Arrange
		arrangeConstraints([
			{
				name: "Hourly wind",
				dual: { dimensions: ["time"], rows: [byHour([4, 0, 2])] },
				binding: { dimensions: ["time"], rows: [byHour([1, 0, 1])] },
			},
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Hourly wind", "binding")).toHaveTextContent(
			"Binding in 2 of 3 timesteps",
		);
	});

	test("a constraint with one timestep says timestep, not timesteps", async () => {
		// Arrange
		arrangeConstraints([
			{
				name: "Single",
				dual: { dimensions: ["time"], rows: [byHour([4])] },
				binding: { dimensions: ["time"], rows: [byHour([1])] },
			},
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Single", "binding")).toHaveTextContent(
			"Binding in 1 of 1 timestep",
		);
		expect(cellOf(table, "Single", "binding")).not.toHaveTextContent(
			"timesteps",
		);
	});

	test("on storage that keeps no run values a per-cell constraint says why and offers no cells, while a single-row one keeps its dual", async () => {
		// Arrange
		arrangeConstraints([
			{ name: "Link cap", dual: -12.5, binding: true },
			{
				name: "Hourly wind",
				dual: null,
				binding: { dimensions: ["time"], rows: [] },
			},
		]);
		server.use(
			getGetCapabilitiesMockHandler({
				...capabilities(),
				run_measures: {
					is_available: false,
					reason: "storage-keeps-no-measures",
					detail: "This storage keeps no run values.",
				},
			}),
		);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(screen.getByText("This storage keeps no run values.")).toBeVisible();
		expect(cellOf(table, "Link cap", "dual")).toHaveTextContent("-12.5");
		expect(
			within(cellOf(table, "Hourly wind", "cells")).queryByRole("button"),
		).toBeNull();
	});

	test("a constraint with a row per component says in how many components it binds", async () => {
		// Arrange
		const perComponent = (totals: number[]) => ({
			dimensions: ["components" as const],
			rows: totals.map((total, index) => ({
				component_type: "Generator",
				component: `G${index}`,
				total,
				values: null,
			})),
		});
		arrangeConstraints([
			{
				name: "Each cap",
				dual: perComponent([3, 0]),
				binding: perComponent([1, 0]),
			},
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Each cap", "binding")).toHaveTextContent(
			"Binding in 1 of 2 components",
		);
	});

	test("a constraint with one component says component, not components", async () => {
		// Arrange
		const perComponent = (total: number) => ({
			dimensions: ["components" as const],
			rows: [
				{ component_type: "Generator", component: "G0", total, values: null },
			],
		});
		arrangeConstraints([
			{ name: "Lone cap", dual: perComponent(3), binding: perComponent(1) },
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Lone cap", "binding")).toHaveTextContent(
			/^Binding in 1 of 1 component$/,
		);
	});

	test("a constraint with one cell says cell, not cells", async () => {
		// Arrange
		const oneCell = (value: number) => ({
			dimensions: ["components" as const, "time" as const],
			rows: [
				{
					component_type: "Generator",
					component: "wind",
					total: value,
					values: [value],
				},
			],
		});
		arrangeConstraints([
			{ name: "Lone cell", dual: oneCell(-5), binding: oneCell(1) },
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Lone cell", "binding")).toHaveTextContent(
			/^Binding in 1 of 1 cell$/,
		);
	});

	test("a count of thousands of timesteps is grouped", async () => {
		// Arrange
		const hours = Array.from({ length: 8760 }, () => 1);
		arrangeConstraints([
			{
				name: "Year",
				dual: { dimensions: ["time"], rows: [byHour(hours)] },
				binding: { dimensions: ["time"], rows: [byHour(hours)] },
			},
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Year", "binding")).toHaveTextContent(
			"Binding in 8,760 of 8,760 timesteps",
		);
	});

	test("a per-cell constraint's cells show each timestep's dual and whether it binds", async () => {
		// Arrange
		arrangeConstraints([
			{
				name: "Hourly wind",
				dual: { dimensions: ["time"], rows: [byHour([4, 0, 2])] },
				binding: { dimensions: ["time"], rows: [byHour([1, 0, 1])] },
			},
		]);
		await renderConstraints();

		// Act
		const cells = await openCells("Hourly wind");

		// Assert
		expect(headersOf(cells)).toEqual(["Timestep", "Dual", "Binding"]);
		expect(rowsOf(cells)).toEqual([
			["t1", "4", "Binding"],
			["t2", "0", ""],
			["t3", "2", "Binding"],
		]);
	});

	test("a per-cell constraint with no dual still shows each component's bindings", async () => {
		// Arrange
		arrangeConstraints([
			{
				name: "Each hour",
				dual: null,
				binding: {
					dimensions: ["components", "time"],
					rows: [byHour([1, 0, 1], "G0"), byHour([0, 0, 0], "G1")],
				},
			},
		]);
		await renderConstraints();

		// Act
		const cells = await openCells("Each hour");

		// Assert
		expect(
			screen.getByRole("combobox", { name: "Component" }),
		).toHaveTextContent("G0");
		expect(rowsOf(cells)).toEqual([
			["t1", "—", "Binding"],
			["t2", "—", ""],
			["t3", "—", "Binding"],
		]);
	});

	test("a cell a component holds no row for is a gap in the cells and an empty CSV cell", async () => {
		// Arrange
		const wind = (values: (number | null)[]) => ({
			dimensions: ["components" as const, "time" as const],
			rows: [
				{
					component_type: "Generator",
					component: "wind",
					total: values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
					values,
				},
			],
		});
		arrangeConstraints([
			{
				name: "Wind cap",
				dual: wind([-50, null, 0]),
				binding: wind([1, null, 0]),
			},
		]);
		await renderConstraints();

		// Act
		const cells = await openCells("Wind cap");
		await userEvent.click(
			await screen.findByRole("button", { name: "Download CSV" }),
		);

		// Assert
		expect(rowsOf(cells)).toEqual([
			["t1", "-50", "Binding"],
			["t2", "—", "—"],
			["t3", "0", ""],
		]);
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(await downloads[0]?.text).toBe(
			[
				"component,timestep,dual,binding",
				"wind,t1,-50,1",
				"wind,t2,,",
				"wind,t3,0,0",
			].join("\r\n"),
		);
	});

	test("a per-cell constraint's Download CSV holds every cell", async () => {
		// Arrange
		arrangeConstraints([
			{
				name: "Each hour",
				dual: {
					dimensions: ["components", "time"],
					rows: [byHour([4, 0, 2], "G0"), byHour([1, 1, 1], "G1")],
				},
				binding: {
					dimensions: ["components", "time"],
					rows: [byHour([1, 0, 1], "G0"), byHour([0, 0, 0], "G1")],
				},
			},
		]);
		await renderConstraints();
		await openCells("Each hour");

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Download CSV" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe(`run-${ID}-Each hour.csv`);
		expect(await downloads[0]?.text).toBe(
			[
				"component,timestep,dual,binding",
				"G0,t1,4,1",
				"G0,t2,0,0",
				"G0,t3,2,1",
				"G1,t1,1,0",
				"G1,t2,1,0",
				"G1,t3,1,0",
			].join("\r\n"),
		);
	});

	test("each global constraint shows its dual, mu, in its unit", async () => {
		// Arrange
		arrangeConstraints([], {
			...VERSION_RESULTS.outputs,
			global_constraints: { mu: { co2_limit: -12.5, gas_cap: 0 } },
		});
		server.use(
			getGetFrameworkComponentTypeMockHandler(({ params }) =>
				params.type === "global_constraints"
					? componentTypeDescription("GlobalConstraint", "global_constraints", {
							fields: [
								field("mu", {
									display_name: "Mu",
									unit: "currency/constant",
									is_output: true,
								}),
							],
						})
					: GENERATOR,
			),
		);

		// Act
		await renderConstraints();
		const table = await findGrid("Global constraints");

		// Assert
		await waitFor(() =>
			expect(headersOf(table)).toEqual(["Name", "Dualcurrency/constant"]),
		);
		expect(rowsOf(table)).toEqual([
			["co2_limit", "-12.5"],
			["gas_cap", "0"],
		]);
	});

	test("a gap where a component holds no cell is not counted as a cell", async () => {
		// Arrange
		const wind = (values: (number | null)[]) => ({
			dimensions: ["components" as const, "time" as const],
			rows: [
				{
					component_type: "Generator",
					component: "wind",
					total: values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
					values,
				},
			],
		});
		arrangeConstraints([
			{
				name: "Wind cap",
				dual: wind([-50, null, 0]),
				binding: wind([1, null, 0]),
			},
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Wind cap", "binding")).toHaveTextContent(
			"Binding in 1 of 2 cells",
		);
	});

	test("a failed read of the results shows the problem's detail", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		server.use(
			http.get("*/projects/:project/networks/:name/results", () =>
				problemResponse(500, "internal-error", "The store is down."),
			),
		);

		// Act
		await renderConstraints();

		// Assert
		expect(
			await within(screen.getByRole("tabpanel")).findByText(
				"The store is down.",
			),
		).toBeVisible();
	});

	test("a constraint the run kept no cells of says its duals are not stored and offers no cells", async () => {
		// Arrange
		arrangeConstraints([
			{
				name: "Carrier cap",
				dual: null,
				binding: { dimensions: [], rows: [] },
			},
		]);

		// Act
		await renderConstraints();
		const table = await findGrid("Constraints");

		// Assert
		expect(cellOf(table, "Carrier cap", "binding")).toHaveTextContent(
			"Duals not stored",
		);
		expect(within(table).queryByRole("button", { name: "Cells" })).toBeNull();
	});

	test("a run with no constraints says so", async () => {
		// Arrange
		arrangeConstraints([]);

		// Act
		await renderConstraints();

		// Assert
		expect(await screen.findByText("No constraints.")).toBeVisible();
		expect(screen.queryByRole("grid")).toBeNull();
	});
});

describe("Solved series", () => {
	const downloads = captureDownloads();

	async function openSolvedSeries(attribute: string, component: string) {
		const name = `Open the ${attribute} series of ${component}`;
		await userEvent.click(
			await within(
				await screen.findByTestId(gridTestId.cell(component, attribute)),
			).findByRole("button", { name }),
		);
		return within(await screen.findByRole("dialog"));
	}

	test("an output's series count opens every generator's p, read-only, at the run's version", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		const { router } = await renderRun(`${PAGE}?type=generators`);
		const header = within(
			await screen.findByTestId(gridTestId.headerCell("p")),
		);

		// Act
		await userEvent.click(
			await header.findByRole("link", { name: "2 series" }),
		);

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/projects/Iberia 2035/networks/iberia-base/components/generators/series",
			),
		);
		expect(router.state.location.search).toEqual({
			attribute: "p",
			version: "v-10",
		});
	});

	test("a generator's p chip opens a read-only panel with its statistics read from the output series at the run's version, and Download CSV writes the series", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		const reads: (string | null)[] = [];
		server.use(
			http.get(
				"*/projects/:project/networks/:name/results/series/generators/p/ES1-solar",
				({ request }) => {
					reads.push(new URL(request.url).searchParams.get("version"));
					return HttpResponse.json({
						version_id: "v-10",
						timesteps: ["t1", "t2", "t3"],
						values: [5, 7, 9],
					});
				},
			),
		);
		await renderRun(`${PAGE}?type=generators`);

		// Act
		const sheet = await openSolvedSeries("p", "ES1-solar");
		await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
		await userEvent.click(sheet.getByRole("button", { name: "More" }));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Download CSV" }),
		);

		// Assert
		expect(sheet.getByRole("heading", { name: /ES1-solar/ })).toHaveTextContent(
			"ES1-solar · p",
		);
		expect(sheet.getByText("Read-only")).toBeInTheDocument();
		expect(await sheet.findByText(/^Output of run/)).toHaveTextContent(
			"Output of run 3f2a91c4, version 10",
		);
		expect(sheet.getByRole("link", { name: "3f2a91c4" })).toHaveAttribute(
			"href",
			`/runs/${ID}`,
		);
		expect(stat(sheet, "Min")).toHaveTextContent("5");
		expect(stat(sheet, "Max")).toHaveTextContent("9");
		expect(stat(sheet, "Mean")).toHaveTextContent("7");
		expect(new Set(reads)).toEqual(new Set(["v-10"]));
		expect(sheet.getByRole("link", { name: "Open in grid" })).toHaveAttribute(
			"href",
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series?attribute=p&version=v-10",
		);
		for (const name of [
			"Load from CSV",
			"Copy from another series",
			"Remove series",
			/^Upload for all/,
			/^Download all/,
			"Download template",
		]) {
			expect(sheet.queryByRole("button", { name })).toBeNull();
		}
		expect(downloads.map(({ fileName }) => fileName)).toEqual([
			"ES1-solar-p.csv",
		]);
		expect(await downloads[0]?.text).toBe(
			["timestep,p [MW]", "t1,5", "t2,7", "t3,9"].join("\r\n"),
		);
	});

	test("an input series on a version that is no longer current opens read-only, read at that version", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		const reads: (string | null)[] = [];
		server.use(
			getGetNetworkMockHandler(({ request }) => {
				const versionId = new URL(request.url).searchParams.get("version");
				return network("Iberia 2035", "iberia-base", {
					version_id: versionId ?? "v-11",
					timesteps: ["t1", "t2", "t3"],
					component_counts: { generators: 2, buses: 1 },
				});
			}),
			getGetNetworkSeriesIndexMockHandler({
				version_id: "v-10",
				series: { generators: { p_max_pu: { "ES1-solar": 3 } } },
			}),
			http.get(
				"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
				({ request }) => {
					reads.push(new URL(request.url).searchParams.get("version"));
					return HttpResponse.json({
						version_id: "v-10",
						timesteps: ["t1", "t2", "t3"],
						values: [0.25, 0.5, 0.75],
					});
				},
			),
		);
		await renderRun(`${PAGE}?type=generators`);

		// Act
		const sheet = await openSolvedSeries("p_max_pu", "ES1-solar");

		// Assert
		await waitFor(() => expect(stat(sheet, "Max")).toHaveTextContent("0.75"));
		expect(reads).toEqual(["v-10"]);
		expect(sheet.getByText("Read-only")).toBeInTheDocument();
		expect(sheet.queryByRole("button", { name: "Load from CSV" })).toBeNull();
		expect(sheet.queryByRole("button", { name: "Remove series" })).toBeNull();
		const earlier = await screen.findByTestId(
			gridTestId.cell("1", "ES1-solar"),
		);
		expect(earlier).toHaveTextContent("0.5");
		await userEvent.dblClick(earlier);
		expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
		for (const name of ["Set selected cells", "Fill down", "Undo"]) {
			expect(sheet.queryByRole("button", { name })).toBeNull();
		}
		expect(sheet.getByRole("link", { name: "Open in grid" })).toHaveAttribute(
			"href",
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series?attribute=p_max_pu&version=v-10",
		);
	});

	describe("an input series on the version that is current", () => {
		function arrangeCurrentRead(
			current: () => Response | Promise<Response>,
			versioned: Network,
		) {
			arrangeNetwork();
			arrangeRun(SUCCEEDED);
			server.use(
				http.get("*/projects/:project/networks/:name", ({ request }) =>
					new URL(request.url).searchParams.has("version")
						? HttpResponse.json(versioned)
						: current(),
				),
				getGetNetworkSeriesIndexMockHandler({
					version_id: "v-10",
					series: { generators: { p_max_pu: { "ES1-solar": 3 } } },
				}),
				http.get(
					"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
					() =>
						HttpResponse.json({
							version_id: "v-10",
							timesteps: ["t1", "t2", "t3"],
							values: [0.25, 0.5, 0.75],
						}),
				),
			);
		}
		const AT_V10 = network("Iberia 2035", "iberia-base", {
			version_id: "v-10",
			timesteps: ["t1", "t2", "t3"],
			component_counts: { generators: 2, buses: 1 },
		});

		test("is not offered as read-only while the current version is read", async () => {
			// Arrange
			arrangeCurrentRead(async () => {
				await delay(300);
				return HttpResponse.json(AT_V10);
			}, AT_V10);
			await renderRun(`${PAGE}?type=generators`);

			// Act
			const sheet = await openSolvedSeries("p_max_pu", "ES1-solar");

			// Assert
			expect(sheet.queryByText("Read-only")).toBeNull();
			expect(sheet.queryByRole("link", { name: "Open in grid" })).toBeNull();
			expect(
				await sheet.findByRole("button", { name: "Load from CSV" }),
			).toBeInTheDocument();
			expect(sheet.queryByText("Read-only")).toBeNull();
		});

		test("says the current version could not be read, rather than opening read-only", async () => {
			// Arrange
			arrangeCurrentRead(
				() => problemResponse(500, "internal-error", "The store is down."),
				AT_V10,
			);
			await renderRun(`${PAGE}?type=generators`);

			// Act
			const sheet = await openSolvedSeries("p_max_pu", "ES1-solar");

			// Assert
			expect(
				await sheet.findByText("Could not read the network."),
			).toBeInTheDocument();
			expect(sheet.queryByText("Read-only")).toBeNull();
			expect(sheet.queryByRole("link", { name: "Open in grid" })).toBeNull();
		});
	});

	test("the solved grid offers no + Series on an input with none", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		localStorage.setItem(
			"composer.columns.PyPSA/generators#solved",
			JSON.stringify(["bus", "p_max_pu", "p"]),
		);

		// Act
		await renderRun(`${PAGE}?type=generators`);
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_max_pu"));

		// Assert
		expect(screen.queryByRole("button", { name: /^Add series/ })).toBeNull();
	});
});

describe("Download results (JSON)", () => {
	const downloads = captureDownloads();

	test("fetches the run's results and saves them as a JSON file", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		const reads = arrangeResults();
		await renderRun();

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Download results (JSON)" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(reads).toEqual([ID]);
		expect(downloads[0]?.fileName).toBe(`run-${ID}-results.json`);
		expect(JSON.parse(await (downloads[0]?.text ?? ""))).toEqual(RESULTS);
	});

	test("asks first when the results hold more than 5 million values", async () => {
		// Arrange
		arrangeNetwork({ counts: { generators: 1_999_999, buses: 1 } });
		arrangeRun(SUCCEEDED);
		const reads = arrangeResults();
		await renderRun();

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Download results (JSON)" }),
		);

		// Assert
		const dialog = await screen.findByRole("alertdialog");
		expect(dialog).toHaveTextContent(
			"This download holds about 6,000,000 values and may take a while.",
		);
		expect(reads).toEqual([]);
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Download" }),
		);
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(reads).toEqual([ID]);
	});

	test("a refusal toasts the problem's detail and saves nothing", async () => {
		// Arrange
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		arrangeResults(() =>
			problemResponse(
				409,
				"results-expired",
				"The results of this run are no longer held.",
			),
		);
		await renderRun();

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Download results (JSON)" }),
		);

		// Assert
		expect(
			await screen.findByText("The results of this run are no longer held."),
		).toBeInTheDocument();
		expect(downloads).toEqual([]);
	});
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
	const downloads = captureDownloads();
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

	test("after a later edit, the Results tab says the edit replaced the results, and reads no results", async () => {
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

	test("after a later edit, the run offers neither save as new network nor the download", async () => {
		// Arrange
		arrangeOneVersion("one version");

		// Act
		await renderRun();

		// Assert
		await screen.findByText(REPLACED);
		expect(
			screen.queryByRole("button", { name: "Save as new network…" }),
		).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Download results (JSON)" }),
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
			await screen.findByRole("button", { name: "Download results (JSON)" }),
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
			screen.queryByRole("button", { name: "Download results (JSON)" }),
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

	test("while the run's version is current, the run offers its results and names it the current version", async () => {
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
		expect(
			screen.getByRole("button", { name: "Download results (JSON)" }),
		).toBeVisible();
		expect(screen.queryByText(REPLACED)).toBeNull();
	});

	test("the solved series sheet names the run's version the current version", async () => {
		// Arrange
		arrangeOneVersion("one version", { current: "v-10" });
		await renderRun(`${PAGE}?type=generators`);

		// Act
		await userEvent.click(
			await within(
				await screen.findByTestId(gridTestId.cell("ES1-solar", "p")),
			).findByRole("button", { name: "Open the p series of ES1-solar" }),
		);

		// Assert
		const sheet = within(await screen.findByRole("dialog"));
		expect(await sheet.findByText(/^Output of run/)).toHaveTextContent(
			"Output of run 3f2a91c4, current version",
		);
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

	test("results that expire after the page read the current version toast the note, and the run stops offering them", async () => {
		// Arrange
		let current = "v-10";
		arrangeOneVersion("one version", { current: "v-10" });
		server.use(
			http.get("*/projects/:project/networks/:name", ({ request }) => {
				const asked = new URL(request.url).searchParams.get("version");
				return HttpResponse.json(
					network("Iberia 2035", "iberia-base", {
						version_id: asked ?? current,
						timesteps: ["t1"],
						component_counts: { generators: 2, buses: 1 },
					}),
				);
			}),
		);
		arrangeResults(() => {
			current = "v-11";
			return problemResponse(409, "results-expired", "results are gone");
		});
		await renderRun();

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Download results (JSON)" }),
		);

		// Assert
		expect(await screen.findAllByText(REPLACED)).not.toHaveLength(0);
		expect(screen.queryByText("results are gone")).toBeNull();
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "Download results (JSON)" }),
			).toBeNull(),
		);
		expect(downloads).toEqual([]);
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
	const exports = captureDownloads();

	test("a run seen to succeed sends run_ended once, with the outcome and no name", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const track = startUserpilot();
		arrangeNetwork();
		arrangeResults();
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
		arrangeResults();
		arrangeRun(SUCCEEDED);

		// Act
		await renderRun();

		// Assert
		expect(
			await screen.findByRole("tab", { name: "Results", selected: true }),
		).toBeInTheDocument();
		expect(track).not.toHaveBeenCalledWith("run_ended", expect.anything());
	});

	test("choosing a tab sends results_tab_opened with the tab", async () => {
		// Arrange
		const track = startUserpilot();
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		await renderRun();

		// Act
		await userEvent.click(tab("Log"));

		// Assert
		expect(track).toHaveBeenCalledTimes(1);
		expect(track).toHaveBeenCalledWith("results_tab_opened", { tab: "log" });
	});

	test("choosing the Constraints tab sends results_tab_opened with constraints", async () => {
		// Arrange
		const track = startUserpilot();
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		await renderRun();

		// Act
		await userEvent.click(tab("Constraints"));

		// Assert
		expect(track).toHaveBeenCalledWith("results_tab_opened", {
			tab: "constraints",
		});
	});

	test("a CSV export of a solved type sends results_downloaded with the type, and a JSON export sends nothing", async () => {
		// Arrange
		const track = startUserpilot();
		arrangeNetwork();
		arrangeRun(SUCCEEDED);
		await renderRun();
		await screen.findByTestId(gridTestId.cell("ES1", "v_nom"));
		const exportAs = async (item: string) => {
			await userEvent.click(screen.getByRole("button", { name: "Export" }));
			await userEvent.click(
				await screen.findByRole("menuitem", { name: item }),
			);
		};

		// Act
		await exportAs("JSON");
		expect(track).not.toHaveBeenCalled();
		await exportAs("CSV (selected columns)");

		// Assert
		await waitFor(() => expect(exports).toHaveLength(2));
		expect(track).toHaveBeenCalledTimes(1);
		expect(track).toHaveBeenCalledWith("results_downloaded", {
			table: "buses",
		});
	});
});
