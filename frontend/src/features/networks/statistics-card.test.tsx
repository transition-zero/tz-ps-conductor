import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	DerivedValue,
	DerivedValueResult,
	DerivedValueResults,
	MeasureQuery,
	NetworkVersion,
	RunMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunMockHandler,
	getGetRunResponseMock,
	getQueryRunMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { arrange, CALLIOPE, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { gridText } from "@/test/grid-text";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

type Component = Record<string, string | null>;

interface Fake {
	components: { group: Component; totals: Record<string, number> }[];
	units: Record<string, string>;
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
	],
	units: { optimal_capacity: "MW", supply: "MWh" },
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
};

function answer(
	run: Fake,
	query: MeasureQuery,
	{ computing = [] as string[] } = {},
): RunMeasures {
	const keys = query.group_by ?? [];
	return {
		run_id: "run-1",
		timesteps: [],
		group_by: keys,
		measures: Object.keys(run.units).map((name) => {
			const totals = new Map<string, { group: Component; total: number }>();
			for (const { group, totals: held } of computing.includes(name)
				? []
				: run.components) {
				const total = held[name];
				if (total === undefined) continue;
				const grouped = Object.fromEntries(
					keys.map((key) => [key, group[key] ?? null]),
				);
				const id = JSON.stringify(grouped);
				totals.set(id, {
					group: grouped,
					total: (totals.get(id)?.total ?? 0) + total,
				});
			}
			return {
				name,
				unit: run.units[name] ?? "",
				dimensions: ["components"],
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

const figure = (total: number): DerivedValueResult["value"] => ({
	dimensions: [],
	rows: [{ component_type: null, component: null, total, values: null }],
});

const WIND_SHARE: DerivedValueResult = {
	name: "Wind share",
	expression: 'sum(supply(Generator[carrier="wind"])) / sum(supply(Generator))',
	unit: "%",
	description: "",
	value: figure(42.5),
	problem: null,
};

const BY_COMPONENT: DerivedValueResult = {
	name: "Capacity by component",
	expression: "optimal_capacity(Generator)",
	unit: "MW",
	description: "",
	value: {
		dimensions: ["components"],
		rows: [
			{
				component_type: "Generator",
				component: "North",
				total: 1,
				values: null,
			},
			{
				component_type: "Generator",
				component: "South",
				total: 2,
				values: null,
			},
			{ component_type: "Store", component: "North", total: 3, values: null },
			{ component_type: "Store", component: "South", total: 4, values: null },
		],
	},
	problem: null,
};

const OVER_TIME: DerivedValueResult = {
	name: "System price",
	expression: "mean(Bus.marginal_price)",
	unit: "£/MWh",
	description: "",
	value: {
		dimensions: ["time"],
		rows: [
			{ component_type: null, component: null, total: 90, values: [40, 50] },
		],
	},
	problem: null,
};

const FAILING: DerivedValueResult = {
	name: "Curtailment share",
	expression: "curtailment(Generator) / supply(Generator)",
	unit: "%",
	description: "",
	value: null,
	problem: {
		severity: "error",
		message: "supply(Generator) is zero everywhere.",
		position: null,
		end: null,
	},
};

const listed = ({
	name,
	expression,
	unit,
	description,
}: DerivedValueResult): DerivedValue => ({
	name,
	expression,
	unit,
	description,
});

const TIMESTEPS = ["2030-01-01 00:00", "2030-01-01 01:00"];

const downloads = captureDownloads();

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	vi.useRealTimers();
});

function measureKeys(keys: string[]) {
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: keys,
		}),
	);
}

const version = (number: number): NetworkVersion => ({
	version_id: `v${number}`,
	version_number: number,
	title: `Edit ${number}`,
	created_at: "2026-11-01T09:30:00Z",
	copied_from: null,
	parent_version_id: null,
	status: "succeeded",
});

interface SetUp {
	calliope?: boolean;
	solved?: boolean;
	statistics?: DerivedValueResult[];
	computing?: string[];
	respond?: (query: MeasureQuery) => RunMeasures | Promise<RunMeasures>;
}

function setUp({
	calliope = false,
	solved = true,
	statistics = [],
	computing = [],
	respond,
}: SetUp = {}) {
	const run = calliope ? CALLIOPE_RUN : PYPSA_RUN;
	const network = arrange({
		...(calliope && { framework: "calliope", types: CALLIOPE }),
		counts: {},
		versionCounts: {},
		resultsRunId: solved ? "run-1" : null,
		derivedValues: statistics.map(listed),
		versions: [version(6), version(7)],
	});
	measureKeys(calliope ? ["nodes", "techs"] : ["carrier", "bus"]);
	const reads: { run: string; query: MeasureQuery }[] = [];
	server.use(
		getQueryRunMeasuresMockHandler(async ({ params, request }) => {
			const query = (await request.json()) as MeasureQuery;
			reads.push({ run: String(params.id), query });
			return respond?.(query) ?? answer(run, query, { computing });
		}),
		getGetNetworkDerivedValueResultsMockHandler(
			computing.length > 0
				? {
						version_id: "v7",
						authoring_run_id: "run-1",
						timesteps: TIMESTEPS,
						derived_values: statistics.map((each) => ({
							...each,
							value: { dimensions: [], rows: [] },
							problem: null,
						})),
						measures_computing: [],
						measures_unavailable: [],
						is_live: true,
					}
				: ({
						version_id: "v7",
						authoring_run_id: "run-1",
						timesteps: TIMESTEPS,
						derived_values: statistics,
						measures_computing: [],
						measures_unavailable: [],
						is_live: true,
					} satisfies DerivedValueResults),
		),
		getGetRunMockHandler(
			getGetRunResponseMock({
				id: "run-1",
				status: "succeeded",
				output_version_id: "v7",
				started_at: "2026-12-06T14:00:00Z",
				finished_at: "2026-12-06T14:05:00Z",
			}),
		),
	);
	return { network, reads };
}

// The network at any earlier version holds `run`; the current one holds run-1.
function atEarlierVersion(
	run: string | null | ((version: string) => string | null),
) {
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
				: {
						...current,
						version_id: asked,
						results_run_id: typeof run === "function" ? run(asked) : run,
					};
		}),
	);
}

const card = () => screen.findByRole("region", { name: "Statistics" });
const table = () => screen.getByRole("grid", { name: "Built-in statistics" });
const tableText = () => gridText(table());

async function open(location = NETWORK) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	return rendered;
}

test("the Statistics card sits between the Network and Constraints cards", async () => {
	// Arrange
	setUp();

	// Act
	await open();

	// Assert
	await card();
	expect(
		screen
			.getAllByRole("heading", { level: 2 })
			.map((heading) => heading.textContent)
			.filter((text) =>
				["Network", "Statistics", "Constraints", "Version history"].includes(
					text ?? "",
				),
			),
	).toEqual(["Network", "Statistics", "Constraints", "Version history"]);
});

test("PyPSA's table opens grouped by carrier, with each measure and its unit and the solve it comes from", async () => {
	// Arrange
	const { reads } = setUp();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(tableText()).toEqual([
			["Carrier", "Optimal capacity (MW)", "Supply (MWh)"],
			["gas", "850", "2,500"],
			["wind", "2,442.6", "5,500"],
		]),
	);
	expect(reads[0]).toEqual({
		run: "run-1",
		query: { group_by: ["carrier"], filters: {} },
	});
	expect(
		within(await card()).getByText(/^From the solve of v7 · /),
	).toBeVisible();
});

test("Calliope's table opens grouped by tech, and Group by offers its keys", async () => {
	// Arrange
	setUp({ calliope: true });

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(tableText()).toEqual([
			["Tech", "Optimal capacity (power)", "Supply (energy)"],
			["ccgt", "30", "120"],
			["pv", "20", "34"],
		]),
	);
	const groups = within(
		within(await card()).getByRole("group", { name: "Group by" }),
	);
	expect(groups.getAllByRole("button").map((each) => each.textContent)).toEqual(
		["Tech", "Component type", "Node", "Component"],
	);
});

test("Group by regroups the table, and Open table opens the tab at that grouping", async () => {
	// Arrange
	const { reads } = setUp();
	await open();
	await waitFor(() => expect(tableText()).toHaveLength(3));
	const open_ = within(await card()).getByRole("link", { name: "Open table" });
	expect(open_).toHaveAttribute("href", `${NETWORK}/statistics?group=carrier`);

	// Act
	await userEvent.click(
		within(await card()).getByRole("button", { name: "Bus" }),
	);

	// Assert
	await waitFor(() =>
		expect(tableText()).toEqual([
			["Bus", "Optimal capacity (MW)", "Supply (MWh)"],
			["Z1", "2,692.6", "6,500"],
			["Z2", "600", "1,500"],
		]),
	);
	expect(reads.at(-1)?.query.group_by).toEqual(["bus"]);
	expect(
		within(await card()).getByRole("button", { name: "Bus" }),
	).toHaveAttribute("aria-pressed", "true");
	expect(
		within(await card()).getByRole("link", { name: "Open table" }),
	).toHaveAttribute("href", `${NETWORK}/statistics?group=bus`);
});

test("Export CSV writes the table the card shows", async () => {
	// Arrange
	setUp();
	await open();
	await waitFor(() => expect(tableText()).toHaveLength(3));

	// Act
	await userEvent.click(
		within(await card()).getByRole("button", { name: "Export CSV" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("zonal-statistics-by-carrier.csv");
	expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
		'"carrier","optimal_capacity [MW]","supply [MWh]"',
		'"gas","850","2500"',
		'"wind","2442.6","5500"',
	]);
});

test("each custom statistic is listed with its expression, and a figure shows its value", async () => {
	// Arrange
	setUp({ statistics: [WIND_SHARE, BY_COMPONENT, OVER_TIME] });

	// Act
	await open();

	// Assert
	const list = await within(await card()).findByRole("list", {
		name: "Custom statistics",
	});
	const rows = within(list).getAllByRole("listitem");
	expect(rows.map((row) => row.textContent)).toEqual([
		`Wind share${WIND_SHARE.expression}42.5%`,
		`Capacity by component${BY_COMPONENT.expression}4 components`,
		`System price${OVER_TIME.expression}2 values`,
	]);
	expect(
		within(rows[1] as HTMLElement).getByRole("link", { name: "4 components" }),
	).toHaveAttribute("href", `${NETWORK}/statistics?group=carrier`);
});

test("a custom statistic with a problem shows it in place of a value", async () => {
	// Arrange
	setUp({ statistics: [FAILING] });

	// Act
	await open();

	// Assert
	expect(
		await within(await card()).findByText(
			"supply(Generator) is zero everywhere.",
		),
	).toBeVisible();
});

test("while the solve's measures are worked out, a custom statistic says it is still being worked out", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	setUp({ statistics: [WIND_SHARE], computing: ["supply"] });

	// Act
	await open();

	// Assert
	expect(
		await within(await card()).findByText("Still being worked out"),
	).toBeVisible();
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	expect(within(await card()).queryByRole("alert")).toBeNull();
});

test("a version no solve wrote says so, and reads no statistics", async () => {
	// Arrange
	const { reads } = setUp({ solved: false, statistics: [WIND_SHARE, FAILING] });

	// Act
	await open();

	// Assert
	const body = within(await card());
	expect(
		await body.findByText(
			"This version has no solve yet. Its statistics show once it is solved.",
		),
	).toBeVisible();
	expect(
		body.getByText("2 custom statistics are waiting for a solve"),
	).toBeVisible();
	expect(body.queryByRole("grid")).toBeNull();
	expect(body.queryByRole("button", { name: "Export CSV" })).toBeNull();
	expect(reads).toEqual([]);
});

test("while the table is read, the card shows a loading state", async () => {
	// Arrange
	setUp({
		respond: async (query) => {
			await delay("infinite");
			return answer(PYPSA_RUN, query);
		},
	});

	// Act
	await open();

	// Assert
	expect(
		await within(await card()).findByRole("status", {
			name: "Loading statistics",
		}),
	).toBeVisible();
	expect(screen.queryByRole("grid")).toBeNull();
});

test("a server that keeps no run values says so, and lists the custom statistics as needing them", async () => {
	// Arrange
	setUp({ statistics: [WIND_SHARE] });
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
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);

	// Act
	await open();

	// Assert
	const body = within(await card());
	expect(
		await body.findByText(
			"Built-in statistics need run values, which this server does not keep.",
		),
	).toBeVisible();
	expect(body.getByText("This warehouse keeps no run measures.")).toBeVisible();
	const row = body.getByRole("listitem");
	expect(row).toHaveTextContent(
		`Wind share${WIND_SHARE.expression}Needs run values`,
	);
	expect(body.queryByRole("grid")).toBeNull();
});

test("an earlier version's card is read only, reads that version's solve and opens the tab at that version", async () => {
	// Arrange
	atEarlierVersion("run-3");
	const { reads } = setUp();
	atEarlierVersion("run-3");

	// Act
	await open(`${NETWORK}/versions/v6`);

	// Assert
	const body = within(await card());
	expect(await body.findByText("v3 · read only")).toBeVisible();
	await waitFor(() => expect(tableText()).toHaveLength(3));
	expect(reads.map(({ run }) => run)).toEqual(["run-3"]);
	expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v6/statistics?group=carrier`,
	);
});

test("an earlier version no solve wrote says so", async () => {
	// Arrange
	setUp();
	atEarlierVersion(null);

	// Act
	await open(`${NETWORK}/versions/v6`);

	// Assert
	expect(
		await within(await card()).findByText(
			"No solve wrote this version's results.",
		),
	).toBeVisible();
});

test("moving to another earlier version never shows the figures of the one left", async () => {
	// Arrange
	setUp();
	atEarlierVersion((asked) => (asked === "v6" ? "run-3" : "run-4"));
	const { router } = await open(`${NETWORK}/versions/v6`);
	await waitFor(() => expect(tableText()).toHaveLength(3));
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getQueryRunMeasuresMockHandler(async ({ params, request }) => {
			const query = (await request.json()) as MeasureQuery;
			if (params.id === "run-4") await held;
			return answer(PYPSA_RUN, query);
		}),
	);

	// Act
	await act(async () => router.navigate({ href: `${NETWORK}/versions/v5` }));

	// Assert
	expect(
		await within(await card()).findByRole("status", {
			name: "Loading statistics",
		}),
	).toBeVisible();
	expect(
		screen.queryByRole("grid", { name: "Built-in statistics" }),
	).toBeNull();
	release();
	await waitFor(() => expect(tableText()).toHaveLength(3));
});
