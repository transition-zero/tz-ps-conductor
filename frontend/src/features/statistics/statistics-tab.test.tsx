import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	MeasureQuery,
	MeasureValues,
	NetworkMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getQueryNetworkMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stubPlotRect } from "@/components/chart/testing";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { arrange, CALLIOPE, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { gridText } from "@/test/grid-text";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

type Component = Record<string, string | null>;

interface Fake {
	components: { group: Component; totals: Record<string, number> }[];
	units: Record<string, string>;
	dimensions: Record<string, MeasureValues["dimensions"]>;
}

const PYPSA_RUN: Fake = {
	components: [
		{
			group: {
				component_type: "Generator",
				component: "Z1 wind",
				carrier: "wind",
				bus: "Z1",
			},
			totals: { optimal_capacity: 1842.6, supply: 4000 },
		},
		{
			group: {
				component_type: "Generator",
				component: "Z1 gas",
				carrier: "gas",
				bus: "Z1",
			},
			totals: { optimal_capacity: 850, supply: 2500 },
		},
		{
			group: {
				component_type: "Generator",
				component: "Z2 wind",
				carrier: "wind",
				bus: "Z2",
			},
			totals: { optimal_capacity: 600, supply: 1500 },
		},
		{
			group: {
				component_type: "Store",
				component: "Z1 battery",
				carrier: "battery",
				bus: "Z1",
			},
			totals: { supply: 300 },
		},
	],
	units: { optimal_capacity: "MW", supply: "MWh" },
	dimensions: {
		optimal_capacity: ["components"],
		supply: ["components", "time"],
	},
};

const CALLIOPE_RUN: Fake = {
	components: [
		{
			group: {
				component_type: "TechNode",
				component: "ccgt:region1",
				nodes: "region1",
				techs: "ccgt",
			},
			totals: { optimal_capacity: 30, supply: 120 },
		},
		{
			group: {
				component_type: "TechNode",
				component: "pv:region1",
				nodes: "region1",
				techs: "pv",
			},
			totals: { optimal_capacity: 12, supply: 20 },
		},
		{
			group: {
				component_type: "TechNode",
				component: "pv:region2",
				nodes: "region2",
				techs: "pv",
			},
			totals: { optimal_capacity: 8, supply: 14 },
		},
	],
	units: { optimal_capacity: "power", supply: "energy" },
	dimensions: {
		optimal_capacity: ["components"],
		supply: ["components", "time"],
	},
};

// A line has no bus and a blank carrier, and its two ends.
const WITH_LINE: Fake = {
	...PYPSA_RUN,
	components: [
		...PYPSA_RUN.components,
		{
			group: {
				component_type: "Line",
				component: "Z1-Z2",
				carrier: "",
				bus0: "Z1",
				bus1: "Z2",
			},
			totals: { optimal_capacity: 100 },
		},
	],
};

// Groups and filters as the server does: each measure answers a row per group of the
// components holding it.
function answer(
	run: Fake,
	query: MeasureQuery,
	{ computing = [] as string[] } = {},
): NetworkMeasures {
	const keys = query.group_by ?? [];
	const filters = query.filters ?? {};
	const kept = run.components.filter(({ group }) =>
		Object.entries(filters).every(([key, values]) => {
			const held = group[key];
			return held !== undefined && held !== null && values.includes(held);
		}),
	);
	const names = Object.keys(run.units).filter(
		(name) =>
			query.measures === undefined ||
			query.measures.length === 0 ||
			query.measures.includes(name),
	);
	return {
		version_id: "v1",
		timesteps: [],
		group_by: keys,
		measures: names.map((name) => {
			const totals = new Map<string, { group: Component; total: number }>();
			for (const { group, totals: held } of computing.includes(name)
				? []
				: kept) {
				const total = held[name];
				if (total === undefined) continue;
				const grouped = Object.fromEntries(
					keys.map((key) => [key, group[key] ?? null]),
				);
				const id = JSON.stringify(grouped);
				const was = totals.get(id);
				totals.set(id, {
					group: grouped,
					total: (was?.total ?? 0) + total,
				});
			}
			return {
				name,
				unit: run.units[name] ?? "",
				dimensions: run.dimensions[name] ?? ["components"],
				rows: [...totals.values()].map(({ group, total }) => ({
					group,
					total,
					values: null,
				})),
			};
		}),
		measures_computing: computing,
		measures_unavailable: [],
	};
}

function recordReads(
	respond: (query: MeasureQuery) => NetworkMeasures | Response = (query) =>
		answer(PYPSA_RUN, query),
) {
	const reads: { version: string | null; query: MeasureQuery }[] = [];
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			reads.push({
				version: new URL(request.url).searchParams.get("version"),
				query,
			});
			const answered = respond(query);
			if (answered instanceof Response) throw answered;
			return answered;
		}),
	);
	return reads;
}

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

function measureKeys(keys: string[]) {
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: keys,
		}),
	);
}

function setUpPypsa() {
	arrange({ resultsRunId: "run-1" });
	measureKeys(["carrier", "bus", "bus0", "bus1"]);
}

function setUpCalliope() {
	arrange({ framework: "calliope", types: CALLIOPE, resultsRunId: "run-1" });
	measureKeys(["nodes", "techs"]);
}

// The network at any earlier version holds `run`; the current one holds run-1.
function atEarlierVersion(run: string | null) {
	const current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "succeeded",
		timesteps: [],
		component_counts: {},
		derived_values: [],
		results_run_id: "run-1",
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null
				? current
				: { ...current, version_id: asked, results_run_id: run };
		}),
	);
}

const downloads = captureDownloads();

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	vi.useRealTimers();
});

const table = () => screen.getByRole("grid", { name: "Built-in statistics" });

const tableText = () => gridText(table());

async function open(location: string) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "Statistics" });
	return rendered;
}

const tabs = () => within(screen.getByRole("navigation", { name: "Network" }));

const groupBy = () => within(screen.getByRole("group", { name: "Group by" }));

const groupings = () =>
	groupBy()
		.getAllByRole("button")
		.map((each) => each.textContent);

const grouped = () =>
	groupBy()
		.getAllByRole("button")
		.find((each) => each.getAttribute("aria-pressed") === "true")?.textContent;

const filterChip = (label: string) =>
	within(screen.getByLabelText("Filter the statistics")).queryByRole("button", {
		name: new RegExp(`^${label}( is .*)?$`),
	});

async function openFilter(label: string) {
	const chip = filterChip(label);
	if (chip) {
		await userEvent.click(chip);
		return;
	}
	await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
	await userEvent.click(await screen.findByRole("menuitem", { name: label }));
}

async function choose(label: string, option: string) {
	if (label === "Group by") {
		await userEvent.click(groupBy().getByRole("button", { name: option }));
		return;
	}
	await openFilter(label);
	await userEvent.click(await screen.findByRole("checkbox", { name: option }));
}

test("Statistics sits between Components and Visualisation, and opens grouped by carrier with each measure and its unit", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads();

	// Act
	await open(`${NETWORK}/statistics`);

	// Assert
	expect(
		tabs()
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual([
		"Overview",
		"Map",
		"Components",
		"Statistics",
		"Visualisation",
		"History",
	]);
	expect(tabs().getByRole("link", { name: "Statistics" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await waitFor(() =>
		expect(tableText()).toEqual([
			["carrier", "optimal_capacity", "supply"],
			["battery", "—", "300"],
			["gas", "850", "2,500"],
			["wind", "2,443", "5,500"],
		]),
	);
	// The version the page shows, named even on the current page: with no version the
	// server answers the newest version that succeeded, which is another version once an
	// edit cleared this one's results.
	expect(reads[0]).toEqual({
		version: "v7",
		query: { group_by: ["carrier"], filters: {} },
	});
	expect(grouped()).toBe("Carrier");
});

test("an earlier version's Statistics reads that version's own results", async () => {
	// Arrange
	setUpPypsa();
	atEarlierVersion("run-3");
	const reads = recordReads();

	// Act
	await open(`${NETWORK}/versions/v3/statistics`);

	// Assert
	await waitFor(() =>
		expect(reads.map(({ version }) => version)).toContain("v3"),
	);
	expect(reads.map(({ version }) => version)).not.toContain(null);
	expect(tabs().getByRole("link", { name: "Statistics" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v3/statistics`,
	);
	expect(tabs().getByRole("link", { name: "Statistics" })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test("a grouping given in the address opens the table at it", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads();

	// Act
	await open(`${NETWORK}/statistics?group=bus`);

	// Assert
	await waitFor(() =>
		expect(tableText()).toEqual([
			["bus", "optimal_capacity", "supply"],
			["Z1", "2,693", "6,800"],
			["Z2", "600", "1,500"],
		]),
	);
	expect(reads.map(({ query }) => query.group_by)).toEqual([["bus"]]);
});

test("a grouping the framework does not offer falls back to its default", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads();

	// Act
	await open(`${NETWORK}/statistics?group=techs`);

	// Assert
	await waitFor(() => expect(grouped()).toBe("Carrier"));
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	expect(reads.map(({ query }) => query.group_by)).toEqual([["carrier"]]);
});

test("a grouping Calliope does not offer falls back to its tech", async () => {
	// Arrange
	setUpCalliope();
	const reads = recordReads((query) => answer(CALLIOPE_RUN, query));

	// Act
	await open(`${NETWORK}/statistics?group=carrier`);

	// Assert
	await waitFor(() => expect(grouped()).toBe("Tech"));
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	expect(reads.map(({ query }) => query.group_by)).toEqual([["techs"]]);
});

test("a framework with no keys of its own groups by component type", async () => {
	// Arrange
	setUpPypsa();
	measureKeys([]);
	const reads = recordReads();

	// Act
	await open(`${NETWORK}/statistics?group=carrier`);

	// Assert
	await waitFor(() => expect(grouped()).toBe("Component type"));
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	expect(reads.map(({ query }) => query.group_by)).toEqual([
		["component_type"],
	]);
});

test("Group by offers PyPSA's carrier, component type, component and bus, and Component groups by type and name", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads();
	const { router } = await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));

	// Act
	const offered = groupings();
	await userEvent.click(groupBy().getByRole("button", { name: "Component" }));

	// Assert
	expect(offered).toEqual(["Carrier", "Component type", "Component", "Bus"]);
	await waitFor(() =>
		expect(tableText()).toEqual([
			["component_type", "component", "optimal_capacity", "supply"],
			["Generator", "Z1 gas", "850", "2,500"],
			["Generator", "Z1 wind", "1,843", "4,000"],
			["Generator", "Z2 wind", "600", "1,500"],
			["Store", "Z1 battery", "—", "300"],
		]),
	);
	expect(reads.at(-1)?.query.group_by).toEqual(["component_type", "component"]);
	expect(router.state.location.search).toEqual({ group: "component" });
});

test("a filter keeps only the components holding the values chosen under its key", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads();
	await open(`${NETWORK}/statistics?group=bus`);
	await waitFor(() => expect(tableText()).toHaveLength(3));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
	const keys = (await screen.findAllByRole("menuitem")).map(
		(each) => each.textContent,
	);
	await userEvent.click(screen.getByRole("menuitem", { name: "carrier" }));
	const offered = (await screen.findAllByRole("checkbox")).map(
		(each) =>
			each.getAttribute("aria-label") ?? each.closest("label")?.textContent,
	);
	await userEvent.click(screen.getByRole("checkbox", { name: "wind" }));
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(keys).toEqual(["component_type", "carrier", "bus"]);
	expect(offered).toEqual(["battery", "gas", "wind"]);
	await waitFor(() =>
		expect(tableText()).toEqual([
			["bus", "optimal_capacity", "supply"],
			["Z1", "1,843", "4,000"],
			["Z2", "600", "1,500"],
		]),
	);
	expect(reads.at(-1)?.query).toEqual({
		group_by: ["bus"],
		filters: { carrier: ["wind"] },
	});
	expect(screen.getByRole("button", { name: "carrier is wind" })).toBeVisible();
});

test("filters under two keys both hold, and clearing one keeps the other", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads();
	await open(`${NETWORK}/statistics?group=component`);
	await waitFor(() => expect(tableText()).toHaveLength(5));

	// Act
	await choose("carrier", "wind");
	await userEvent.keyboard("{Escape}");
	await choose("bus", "Z1");
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(reads.at(-1)?.query.filters).toEqual({
			carrier: ["wind"],
			bus: ["Z1"],
		}),
	);
	await waitFor(() =>
		expect(tableText().slice(1)).toEqual([
			["Generator", "Z1 wind", "1,843", "4,000"],
		]),
	);
	await choose("carrier", "wind");
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(reads.at(-1)?.query.filters).toEqual({ bus: ["Z1"] }),
	);
	await waitFor(() =>
		expect(tableText().slice(1)).toEqual([
			["Generator", "Z1 gas", "850", "2,500"],
			["Generator", "Z1 wind", "1,843", "4,000"],
			["Store", "Z1 battery", "—", "300"],
		]),
	);
	expect(filterChip("carrier")).toBeNull();
});

test("Calliope groups by tech at first, and offers its node and tech", async () => {
	// Arrange
	setUpCalliope();
	const reads = recordReads((query) => answer(CALLIOPE_RUN, query));

	// Act
	await open(`${NETWORK}/statistics`);
	await waitFor(() =>
		expect(tableText()).toEqual([
			["techs", "optimal_capacity", "supply"],
			["ccgt", "30", "120"],
			["pv", "20", "34"],
		]),
	);
	await choose("nodes", "region2");
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(reads[0]?.query).toEqual({ group_by: ["techs"], filters: {} });
	await waitFor(() =>
		expect(tableText()).toEqual([
			["techs", "optimal_capacity", "supply"],
			["pv", "8", "14"],
		]),
	);
	expect(groupings()).toEqual(["Tech", "Component type", "Component", "Node"]);
});

test("Export CSV writes each total unformatted, in the table's order, under each key's and measure's id with its unit", async () => {
	// Arrange
	setUpPypsa();
	recordReads();
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("zonal-statistics-by-carrier.csv");
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		'"carrier","optimal_capacity [MW]","supply [MWh]"',
		'"battery","","300"',
		'"gas","850","2500"',
		'"wind","2442.6","5500"',
	]);
});

test("Export CSV waits while another grouping is read, and then writes that grouping", async () => {
	// Arrange
	setUpPypsa();
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			if (query.group_by?.[0] === "bus") await held;
			return answer(PYPSA_RUN, query);
		}),
	);
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));

	// Act
	await choose("Group by", "Bus");

	// Assert
	expect(screen.getByRole("button", { name: "Export CSV" })).toBeDisabled();
	release();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export CSV" })).toBeEnabled(),
	);
	await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)[0]).toBe(
		'"bus","optimal_capacity [MW]","supply [MWh]"',
	);
});

test("a version that holds no results says to solve, and shows no table", async () => {
	// Arrange
	arrange({ resultsRunId: null });
	measureKeys(["carrier"]);
	// The server decides whether the version holds results, so the refusal of the read
	// that would draw the table is what says it holds none.
	const reads = recordReads(() =>
		problem(409, "/problems/network-not-solved", "Not solved."),
	);

	// Act
	await open(`${NETWORK}/statistics`);

	// Assert
	const section = await screen.findByRole("region", {
		name: "Built-in statistics",
	});
	expect(
		await within(section).findByText("No built-in statistics yet"),
	).toBeVisible();
	expect(
		within(section).getByText("Solve the network to see its statistics."),
	).toBeVisible();
	expect(screen.queryByRole("grid")).toBeNull();
	expect(reads).toHaveLength(1);
});

test("an earlier version that holds no results says so, and asks for no solve", async () => {
	// Arrange
	setUpPypsa();
	atEarlierVersion(null);
	const reads = recordReads(() =>
		problem(409, "/problems/network-not-solved", "Not solved."),
	);

	// Act
	await open(`${NETWORK}/versions/v3/statistics`);

	// Assert
	expect(
		await screen.findByText("This version holds no results."),
	).toBeVisible();
	expect(
		screen.queryByText("Solve the network to see its statistics."),
	).toBeNull();
	expect(reads).toHaveLength(1);
});

test("while the solve's measures are still worked out, the table says which, fills them once they are, and stops reading again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	setUpPypsa();
	const run = { computing: ["supply"] };
	const reads = recordReads((query) => answer(PYPSA_RUN, query, run));
	await open(`${NETWORK}/statistics`);
	const status = await screen.findByRole("status", { name: "Table status" });
	await waitFor(() =>
		expect(status).toHaveTextContent("Still being worked out: Supply"),
	);
	await waitFor(() =>
		expect(tableText()).toEqual([
			["carrier", "optimal_capacity", "supply"],
			["gas", "850", "—"],
			["wind", "2,443", "—"],
		]),
	);

	// Act
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	await waitFor(() => expect(tableText()[1]).toEqual(["battery", "—", "300"]));
	const settled = reads.length;
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 2));

	// Assert
	expect(reads).toHaveLength(settled);
	expect(screen.getByRole("status", { name: "Table status" })).toBe(status);
	expect(status).toHaveTextContent(/^$/);
});

test("a server that keeps no run measures says why, and reads none", async () => {
	// Arrange
	setUpPypsa();
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This warehouse keeps no run measures.",
			},
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		}),
	);
	const reads = recordReads();

	// Act
	await open(`${NETWORK}/statistics`);

	// Assert
	expect(
		await screen.findByText("This warehouse keeps no run measures."),
	).toBeVisible();
	expect(screen.queryByRole("grid")).toBeNull();
	expect(reads).toEqual([]);
});

test("a solve whose results are no longer kept says so, and that solving again shows them", async () => {
	// Arrange
	setUpPypsa();
	recordReads(() =>
		problem(
			409,
			"/problems/results-expired",
			"Run run-1's results are no longer available.",
		),
	);

	// Act
	await open(`${NETWORK}/statistics`);

	// Assert
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent("This solve's results are no longer kept");
	expect(alert).toHaveTextContent(
		"Run run-1's results are no longer available.",
	);
	expect(alert).toHaveTextContent(
		"Solve the network again to see its statistics.",
	);
	expect(screen.queryByRole("grid")).toBeNull();
	expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("an earlier version's solve whose results are no longer kept says so, without asking for a solve", async () => {
	// Arrange
	setUpPypsa();
	atEarlierVersion("run-3");
	recordReads(() =>
		problem(
			409,
			"/problems/results-expired",
			"Run run-3's results are no longer available.",
		),
	);

	// Act
	await open(`${NETWORK}/versions/v3/statistics`);

	// Assert
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent("This solve's results are no longer kept");
	expect(alert).toHaveTextContent(
		"Run run-3's results are no longer available.",
	);
	expect(alert).not.toHaveTextContent("Solve the network again");
});

test("a failed read says so, and Try again reads again", async () => {
	// Arrange
	setUpPypsa();
	let failing = true;
	recordReads((query) =>
		failing
			? problem(500, "/problems/internal", "The warehouse did not answer.")
			: answer(PYPSA_RUN, query),
	);
	await open(`${NETWORK}/statistics`);
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent("Couldn't read the statistics.");
	expect(alert).toHaveTextContent("The warehouse did not answer.");

	// Act
	failing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(tableText()).toHaveLength(4));
});

test("a measure the solve's results could not give is told, with why, and keeps its column empty", async () => {
	// Arrange
	setUpPypsa();
	recordReads((query) => ({
		...answer(PYPSA_RUN, query, { computing: ["supply"] }),
		measures_computing: [],
		measures_unavailable: [
			{
				name: "supply",
				reason: "backfill-failed",
				detail: "Out of memory.",
			},
		],
	}));

	// Act
	await open(`${NETWORK}/statistics`);

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("status", { name: "Table status" }),
		).toHaveTextContent("Supply: Out of memory."),
	);
	await waitFor(() => expect(tableText()[1]).toEqual(["gas", "850", "—"]));
});

test("a filter that leaves a measure without a total keeps its column, in the table and its CSV", async () => {
	// Arrange
	setUpPypsa();
	recordReads();
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));

	// Act
	await choose("carrier", "battery");
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(tableText()).toEqual([
			["carrier", "optimal_capacity", "supply"],
			["battery", "—", "300"],
		]),
	);
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export CSV" })).toBeEnabled(),
	);
	await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		'"carrier","optimal_capacity [MW]","supply [MWh]"',
		'"battery","","300"',
	]);
});

test("while another grouping is read, the table shown is marked busy, with no note saying so", async () => {
	// Arrange
	setUpPypsa();
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			if (query.group_by?.[0] === "bus") await held;
			return answer(PYPSA_RUN, query);
		}),
	);
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));

	// Act
	await choose("Group by", "Bus");

	// Assert
	await waitFor(() =>
		expect(table().closest("[aria-busy]")).toHaveAttribute("aria-busy", "true"),
	);
	expect(screen.queryByText(/Updating/)).toBeNull();
	release();
	await waitFor(() => expect(tableText()[0]?.[0]).toBe("bus"));
	expect(table().closest("[aria-busy]")).toHaveAttribute("aria-busy", "false");
});

test("a filter whose values cannot be read says so, and Try again inside its popover reads them, by keyboard, and hands focus to the search", async () => {
	// Arrange
	setUpPypsa();
	let failing = true;
	recordReads((query) =>
		failing && query.group_by?.[0] === "carrier"
			? problem(500, "/problems/internal", "The warehouse did not answer.")
			: answer(PYPSA_RUN, query),
	);
	await open(`${NETWORK}/statistics?group=bus`);
	await waitFor(() => expect(tableText()).toHaveLength(3));
	await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "carrier" }),
	);

	// Act
	const popover = within(
		await screen.findByRole("dialog", { name: "carrier" }),
	);
	expect(
		await popover.findByText("Couldn't read the carrier values."),
	).toBeVisible();
	const retry = popover.getByRole("button", { name: "Try again" });
	retry.focus();
	failing = false;
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(popover.queryByRole("button", { name: "Try again" })).toBeNull(),
	);
	await waitFor(() =>
		expect(
			popover
				.getAllByRole("checkbox")
				.map((each) => each.closest("label")?.textContent),
		).toEqual(["battery", "gas", "wind"]),
	);
	expect(
		popover.getByRole("searchbox", { name: "Search carrier values" }),
	).toHaveFocus();
});

test("a filter whose values are still worked out says so, not that there are none", async () => {
	// Arrange
	setUpPypsa();
	recordReads((query) =>
		query.group_by?.[0] === "carrier"
			? answer(PYPSA_RUN, query, { computing: ["optimal_capacity", "supply"] })
			: answer(PYPSA_RUN, query),
	);
	await open(`${NETWORK}/statistics?group=bus`);
	await waitFor(() => expect(tableText()).toHaveLength(3));

	// Act
	await openFilter("carrier");
	const popover = within(
		await screen.findByRole("dialog", { name: "carrier" }),
	);

	// Assert
	expect(await popover.findByText("Still being worked out…")).toBeVisible();
	expect(popover.queryByText("No values")).toBeNull();
});

test("a background read that fails keeps the table shown and says so, until a read answers again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	setUpPypsa();
	const run = { computing: ["supply"], failing: false };
	recordReads((query) =>
		run.failing
			? problem(500, "/problems/internal", "The warehouse did not answer.")
			: answer(PYPSA_RUN, query, run),
	);
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()[1]).toEqual(["gas", "850", "—"]));
	const status = screen.getByRole("status", { name: "Table status" });

	// Act
	run.failing = true;
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	await waitFor(() =>
		expect(status).toHaveTextContent(
			"Couldn't read the statistics. The warehouse did not answer.",
		),
	);

	// Assert
	expect(tableText()[1]).toEqual(["gas", "850", "—"]);
	expect(screen.queryByRole("alert")).toBeNull();
	expect(screen.getByRole("button", { name: "Export CSV" })).toBeEnabled();
	run.failing = false;
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	await waitFor(() => expect(tableText()[1]).toEqual(["battery", "—", "300"]));
	expect(status).not.toHaveTextContent("Couldn't read");
});

test("a background read that fails offers Try again beside its note, keeping the table", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	setUpPypsa();
	const run = { computing: ["supply"], failing: false };
	recordReads((query) =>
		run.failing
			? problem(500, "/problems/internal", "The warehouse did not answer.")
			: answer(PYPSA_RUN, query, run),
	);
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()[1]).toEqual(["gas", "850", "—"]));
	const status = screen.getByRole("status", { name: "Table status" });
	run.failing = true;
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	await waitFor(() =>
		expect(status).toHaveTextContent("Couldn't read the statistics."),
	);

	// Act
	run.failing = false;
	run.computing = [];
	await userEvent.click(
		within(status).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(tableText()[1]).toEqual(["battery", "—", "300"]));
	expect(status).not.toHaveTextContent("Couldn't read");
	expect(
		within(status).queryByRole("button", { name: "Try again" }),
	).toBeNull();
});

test("a key a component holds blank is offered as a filter named Not set", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads((query) => answer(WITH_LINE, query));
	await open(`${NETWORK}/statistics?group=bus`);
	await waitFor(() => expect(tableText().length).toBeGreaterThan(1));

	// Act
	await openFilter("carrier");
	const blank = await screen.findByRole("checkbox", { name: "Not set" });
	const offered = screen
		.getAllByRole("checkbox")
		.map((each) => each.closest("label")?.textContent);
	await userEvent.click(blank);
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(offered).toEqual(["battery", "gas", "wind", "Not set"]);
	await waitFor(() =>
		expect(reads.at(-1)?.query.filters).toEqual({ carrier: [""] }),
	);
	await waitFor(() =>
		expect(tableText()).toEqual([
			["bus", "optimal_capacity", "supply"],
			["—", "100", "—"],
		]),
	);
});

test("components that do not hold the grouping's key are one row, first, shown blank in the table and its CSV", async () => {
	// Arrange
	setUpPypsa();
	recordReads((query) => answer(WITH_LINE, query));
	await open(`${NETWORK}/statistics?group=bus`);

	// Act
	await waitFor(() =>
		expect(tableText()).toEqual([
			["bus", "optimal_capacity", "supply"],
			["—", "100", "—"],
			["Z1", "2,693", "6,800"],
			["Z2", "600", "1,500"],
		]),
	);
	await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		'"bus","optimal_capacity [MW]","supply [MWh]"',
		'"","100",""',
		'"Z1","2692.6","6800"',
		'"Z2","600","1500"',
	]);
});

test("an earlier version's CSV is named for its version", async () => {
	// Arrange
	setUpPypsa();
	atEarlierVersion("run-3");
	recordReads();
	await open(`${NETWORK}/versions/v3/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("zonal-v3-statistics-by-carrier.csv");
});

test("picking an earlier version in the badge's menu keeps the Statistics tab and its grouping", async () => {
	// Arrange
	arrange({
		resultsRunId: "run-1",
		versions: [6, 7].map((number) => ({
			version_id: `v${number}`,
			version_number: number,
			title: `Edit ${number}`,
			created_at: "2026-11-01T09:30:00Z",
			copied_from: null,
			parent_version_id: `v${number - 1}`,
			status: "succeeded" as const,
		})),
	});
	measureKeys(["carrier", "bus"]);
	recordReads();
	const { router } = await open(`${NETWORK}/statistics?group=bus`);
	await userEvent.click(
		within(screen.getByRole("banner")).getByRole("button", {
			name: /open versions$/,
		}),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Edit 6/ }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			`${NETWORK}/versions/v6/statistics`,
		),
	);
	expect(router.state.location.search).toEqual({ group: "bus" });
});

test("the grouping's columns are frozen at the left, and the measures scroll", async () => {
	// Arrange
	setUpPypsa();
	recordReads();

	// Act
	await open(`${NETWORK}/statistics?group=component`);
	await waitFor(() => expect(tableText()).toHaveLength(5));

	// Assert
	const grid = screen.getByRole("grid", { name: "Built-in statistics" });
	const frozen = () =>
		[
			...grid.querySelectorAll(
				".ag-grid-pinned-left-cells [role='columnheader']",
			),
		].map((header) => header.textContent?.trim());
	await waitFor(() =>
		expect(frozen()).toEqual(["component_type", "component"]),
	);
	expect(
		within(grid)
			.getByRole("columnheader", { name: /^supply/ })
			.closest(".ag-grid-pinned-left-cells"),
	).toBeNull();
});

test("headers name each key and measure by its field name, as the components tab does, and a measure's help gives its label, unit and what it measures", async () => {
	// Arrange
	setUpPypsa();
	recordReads();
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [
				{
					name: "supply",
					arguments: ["components?"],
					description:
						"The energy each component put into the system in each timestep.",
					unit: "MWh",
					dimensions: ["components", "time"],
					component_types: null,
				},
			],
			built_ins: [],
		}),
	);
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));
	const grid = within(
		screen.getByRole("grid", { name: "Built-in statistics" }),
	);

	// Act
	await userEvent.click(
		await grid.findByRole("button", { name: "About Supply" }),
	);

	// Assert
	expect(tableText()[0]).toEqual(["carrier", "optimal_capacity", "supply"]);
	expect(grid.getByText("supply")).toHaveAttribute("title", "Supply");
	const help = await screen.findByRole("dialog");
	expect(help).toHaveTextContent("Supply");
	expect(help).toHaveTextContent("MWh");
	expect(help).toHaveTextContent(
		"The energy each component put into the system in each timestep.",
	);
});

test("each measure's column rounds every value to the same decimals, four significant digits of its largest, and solver noise as 0", async () => {
	// Arrange
	setUpPypsa();
	const generator = (component: string) => ({
		component_type: "Generator",
		component,
		carrier: "gas",
		bus: "Z1",
	});
	recordReads((query) =>
		answer(
			{
				...PYPSA_RUN,
				components: [
					{
						group: generator("a"),
						totals: { optimal_capacity: 0.8512345, supply: 1e10 },
					},
					{
						group: generator("b"),
						totals: { optimal_capacity: 0.05, supply: 1 },
					},
					{
						group: generator("c"),
						totals: { optimal_capacity: 1e-12, supply: 2500 },
					},
				],
			},
			query,
		),
	);

	// Act
	await open(`${NETWORK}/statistics?group=component`);

	// Assert
	await waitFor(() =>
		expect(tableText().slice(1)).toEqual([
			["Generator", "a", "0.8512", "10,000,000,000"],
			["Generator", "b", "0.05", "0"],
			["Generator", "c", "0", "2,500"],
		]),
	);
});

test("a measure over time has a series button in each cell, whose hover reads that group's series alone and charts it", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads((query) => {
		const answered = answer(PYPSA_RUN, query);
		if (!query.over_time) return answered;
		return {
			...answered,
			timesteps: ["2030-01-01T00:00:00Z", "2030-01-01T01:00:00Z"],
			measures: answered.measures.map((measure) => ({
				...measure,
				rows: measure.rows.map((row) => ({ ...row, values: [2000, 3500] })),
			})),
		};
	});
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));
	const grid = within(
		screen.getByRole("grid", { name: "Built-in statistics" }),
	);

	// Act
	await userEvent.hover(
		await grid.findByRole("button", { name: "Supply of wind over time" }),
	);

	// Assert
	expect(
		grid.queryByRole("button", { name: /^Optimal capacity of .* over time$/ }),
	).toBeNull();
	expect(
		await screen.findByRole("img", { name: "Supply of wind" }),
	).toBeInTheDocument();
	expect(reads.at(-1)?.query).toEqual({
		measures: ["supply"],
		group_by: ["carrier"],
		filters: { carrier: ["wind"] },
		over_time: true,
	});
});

test("a hover on a series' value and button charts its series too", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics`);
	const button = await screen.findByRole("button", {
		name: "Supply of wind over time",
	});
	const value = button.parentElement;
	if (value === null) throw new Error("the series button has no parent");

	// Act
	await userEvent.hover(value);

	// Assert
	expect(
		await screen.findByRole("img", { name: "Supply of wind" }),
	).toBeInTheDocument();
});

test("a series card opened by hover sends preview_opened once", async () => {
	// Arrange
	const track = startUserpilot();
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics`);
	const button = await screen.findByRole("button", {
		name: "Supply of wind over time",
	});

	// Act
	await userEvent.hover(button);
	await screen.findByRole("img", { name: "Supply of wind" });

	// Assert
	expect(
		track.mock.calls.filter(([event]) => event === "preview_opened"),
	).toEqual([["preview_opened", { what: "statistic_preview", from: "hover" }]]);
});

const SERIES_CARD = "[data-slot=series-card]";

async function hoverSeriesCard() {
	await userEvent.hover(
		await screen.findByRole("button", { name: "Supply of wind over time" }),
	);
	const chart = await screen.findByRole("img", { name: "Supply of wind" });
	const shown = chart.closest<HTMLElement>(SERIES_CARD);
	if (shown === null) throw new Error("the chart is not in a series card");
	return { chart, shown };
}

const overTimeValues =
	(values: number[]) =>
	(query: MeasureQuery): NetworkMeasures => {
		const answered = OVER_TIME(query);
		if (!query.over_time) return answered;
		return {
			...answered,
			measures: answered.measures.map((measure) => ({
				...measure,
				rows: measure.rows.map((row) => ({ ...row, values })),
			})),
		};
	};

test("a series card shows the series' Mean and Range, like a component's series card", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics`);

	// Act
	const { shown } = await hoverSeriesCard();

	// Assert
	expect(within(shown).getByText("Mean").nextElementSibling).toHaveTextContent(
		/^2,750$/,
	);
	expect(within(shown).getByText("Range").nextElementSibling).toHaveTextContent(
		/^2,000 – 3,500$/,
	);
});

test("reading a series card's chart shows the step's time and value in place of Mean and Range, over no readout of its own", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	stubPlotRect(254, 136);
	await open(`${NETWORK}/statistics`);
	const { chart, shown } = await hoverSeriesCard();

	// Act
	chart.focus();
	await userEvent.keyboard("{End}");

	// Assert
	const line = shown.querySelector('[aria-live="polite"]');
	await waitFor(() =>
		expect(line).toHaveTextContent(/^1 Jan 2030, 01:00\s*3,500$/),
	);
	expect(within(shown).queryByText("Mean")).toBeNull();
	expect(shown.querySelector('[data-slot="chart-readout"]')).toBeNull();
});

test("a series card reads solver noise as 0 in its figures and its chart's reading, as the cell does", async () => {
	// Arrange
	setUpPypsa();
	recordReads(overTimeValues([2.74e-14, 2.36e-15]));
	stubPlotRect(254, 136);
	await open(`${NETWORK}/statistics`);
	const { chart, shown } = await hoverSeriesCard();
	const mean = within(shown).getByText("Mean").nextElementSibling;
	const range = within(shown).getByText("Range").nextElementSibling;

	// Act
	chart.focus();
	await userEvent.keyboard("{End}");

	// Assert
	expect(mean).toHaveTextContent(/^0$/);
	expect(range).toHaveTextContent(/^0 – 0$/);
	const line = shown.querySelector('[aria-live="polite"]');
	await waitFor(() => expect(line).toHaveTextContent(/01:00\s*0$/));
});

test("a series card keeps a step's value that is small beside the column's totals but not noise beside a step's share of them", async () => {
	// Arrange
	setUpPypsa();
	recordReads(overTimeValues([3e-6, 3e-6]));
	await open(`${NETWORK}/statistics`);

	// Act
	const { shown } = await hoverSeriesCard();

	// Assert
	expect(within(shown).getByText("Mean").nextElementSibling).toHaveTextContent(
		/^0\.000003$/,
	);
});

test.each([
	["after its card opened", true],
	["before its card opened", false],
])(
	"a click on a series' value %s opens the panel and leaves no card open",
	async (_, waitForCard) => {
		// Arrange
		setUpPypsa();
		recordReads(OVER_TIME);
		await open(`${NETWORK}/statistics`);
		const button = await screen.findByRole("button", {
			name: "Supply of wind over time",
		});
		const value = button.parentElement as HTMLElement;
		await userEvent.hover(value);
		if (waitForCard) await screen.findByRole("img", { name: "Supply of wind" });

		// Act
		await userEvent.click(value);

		// Assert
		await screen.findByRole("region", { name: "wind" });
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(document.querySelector(SERIES_CARD)).toBeNull();
	},
);

test("a modified click on a series' value opens no panel and leaves its card open", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics`);
	const button = await screen.findByRole("button", {
		name: "Supply of wind over time",
	});
	const value = button.parentElement as HTMLElement;
	await userEvent.hover(value);
	await screen.findByRole("img", { name: "Supply of wind" });

	// Act
	const user = userEvent.setup();
	await user.keyboard("{Meta>}");
	await user.click(value);
	await user.keyboard("{/Meta}");

	// Assert
	expect(screen.queryByRole("region", { name: "wind" })).toBeNull();
	expect(document.querySelector(SERIES_CARD)).not.toBeNull();
});

const OVER_TIME = (query: MeasureQuery): NetworkMeasures => {
	const answered = answer(PYPSA_RUN, query);
	if (!query.over_time) return answered;
	return {
		...answered,
		timesteps: ["2030-01-01T00:00:00Z", "2030-01-01T01:00:00Z"],
		measures: answered.measures.map((measure) => ({
			...measure,
			rows: measure.rows.map((row) => ({ ...row, values: [2000, 3500] })),
		})),
	};
};

test.each([
	["the cell", (button: HTMLElement) => button.closest("[role=gridcell]")],
	["its series button", (button: HTMLElement) => button],
])(
	"a click on %s of a measure over time opens the series in a panel, with its statistics, chart and values",
	async (_, target) => {
		// Arrange
		setUpPypsa();
		recordReads(OVER_TIME);
		await open(`${NETWORK}/statistics`);
		const button = await screen.findByRole("button", {
			name: "Supply of wind over time",
		});

		// Act
		fireEvent.click(target(button) as HTMLElement);

		// Assert
		const panel = within(await screen.findByRole("region", { name: "wind" }));
		expect(panel.getByText("supply · MWh")).toBeInTheDocument();
		expect(await panel.findByText("Mean")).toBeInTheDocument();
		expect(
			panel.getByRole("img", { name: "Supply of wind" }),
		).toBeInTheDocument();
		const values = within(
			await panel.findByRole("grid", { name: "Values of supply" }),
		);
		expect(await values.findByText("3,500")).toBeInTheDocument();
	},
);

test("an address with a filter and a series opens the series under that filter, and another grouping keeps the filter", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads(OVER_TIME);
	const filter = encodeURIComponent(JSON.stringify({ bus: ["Z1"] }));
	const series = encodeURIComponent(
		JSON.stringify({ measure: "supply", row: ["wind"] }),
	);

	// Act
	const { router } = await open(
		`${NETWORK}/statistics?group=carrier&filter=${filter}&series=${series}`,
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "bus is Z1" }),
	).toBeVisible();
	await screen.findByRole("region", { name: "wind" });
	await waitFor(() =>
		expect(reads.find(({ query }) => query.over_time)?.query.filters).toEqual({
			bus: ["Z1"],
			carrier: ["wind"],
		}),
	);
	await choose("Group by", "Bus");
	await waitFor(() =>
		expect(router.state.location.search).toEqual({
			group: "bus",
			filter: { bus: ["Z1"] },
		}),
	);
});

test("a pointer's click on a series cell opens its panel and leaves focus on the cell, where a copy starts", async () => {
	// Arrange
	const user = userEvent.setup();
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics?group=carrier`);
	await screen.findByRole("button", { name: "Supply of wind over time" });
	const cell = screen.getByRole("gridcell", { name: /^5,500/ });

	// Act
	await user.click(cell);

	// Assert
	await screen.findByRole("region", { name: "wind" });
	expect(cell).toHaveFocus();
});

test.each([
	["Shift", { shiftKey: true }],
	["Ctrl", { ctrlKey: true }],
	["Cmd", { metaKey: true }],
])(
	"a %s-click on a series cell is left to the cell range and opens no panel",
	async (_, modifier) => {
		// Arrange
		setUpPypsa();
		recordReads(OVER_TIME);
		const { router } = await open(`${NETWORK}/statistics?group=carrier`);
		await screen.findByRole("button", { name: "Supply of wind over time" });

		// Act
		fireEvent.click(screen.getByRole("gridcell", { name: /^5,500/ }), {
			detail: 1,
			...modifier,
		});

		// Assert
		await new Promise((done) => setTimeout(done, 50));
		expect(screen.queryByRole("region", { name: "wind" })).toBeNull();
		expect(router.state.location.search).toEqual({ group: "carrier" });
	},
);

test("a double-click on a series cell opens its panel, with one history entry", async () => {
	// Arrange
	const user = userEvent.setup();
	setUpPypsa();
	recordReads(OVER_TIME);
	const { router } = await open(`${NETWORK}/statistics?group=carrier`);
	await screen.findByRole("button", { name: "Supply of wind over time" });
	const entries = router.history.length;

	// Act
	await user.dblClick(screen.getByRole("gridcell", { name: /^5,500/ }));

	// Assert
	await screen.findByRole("region", { name: "wind" });
	expect(router.history.length).toBe(entries + 1);
});

test("Escape in the series panel closes it and takes focus back to the series' cell", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics`);
	fireEvent.click(
		await screen.findByRole("button", { name: "Supply of wind over time" }),
	);
	await screen.findByRole("region", { name: "wind" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "wind" })).toBeNull(),
	);
	await waitFor(() =>
		expect(screen.getByRole("gridcell", { name: /^5,500/ })).toHaveFocus(),
	);
});

test("Back from an open series closes its panel and takes focus back to the series' cell", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	const { router } = await open(`${NETWORK}/statistics?group=carrier`);
	fireEvent.click(
		await screen.findByRole("button", { name: "Supply of wind over time" }),
	);
	const panel = await screen.findByRole("region", { name: "wind" });
	await waitFor(() => expect(panel).toHaveFocus());

	// Act
	await act(async () => router.history.back());

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "wind" })).toBeNull(),
	);
	await waitFor(() =>
		expect(screen.getByRole("gridcell", { name: /^5,500/ })).toHaveFocus(),
	);
});

test("a filter that leaves out the open series' row closes its panel", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	const { router } = await open(`${NETWORK}/statistics?group=carrier`);
	fireEvent.click(
		await screen.findByRole("button", { name: "Supply of wind over time" }),
	);
	await screen.findByRole("region", { name: "wind" });
	const entries = router.history.length;

	// Act
	await choose("carrier", "gas");
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "wind" })).toBeNull(),
	);
	expect(router.state.location.search).toEqual({
		group: "carrier",
		filter: { carrier: ["gas"] },
	});
	expect(router.history.length).toBe(entries + 1);
});

test.each([
	["a measure that does not run over time", "optimal_capacity", ["wind"]],
	["a row the table does not hold", "supply", ["solar"]],
	["a row with a value too many", "supply", ["wind", "Z1"]],
])(
	"an address naming %s opens no panel, and the address drops it",
	async (_, measure, row) => {
		// Arrange
		setUpPypsa();
		recordReads(OVER_TIME);
		const series = encodeURIComponent(JSON.stringify({ measure, row }));

		// Act
		const { router } = await open(
			`${NETWORK}/statistics?group=carrier&series=${series}`,
		);

		// Assert
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ group: "carrier" }),
		);
		expect(screen.queryByRole("region", { name: "wind" })).toBeNull();
	},
);

test("an address naming a series under a grouping the framework does not offer opens no panel, and the address takes the grouping shown", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	const series = encodeURIComponent(
		JSON.stringify({ measure: "supply", row: ["wind"] }),
	);

	// Act
	const { router } = await open(
		`${NETWORK}/statistics?group=bus0&series=${series}`,
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ group: "carrier" }),
	);
	expect(screen.queryByRole("region", { name: "wind" })).toBeNull();
});

test("an address naming a series under a grouping the framework does not offer drops it at once, though its measure is still worked out", async () => {
	// Arrange
	setUpPypsa();
	recordReads((query) => answer(PYPSA_RUN, query, { computing: ["supply"] }));
	const series = encodeURIComponent(
		JSON.stringify({ measure: "supply", row: ["wind"] }),
	);

	// Act
	const { router } = await open(
		`${NETWORK}/statistics?group=bus0&series=${series}`,
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ group: "carrier" }),
	);
});

test("an address naming a series under a grouping the framework does not offer drops it though the table cannot be read", async () => {
	// Arrange
	setUpPypsa();
	recordReads(() =>
		problem(500, "/problems/internal", "The warehouse did not answer."),
	);
	const series = encodeURIComponent(
		JSON.stringify({ measure: "supply", row: ["wind"] }),
	);

	// Act
	const { router } = await open(
		`${NETWORK}/statistics?group=bus0&series=${series}`,
	);

	// Assert
	await screen.findByRole("alert");
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ group: "carrier" }),
	);
});

test("while the table and then the series are read again under new filters, the open series offers no download, and then shows the filtered series", async () => {
	// Arrange
	setUpPypsa();
	let releaseTable = () => {};
	const tableHeld = new Promise<void>((done) => {
		releaseTable = done;
	});
	let releaseSeries = () => {};
	const seriesHeld = new Promise<void>((done) => {
		releaseSeries = done;
	});
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			if (query.filters?.bus === undefined) return OVER_TIME(query);
			if (!query.over_time) {
				await tableHeld;
				return OVER_TIME(query);
			}
			await seriesHeld;
			const answered = OVER_TIME(query);
			return {
				...answered,
				measures: answered.measures.map((measure) => ({
					...measure,
					rows: measure.rows.map((row) => ({ ...row, values: [7, 9] })),
				})),
			};
		}),
	);
	await open(`${NETWORK}/statistics?group=carrier`);
	fireEvent.click(
		await screen.findByRole("button", { name: "Supply of wind over time" }),
	);
	const panel = within(await screen.findByRole("region", { name: "wind" }));
	await panel.findByRole("button", { name: "Download CSV" });

	// Act
	await choose("bus", "Z1");
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(panel.queryByRole("button", { name: "Download CSV" })).toBeNull(),
	);
	releaseTable();
	await waitFor(() =>
		expect(tableText().slice(1)).toContainEqual(["wind", "1,843", "4,000"]),
	);
	expect(panel.queryByRole("button", { name: "Download CSV" })).toBeNull();
	releaseSeries();
	const values = within(
		await panel.findByRole("grid", { name: "Values of supply" }),
	);
	expect(await values.findByText("9")).toBeInTheDocument();
	expect(
		await panel.findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
});

test("an address naming a series still worked out from the solve opens its panel once it is", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	setUpPypsa();
	const run = { computing: ["supply"] };
	recordReads((query) =>
		query.over_time ? OVER_TIME(query) : answer(PYPSA_RUN, query, run),
	);
	const series = encodeURIComponent(
		JSON.stringify({ measure: "supply", row: ["wind"] }),
	);
	const { router } = await open(
		`${NETWORK}/statistics?group=carrier&series=${series}`,
	);
	await waitFor(() => expect(tableText()[1]).toEqual(["gas", "850", "—"]));
	expect(router.state.location.search).toEqual({
		group: "carrier",
		series: { measure: "supply", row: ["wind"] },
	});

	// Act
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	expect(await screen.findByRole("region", { name: "wind" })).toBeVisible();
});

test("ticking a filter value with a series open keeps the focus in the filter's list once the table is read again", async () => {
	// Arrange
	const user = userEvent.setup();
	setUpPypsa();
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			if (query.filters?.bus !== undefined && !query.over_time) await held;
			return OVER_TIME(query);
		}),
	);
	await open(`${NETWORK}/statistics?group=carrier`);
	fireEvent.click(
		await screen.findByRole("button", { name: "Supply of wind over time" }),
	);
	await screen.findByRole("region", { name: "wind" });
	await openFilter("bus");
	const z1 = await screen.findByRole("checkbox", { name: "Z1" });

	// Act
	await user.click(z1);
	release();

	// Assert
	await waitFor(() =>
		expect(tableText().slice(1)).toEqual([
			["battery", "—", "300"],
			["gas", "850", "2,500"],
			["wind", "1,843", "4,000"],
		]),
	);
	expect(screen.getByRole("region", { name: "wind" })).toBeVisible();
	expect(z1).toHaveFocus();
});

test("opening a series puts it in the address, and picking another grouping closes the panel", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	const { router } = await open(`${NETWORK}/statistics`);
	fireEvent.click(
		await screen.findByRole("button", { name: "Supply of wind over time" }),
	);
	await screen.findByRole("region", { name: "wind" });
	await waitFor(() =>
		expect(router.state.location.search).toEqual({
			group: "carrier",
			series: { measure: "supply", row: ["wind"] },
		}),
	);

	// Act
	await choose("Group by", "Bus");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "wind" })).toBeNull(),
	);
	expect(router.state.location.search).toEqual({ group: "bus" });
});

test("an address naming a series opens its panel", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	const series = encodeURIComponent(
		JSON.stringify({ measure: "supply", row: ["wind"] }),
	);

	// Act
	await open(`${NETWORK}/statistics?group=carrier&series=${series}`);

	// Assert
	const panel = within(await screen.findByRole("region", { name: "wind" }));
	expect(panel.getByText("supply · MWh")).toBeInTheDocument();
});

test("a row's series is read under the tab's filters and every key of the row, a component by its type and name", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics?group=component`);
	await waitFor(() => expect(tableText()).toHaveLength(5));
	await choose("carrier", "wind");
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(tableText()).toHaveLength(3));

	// Act
	await userEvent.hover(
		await screen.findByRole("button", {
			name: "Supply of Generator · Z1 wind over time",
		}),
	);

	// Assert
	await screen.findByRole("img", { name: "Supply of Generator · Z1 wind" });
	expect(reads.at(-1)?.query).toEqual({
		measures: ["supply"],
		group_by: ["component_type", "component"],
		filters: {
			carrier: ["wind"],
			component_type: ["Generator"],
			component: ["Z1 wind"],
		},
		over_time: true,
	});
});

test("while the table is read again under new filters, its rows offer no series, whose read would not match them", async () => {
	// Arrange
	setUpPypsa();
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			if (query.filters?.carrier !== undefined && !query.over_time) await held;
			return OVER_TIME(query);
		}),
	);
	await open(`${NETWORK}/statistics?group=bus`);
	await screen.findByRole("button", { name: "Supply of Z1 over time" });

	// Act
	await choose("carrier", "wind");
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("button", { name: "Supply of Z1 over time" }),
		).toBeNull(),
	);
	release();
	expect(
		await screen.findByRole("button", { name: "Supply of Z1 over time" }),
	).toBeVisible();
});

test("a range of the table copies with its headers, each value unrounded", async () => {
	// Arrange
	const user = userEvent.setup();
	setUpPypsa();
	recordReads();
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(4));
	await user.click(
		within(screen.getByRole("grid", { name: "Built-in statistics" })).getByRole(
			"gridcell",
			{ name: "wind" },
		),
	);
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await navigator.clipboard.readText()).toBe(
			"carrier\toptimal_capacity\nwind\t2442.6",
		),
	);
});

test("Enter on a series cell the grid's focus moved to opens its series panel", async () => {
	// Arrange
	const user = userEvent.setup();
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics`);
	await screen.findByRole("button", { name: "Supply of wind over time" });
	await user.click(screen.getByRole("gridcell", { name: "wind" }));
	await user.keyboard("{ArrowRight}{ArrowRight}");
	expect(screen.getByRole("gridcell", { name: /^5,500/ })).toHaveFocus();
	expect(screen.queryByRole("region", { name: "wind" })).toBeNull();

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(await screen.findByRole("region", { name: "wind" })).toBeVisible();
});

test("a pointer's click on a series button its hover opened opens the series panel and closes the card", async () => {
	// Arrange
	setUpPypsa();
	recordReads(OVER_TIME);
	await open(`${NETWORK}/statistics`);
	const button = await screen.findByRole("button", {
		name: "Supply of wind over time",
	});
	await userEvent.hover(button);
	await screen.findByRole("img", { name: "Supply of wind" });

	// Act
	fireEvent.click(button, { detail: 1 });

	// Assert
	const panel = await screen.findByRole("region", { name: "wind" });
	await waitFor(() =>
		expect(screen.getAllByRole("img", { name: "Supply of wind" })).toEqual([
			within(panel).getByRole("img", { name: "Supply of wind" }),
		]),
	);
});

const WITH_GAPS: Fake = {
	...PYPSA_RUN,
	components: [
		...PYPSA_RUN.components,
		{
			group: { component_type: "Generator", component: "blank", carrier: "" },
			totals: { supply: 10 },
		},
		{
			group: { component_type: "Generator", component: "none" },
			totals: { supply: 5 },
		},
	],
};

test("a blank key's row offers its series as Not set and reads it under the blank, and a missing key's row offers none", async () => {
	// Arrange
	setUpPypsa();
	const reads = recordReads((query) => {
		const answered = answer(WITH_GAPS, query);
		return query.over_time
			? {
					...OVER_TIME(query),
					measures: answered.measures.map((measure) => ({
						...measure,
						rows: measure.rows.map((row) => ({ ...row, values: [4, 6] })),
					})),
				}
			: answered;
	});
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(6));

	// Act
	await userEvent.hover(
		await screen.findByRole("button", { name: "Supply of Not set over time" }),
	);

	// Assert
	await screen.findByRole("img", { name: "Supply of Not set" });
	expect(
		screen
			.getAllByRole("button", { name: /^Supply of .* over time$/ })
			.map((button) => button.getAttribute("aria-label")),
	).toEqual([
		"Supply of Not set over time",
		"Supply of battery over time",
		"Supply of gas over time",
		"Supply of wind over time",
	]);
	expect(reads.at(-1)?.query.filters).toEqual({ carrier: [""] });
});

test("a copy of the keys leaves a blank key and a missing one empty, as the CSV does", async () => {
	// Arrange
	const user = userEvent.setup();
	setUpPypsa();
	recordReads((query) => answer(WITH_GAPS, query));
	await open(`${NETWORK}/statistics`);
	await waitFor(() => expect(tableText()).toHaveLength(6));
	await user.click(
		within(
			screen.getByRole("grid", { name: "Built-in statistics" }),
		).getAllByRole("gridcell", { name: "—" })[0] as HTMLElement,
	);
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await navigator.clipboard.readText()).toBe("carrier\n\n\nbattery"),
	);
});
