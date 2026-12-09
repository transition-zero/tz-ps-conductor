import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	DerivedValue,
	DerivedValueResult,
	DerivedValueResults,
	MeasureQuery,
	NetworkMeasures,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getQueryNetworkMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunMockHandler,
	getGetRunResponseMock,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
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
import { capabilities, server } from "@/test/server";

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
): NetworkMeasures {
	const keys = query.group_by ?? [];
	return {
		version_id: "v1",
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

const BOTH: DerivedValueResult = {
	name: "Dispatch",
	expression: "supply(Generator) + withdrawal(Store)",
	unit: "MW",
	description: "",
	value: {
		dimensions: ["components", "time"],
		rows: [
			{
				component_type: "Generator",
				component: "North",
				total: 30,
				values: [10, 20],
			},
			{
				component_type: "Store",
				component: "North",
				total: 12,
				values: [5, 7],
			},
			{
				component_type: "Generator",
				component: "South",
				total: 1,
				values: [1, null],
			},
			{ component_type: "Store", component: "South", total: 2, values: [1, 1] },
		],
	},
	problem: null,
};

const NEEDS_MEASURE: DerivedValueResult = {
	name: "Supply total",
	expression: "sum(supply(Generator))",
	unit: "MWh",
	description: "",
	value: null,
	problem: {
		severity: "error",
		message: "supply needs run values, which this server does not keep.",
		position: null,
		end: null,
	},
};

const OTHER_RUN: Fake = {
	components: [
		{
			group: {
				component_type: "Generator",
				component: "S1 solar",
				carrier: "solar",
				bus: "Z9",
			},
			totals: { optimal_capacity: 70, supply: 90 },
		},
	],
	units: PYPSA_RUN.units,
};

const THIRD_RUN: Fake = {
	components: [
		{
			group: {
				component_type: "Generator",
				component: "H1 hydro",
				carrier: "hydro",
				bus: "Z8",
			},
			totals: { optimal_capacity: 33, supply: 44 },
		},
	],
	units: PYPSA_RUN.units,
};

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

interface Live {
	computing: string[];
	failing: boolean;
	// The custom statistics' results cannot be read.
	derivedFailing?: boolean;
	// A read of the custom statistics answers when this is released.
	derivedHold?: Promise<void>;
}

interface SetUp {
	calliope?: boolean;
	solved?: boolean;
	statistics?: DerivedValueResult[] | (() => DerivedValueResult[]);
	live?: Live;
	respond?: (query: MeasureQuery) => NetworkMeasures | Response;
}

function setUp({
	calliope = false,
	solved = true,
	statistics = [],
	live = { computing: [], failing: false },
	respond,
}: SetUp = {}) {
	const run = calliope ? CALLIOPE_RUN : PYPSA_RUN;
	const read = typeof statistics === "function" ? statistics : () => statistics;
	const network = arrange({
		...(calliope && { framework: "calliope", types: CALLIOPE }),
		counts: {},
		versionCounts: {},
		resultsRunId: solved ? "run-1" : null,
		derivedValues: read().map(listed),
		versions: [version(6), version(7)],
	});
	measureKeys(calliope ? ["nodes", "techs"] : ["carrier", "bus"]);
	const reads: { version: string | null; query: MeasureQuery }[] = [];
	const derivedReads = { count: 0 };
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			reads.push({
				version: new URL(request.url).searchParams.get("version"),
				query,
			});
			// The server refuses a read of a version that holds no results.
			if (!solved) throw notSolved();
			if (live.failing)
				throw problem(
					500,
					"/problems/internal",
					"The warehouse did not answer.",
				);
			const answered =
				respond?.(query) ?? answer(run, query, { computing: live.computing });
			if (answered instanceof Response) throw answered;
			return answered;
		}),
		getGetNetworkDerivedValueResultsMockHandler(async () => {
			derivedReads.count += 1;
			if (!solved) throw notSolved();
			if (live.derivedFailing)
				throw problem(500, "/problems/internal", "The results did not answer.");
			await live.derivedHold;
			return {
				version_id: "v7",
				authoring_run_id: "run-1",
				timesteps: TIMESTEPS,
				derived_values: read(),
				measures_computing: [],
				measures_unavailable: [],
				is_live: true,
			} satisfies DerivedValueResults;
		}),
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
	return { network, reads, live, derivedReads };
}

const notSolved = () =>
	problem(409, "/problems/network-not-solved", "The network is not solved.");

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

// The network at any earlier version holds `run`; the current one holds run-1.
function atEarlierVersion(
	run: string | null,
	calliope = false,
	statistics: DerivedValueResult[] = [],
) {
	// A version the mock gives no run holds no results, so the server refuses its reads.
	if (run === null)
		server.use(
			getQueryNetworkMeasuresMockHandler(() => {
				throw notSolved();
			}),
			getGetNetworkDerivedValueResultsMockHandler(() => {
				throw notSolved();
			}),
		);
	const current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: calliope ? "calliope" : "pypsa",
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
						results_run_id: run,
						derived_values: statistics.map(listed),
					};
		}),
	);
}

function withoutRunValues() {
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This warehouse keeps no run measures.",
			},
		}),
	);
}

const FRAMEWORKS = [
	["PyPSA", false, "carrier"],
	["Calliope", true, "techs"],
] as const;

const card = () => screen.findByRole("region", { name: "Statistics" });
const table = () => screen.getByRole("grid", { name: "Built-in statistics" });
const tableText = () => gridText(table());

async function open(location = NETWORK) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	return rendered;
}

// The custom statistics' first answer is in and drawn, so what shows is theirs and not the wait for it.
async function answered(
	derivedReads: { count: number },
	queryClient: { isFetching: () => number },
) {
	await waitFor(() => expect(derivedReads.count).toBeGreaterThan(0));
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

const advance = (ms: number) =>
	act(async () => vi.advanceTimersByTimeAsync(ms));

// A read answers in real time, so a poll that follows one is due only once it has.
async function advanceUntil(done: () => boolean) {
	for (let at = 0; at < 30 && !done(); at++) {
		await advance(RUN_POLL_MS);
		await new Promise((settle) => setTimeout(settle, 50));
	}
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

test("PyPSA's table opens grouped by carrier, with each measure, under no subtitle", async () => {
	// Arrange
	const { reads } = setUp();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(tableText()).toEqual([
			["carrier", "optimal_capacity", "supply"],
			["gas", "850", "2,500"],
			["wind", "2,443", "5,500"],
		]),
	);
	expect(reads[0]).toEqual({
		version: null,
		query: { group_by: ["carrier"], filters: {} },
	});
	expect(within(await card()).queryByText(/^From the solve/)).toBeNull();
});

test("Calliope's table opens grouped by tech, and Group by offers its keys", async () => {
	// Arrange
	setUp({ calliope: true });

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(tableText()).toEqual([
			["techs", "optimal_capacity", "supply"],
			["ccgt", "30", "120"],
			["pv", "20", "34"],
		]),
	);
	const groups = within(
		within(await card()).getByRole("group", { name: "Group by" }),
	);
	expect(groups.getAllByRole("button").map((each) => each.textContent)).toEqual(
		["Tech", "Component type", "Node"],
	);
});

test("Group by leaves out each bus of a branch and each component", async () => {
	// Arrange
	setUp();
	measureKeys(["carrier", "bus", "bus0", "bus1"]);

	// Act
	await open();

	// Assert
	const groups = within(
		within(await card()).getByRole("group", { name: "Group by" }),
	);
	await waitFor(() =>
		expect(
			groups.getAllByRole("button").map((each) => each.textContent),
		).toEqual(["Carrier", "Component type", "Bus"]),
	);
});

test("Group by regroups the table, and Open table opens the tab at that grouping", async () => {
	// Arrange
	const { reads } = setUp();
	await open();
	await waitFor(() => expect(tableText()).toHaveLength(3));
	expect(
		within(await card()).getByRole("link", { name: "Open table" }),
	).toHaveAttribute("href", `${NETWORK}/statistics?group=carrier`);

	// Act
	await userEvent.click(
		within(await card()).getByRole("button", { name: "Bus" }),
	);

	// Assert
	await waitFor(() =>
		expect(tableText()).toEqual([
			["bus", "optimal_capacity", "supply"],
			["Z1", "2,693", "6,500"],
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

const supplyOverTime = (query: MeasureQuery): NetworkMeasures => {
	const answered = answer(PYPSA_RUN, query);
	return {
		...answered,
		timesteps: query.over_time
			? ["2030-01-01T00:00:00Z", "2030-01-01T01:00:00Z"]
			: [],
		measures: answered.measures
			.filter(({ name }) => query.measures?.includes(name) ?? true)
			.map((measure) =>
				measure.name === "supply"
					? {
							...measure,
							dimensions: ["components", "time"],
							rows: measure.rows.map((row) => ({
								...row,
								values: query.over_time ? [2000, 3500] : null,
							})),
						}
					: measure,
			),
	};
};

test("a series button opens the Statistics tab at the card's grouping, with that row's series beside the table", async () => {
	// Arrange
	setUp({ respond: supplyOverTime });
	const { router } = await open();
	await waitFor(() => expect(tableText()).toHaveLength(3));

	// Act
	await userEvent.click(
		within(table()).getByRole("button", { name: "Supply of wind over time" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/statistics`),
	);
	expect(router.state.location.search).toEqual({
		group: "carrier",
		series: { measure: "supply", row: ["wind"] },
	});
	const panel = within(await screen.findByRole("region", { name: "wind" }));
	expect(
		await panel.findByRole("grid", { name: "Values of supply" }),
	).toBeInTheDocument();
});

test("while another grouping is read, the rows shown offer no series, whose row the new grouping would not have", async () => {
	// Arrange
	setUp({ respond: supplyOverTime });
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			if (query.group_by?.[0] === "bus") await held;
			return supplyOverTime(query);
		}),
	);
	await open();
	await waitFor(() => expect(tableText()).toHaveLength(3));
	await within(table()).findByRole("button", {
		name: "Supply of wind over time",
	});

	// Act
	await userEvent.click(
		within(await card()).getByRole("button", { name: "Bus" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(table()).queryByRole("button", {
				name: "Supply of wind over time",
			}),
		).toBeNull(),
	);
	release();
	expect(
		await within(table()).findByRole("button", {
			name: "Supply of Z1 over time",
		}),
	).toBeVisible();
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

test("each custom statistic is listed with its expression, a figure shows its value, and the others say how much they hold and in what unit", async () => {
	// Arrange
	setUp({ statistics: [WIND_SHARE, BY_COMPONENT, OVER_TIME, BOTH] });

	// Act
	await open();

	// Assert
	const rowsOf = async () =>
		within(
			within(await card()).getByRole("list", { name: "Custom statistics" }),
		).getAllByRole("listitem");
	await within(await card()).findByRole("list", { name: "Custom statistics" });
	await waitFor(async () =>
		expect((await rowsOf()).map((row) => row.textContent)).toEqual([
			`Wind share${WIND_SHARE.expression}42.5%`,
			`Capacity by component${BY_COMPONENT.expression}4 componentsMW`,
			`System price${OVER_TIME.expression}2 values£/MWh`,
			`Dispatch${BOTH.expression}4 components · 2 timestepsMW`,
		]),
	);
	const rows = await rowsOf();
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

test("while the solve's measures are worked out, a statistic that has no value yet says it is still being worked out", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { derivedReads } = setUp({
		statistics: () => [{ ...WIND_SHARE, value: { dimensions: [], rows: [] } }],
		live: { computing: ["supply"], failing: false },
	});

	// Act
	const { queryClient } = await open();
	await answered(derivedReads, queryClient);

	// Assert
	expect(
		await within(await card()).findByText("Still being worked out"),
	).toBeVisible();
	await advance(RUN_POLL_MS);
	expect(within(await card()).queryByRole("alert")).toBeNull();
});

test("while the solve's measures are worked out, a statistic's own problem still shows as its problem", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	setUp({
		statistics: [FAILING],
		live: { computing: ["supply"], failing: false },
	});

	// Act
	await open();

	// Assert
	expect(
		await within(await card()).findByText(
			"supply(Generator) is zero everywhere.",
		),
	).toBeVisible();
	expect(within(await card()).queryByText("Still being worked out")).toBeNull();
});

test("a value read while the measures are worked out says it may change, and the completed value replaces it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live = { computing: ["supply"], failing: false };
	setUp({
		statistics: () => [
			live.computing.length > 0
				? { ...WIND_SHARE, value: figure(0) }
				: WIND_SHARE,
		],
		live,
	});
	await open();
	const body = within(await card());
	const note = "Values may change while the solve's measures are worked out.";
	expect(await body.findByText(note)).toBeVisible();
	expect(body.getByText("0")).toBeVisible();

	// Act
	live.computing = [];
	await advanceUntil(() => screen.queryByText("42.5") !== null);

	// Assert
	expect(await body.findByText("42.5")).toBeVisible();
	expect(body.queryByText(note)).toBeNull();
	expect(body.queryByText("0")).toBeNull();
});

test("a refresh of the custom statistics that fails after a value showed keeps the value and shows the failure with Try again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live: Live = { computing: ["supply"], failing: false };
	setUp({
		statistics: () => [{ ...WIND_SHARE, value: figure(0) }],
		live,
	});
	await open();
	const body = within(await card());
	expect(await body.findByText("0")).toBeVisible();

	// Act
	live.derivedFailing = true;
	await advanceUntil(
		() => screen.queryByText("Couldn't read the custom statistics.") !== null,
	);

	// Assert
	const alert = (
		await body.findByText("Couldn't read the custom statistics.")
	).closest("[role=alert]") as HTMLElement;
	expect(body.getByText("0")).toBeVisible();
	live.derivedFailing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);
	await waitFor(() =>
		expect(body.queryByText("Couldn't read the custom statistics.")).toBeNull(),
	);
	expect(body.getByText("0")).toBeVisible();
});

test("the note stays, and a provisional value is not shown as final, until the read after the measures are worked out has answered", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live: Live = { computing: ["supply"], failing: false };
	const { reads } = setUp({
		statistics: () => [
			live.computing.length > 0
				? { ...WIND_SHARE, value: figure(0) }
				: WIND_SHARE,
		],
		live,
	});
	await open();
	const body = within(await card());
	const note = "Values may change while the solve's measures are worked out.";
	expect(await body.findByText(note)).toBeVisible();
	let release = () => {};
	live.derivedHold = new Promise<void>((done) => {
		release = done;
	});
	const probes = reads.length;

	// Act
	live.computing = [];
	await advanceUntil(() => reads.length > probes);
	await advance(RUN_POLL_MS);
	await advance(RUN_POLL_MS);

	// Assert
	expect(body.getByText(note)).toBeVisible();
	expect(body.getByText("0")).toBeVisible();
	live.derivedHold = undefined;
	release();
	expect(await body.findByText("42.5")).toBeVisible();
	expect(body.queryByText(note)).toBeNull();
});

test("while the first probe of the measures has failed, a statistic with no rows is still being worked out, not settled", async () => {
	// Arrange
	const live: Live = { computing: [], failing: true };
	const { derivedReads } = setUp({
		statistics: () => [
			{ ...BY_COMPONENT, value: { dimensions: ["components"], rows: [] } },
		],
		live,
	});

	// Act
	const { queryClient } = await open();
	await waitFor(() => expect(derivedReads.count).toBeGreaterThan(0));
	await waitFor(() =>
		expect(
			queryClient.isFetching({
				predicate: ({ queryKey }) =>
					String(queryKey[0]).includes("derived-values"),
			}),
		).toBe(0),
	);

	// Assert
	const body = within(await card());
	expect(await body.findByText("Still being worked out")).toBeVisible();
	expect(body.queryByText("No component matched")).toBeNull();
});

test("a final read that fails keeps the values provisional, with the failure beside them, until a read succeeds", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live: Live = { computing: ["supply"], failing: false };
	setUp({
		statistics: () => [
			live.computing.length > 0
				? { ...WIND_SHARE, value: figure(0) }
				: WIND_SHARE,
		],
		live,
	});
	await open();
	const body = within(await card());
	const note = "Values may change while the solve's measures are worked out.";
	expect(await body.findByText(note)).toBeVisible();

	// Act
	live.computing = [];
	live.derivedFailing = true;
	await advanceUntil(
		() => screen.queryByText("Couldn't read the custom statistics.") !== null,
	);

	// Assert
	const alert = (
		await body.findByText("Couldn't read the custom statistics.")
	).closest("[role=alert]") as HTMLElement;
	expect(body.getByText("0")).toBeVisible();
	expect(body.getByText(note)).toBeVisible();
	live.derivedFailing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);
	expect(await body.findByText("42.5")).toBeVisible();
	expect(body.queryByText(note)).toBeNull();
});

test("a statistic the backend answers with one empty total while the measures are worked out is still being worked out, and the completed value replaces it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live = { computing: ["supply"], failing: false };
	const { derivedReads } = setUp({
		statistics: () => [
			live.computing.length > 0
				? {
						...WIND_SHARE,
						value: {
							dimensions: [],
							rows: [
								{
									component_type: null,
									component: null,
									total: null,
									values: null,
								},
							],
						},
					}
				: WIND_SHARE,
		],
		live,
	});

	// Act
	const { queryClient } = await open();
	await answered(derivedReads, queryClient);
	const body = within(await card());

	// Assert
	expect(await body.findByText("Still being worked out")).toBeVisible();
	expect(
		body.queryByText(
			"Values may change while the solve's measures are worked out.",
		),
	).toBeNull();
	live.computing = [];
	await advanceUntil(() => screen.queryByText("42.5") !== null);
	expect(await body.findByText("42.5")).toBeVisible();
	expect(body.queryByText("Still being worked out")).toBeNull();
});

test("a failed read of the custom statistics shows the failure with Try again, even while the measures are worked out", async () => {
	// Arrange
	const live = { computing: ["supply"], failing: false, derivedFailing: true };
	setUp({ statistics: [WIND_SHARE], live });
	await open();
	const body = within(await card());

	// Act
	const alert = await body.findByText("Couldn't read the custom statistics.");

	// Assert
	expect(alert).toBeVisible();
	expect(body.queryByText("Still being worked out")).toBeNull();
	live.derivedFailing = false;
	await userEvent.click(
		within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", {
			name: "Try again",
		}),
	);
	expect(await body.findByText("42.5")).toBeVisible();
});

test.each(FRAMEWORKS)(
	"%s: a version that holds no results lists its custom statistics by name, offers Open table, and shows no table",
	async (_, calliope) => {
		// Arrange
		const { reads } = setUp({
			calliope,
			solved: false,
			statistics: [WIND_SHARE, FAILING],
		});

		// Act
		await open();

		// Assert
		const body = within(await card());
		expect(
			await body.findByText(
				"This version has no solve yet. Its statistics show once it is solved.",
			),
		).toBeVisible();
		expect(body.getAllByRole("listitem").map((row) => row.textContent)).toEqual(
			[
				`Wind share${WIND_SHARE.expression}`,
				`Curtailment share${FAILING.expression}`,
			],
		);
		expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
			"href",
			`${NETWORK}/statistics`,
		);
		expect(body.queryByRole("grid")).toBeNull();
		expect(body.queryByRole("button", { name: "Export CSV" })).toBeNull();
		// The server decides whether the version holds results, so the table's read and
		// the custom statistics' measures read each ask it and are refused.
		expect(reads).toHaveLength(2);
	},
);

test.each(FRAMEWORKS)(
	"%s: while the table is read, the card shows a loading state",
	async (_, calliope) => {
		// Arrange
		setUp({ calliope });
		server.use(
			getQueryNetworkMeasuresMockHandler(async () => {
				await delay("infinite");
				return answer(PYPSA_RUN, {});
			}),
		);

		// Act
		await open();

		// Assert
		expect(
			await within(await card()).findByRole("status", {
				name: "Loading statistics",
			}),
		).toBeVisible();
		expect(screen.queryByRole("grid")).toBeNull();
	},
);

test.each(FRAMEWORKS)(
	"%s: a server that keeps no run values says so and offers Open table, and each custom statistic still shows its value or its own problem",
	async (_, calliope) => {
		// Arrange
		setUp({ calliope, statistics: [WIND_SHARE, NEEDS_MEASURE] });
		withoutRunValues();

		// Act
		await open();

		// Assert
		const body = within(await card());
		expect(
			await body.findByText(
				"Built-in statistics need run values, which this server does not keep.",
			),
		).toBeVisible();
		expect(
			body.getByText("This warehouse keeps no run measures."),
		).toBeVisible();
		expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
			"href",
			`${NETWORK}/statistics`,
		);
		await waitFor(() =>
			expect(
				body.getAllByRole("listitem").map((row) => row.textContent),
			).toEqual([
				`Wind share${WIND_SHARE.expression}42.5%`,
				`Supply total${NEEDS_MEASURE.expression}supply needs run values, which this server does not keep.`,
			]),
		);
		expect(body.queryByRole("grid")).toBeNull();
		expect(body.queryByText(/^From the solve/)).toBeNull();
	},
);

test.each(FRAMEWORKS)(
	"%s: an earlier version's card is read only, reads that version's solve and opens the tab at that version",
	async (_, calliope, firstColumn) => {
		// Arrange
		const { reads } = setUp({ calliope });
		atEarlierVersion("run-3", calliope);

		// Act
		await open(`${NETWORK}/versions/v6`);

		// Assert
		const body = within(await card());
		await waitFor(() => expect(tableText()).toHaveLength(3));
		expect(body.queryByText(/read only/)).toBeNull();
		await waitFor(() => expect(tableText()[0]?.[0]).toBe(firstColumn));
		expect(reads.map(({ version }) => version)).toEqual(["v6"]);
		expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
			"href",
			`${NETWORK}/versions/v6/statistics?group=${calliope ? "techs" : "carrier"}`,
		);
	},
);

test("an earlier version's CSV is named for its version", async () => {
	// Arrange
	setUp();
	atEarlierVersion("run-3");
	await open(`${NETWORK}/versions/v6`);
	await waitFor(() => expect(tableText()).toHaveLength(3));

	// Act
	await userEvent.click(
		within(await card()).getByRole("button", { name: "Export CSV" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("zonal-v3-statistics-by-carrier.csv");
});

test.each(FRAMEWORKS)(
	"%s: an earlier version that holds no results says so, and lists its custom statistics",
	async (_, calliope) => {
		// Arrange
		setUp({ calliope });
		atEarlierVersion(null, calliope, [WIND_SHARE, FAILING]);

		// Act
		await open(`${NETWORK}/versions/v6`);

		// Assert
		const body = within(await card());
		expect(
			await body.findByText("This version holds no results."),
		).toBeVisible();
		expect(body.queryByText(/Solve the network/)).toBeNull();
		expect(body.getAllByRole("listitem").map((row) => row.textContent)).toEqual(
			[
				`Wind share${WIND_SHARE.expression}`,
				`Curtailment share${FAILING.expression}`,
			],
		);
	},
);

test("an earlier version whose custom statistics were never worked out says no solve wrote its results, and asks for no solve", async () => {
	// Arrange
	setUp();
	atEarlierVersion("run-3", false, [WIND_SHARE]);
	server.use(
		getGetNetworkDerivedValueResultsMockHandler(() => {
			throw problem(409, "/problems/network-not-solved", "Not solved.");
		}),
	);

	// Act
	await open(`${NETWORK}/versions/v6`);

	// Assert
	const body = within(await card());
	expect(await body.findByText("This version holds no results.")).toBeVisible();
	expect(body.queryByText("Solve the network to see its value.")).toBeNull();
});

test("moving between versions shows each version's own figures and custom statistics, never the one left", async () => {
	// Arrange
	const { network } = setUp({ statistics: [WIND_SHARE] });
	const own: Record<
		string,
		{ run: string; fake: Fake; statistics: DerivedValueResult[] }
	> = {
		v6: { run: "run-3", fake: OTHER_RUN, statistics: [BY_COMPONENT] },
		v5: { run: "run-4", fake: THIRD_RUN, statistics: [OVER_TIME] },
	};
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	let releaseCustom = () => {};
	const heldCustom = new Promise<void>((done) => {
		releaseCustom = done;
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			const version = asked === null ? undefined : own[asked];
			return asked === null || version === undefined
				? network
				: {
						...network,
						version_id: asked,
						results_run_id: version.run,
						derived_values: version.statistics.map(listed),
					};
		}),
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			const asked = new URL(request.url).searchParams.get("version");
			const version = asked === null ? undefined : own[asked];
			if (asked === "v5") await held;
			return answer(version?.fake ?? PYPSA_RUN, query);
		}),
		getGetNetworkDerivedValueResultsMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === "v5") await heldCustom;
			return {
				version_id: asked ?? "v7",
				authoring_run_id: null,
				timesteps: TIMESTEPS,
				derived_values:
					asked === null ? [WIND_SHARE] : (own[asked]?.statistics ?? []),
				measures_computing: [],
				measures_unavailable: [],
				is_live: true,
			};
		}),
	);
	const { router } = await open();
	const names = async () =>
		within(await card())
			.queryAllByRole("listitem")
			.map((row) => row.querySelector("span")?.textContent);
	await waitFor(() => expect(tableText()[1]?.[0]).toBe("gas"));
	await waitFor(() => expect(names()).resolves.toEqual(["Wind share"]));

	// Act
	await act(async () => router.navigate({ href: `${NETWORK}/versions/v6` }));

	// Assert
	await waitFor(() => expect(tableText()[1]?.[0]).toBe("solar"));
	await waitFor(() =>
		expect(names()).resolves.toEqual(["Capacity by component"]),
	);
	expect(within(await card()).queryByText("42.5%")).toBeNull();
	await act(async () => router.navigate({ href: `${NETWORK}/versions/v5` }));
	expect(
		await within(await card()).findByRole("status", {
			name: "Loading statistics",
		}),
	).toBeVisible();
	expect(
		screen.queryByRole("grid", { name: "Built-in statistics" }),
	).toBeNull();
	expect(
		await within(await card()).findByRole("status", {
			name: "Loading custom statistics",
		}),
	).toBeVisible();
	expect(await names()).toEqual([]);
	expect(within(await card()).queryByText("4 components")).toBeNull();
	release();
	await waitFor(() => expect(tableText()[1]?.[0]).toBe("hydro"));
	expect(await names()).toEqual([]);
	releaseCustom();
	await waitFor(() => expect(names()).resolves.toEqual(["System price"]));
	expect(
		await within(await card()).findByRole("link", { name: "2 values" }),
	).toBeVisible();
});

test("a solve whose results are no longer kept says so, and that solving again shows them", async () => {
	// Arrange
	setUp({
		respond: () =>
			problem(
				409,
				"/problems/results-expired",
				"Run run-1's results are no longer available.",
			),
	});

	// Act
	await open();

	// Assert
	const alert = await within(await card()).findByRole("alert");
	expect(alert).toHaveTextContent("This solve's results are no longer kept");
	expect(alert).toHaveTextContent(
		"Run run-1's results are no longer available.",
	);
	expect(alert).toHaveTextContent(
		"Solve the network again to see its statistics.",
	);
	expect(
		within(await card()).getByRole("button", { name: "Export CSV" }),
	).toBeDisabled();
});

test("a failed read of the table says so, and Try again reads it again", async () => {
	// Arrange
	const live = { computing: [], failing: true };
	setUp({ live });
	await open();
	const alert = await within(await card()).findByRole("alert");
	expect(alert).toHaveTextContent("Couldn't read the statistics.");
	expect(alert).toHaveTextContent("The warehouse did not answer.");

	// Act
	live.failing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(tableText()).toHaveLength(3));
});

test("a refresh that fails after the table was shown keeps the table and says so, in a region that was already there", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live = { computing: ["supply"], failing: false };
	setUp({ live });
	await open();
	const status = await within(await card()).findByRole("status", {
		name: "Table status",
	});
	await waitFor(() =>
		expect(status).toHaveTextContent("Still being worked out: Supply"),
	);

	// Act
	live.failing = true;
	await advance(RUN_POLL_MS);

	// Assert
	await waitFor(() =>
		expect(status).toHaveTextContent(
			"Couldn't read the statistics. The warehouse did not answer.",
		),
	);
	expect(tableText()).toHaveLength(3);
	expect(
		within(status).getByRole("button", { name: "Try again" }),
	).toBeVisible();
	expect(within(await card()).queryByRole("alert")).toBeNull();
	expect(
		within(await card()).getByRole("button", { name: "Export CSV" }),
	).toBeEnabled();
	live.failing = false;
	live.computing = [];
	await advanceUntil(() => !(status.textContent ?? "").includes("Couldn't"));
	await waitFor(() => expect(status).toHaveTextContent(/^$/));
});

test("the table's status region is in the card before it has anything to say", async () => {
	// Arrange
	setUp();

	// Act
	await open();

	// Assert
	await waitFor(() => expect(tableText()).toHaveLength(3));
	expect(
		within(await card()).getByRole("status", { name: "Table status" }),
	).toHaveTextContent(/^$/);
});

test("a measure the solve could not give is told with why", async () => {
	// Arrange
	setUp({
		respond: (query) => ({
			...answer(PYPSA_RUN, query, { computing: ["supply"] }),
			measures_computing: [],
			measures_unavailable: [
				{ name: "supply", reason: "backfill-failed", detail: "Out of memory." },
			],
		}),
	});

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(
			within(screen.getByRole("region", { name: "Statistics" })).getByRole(
				"status",
				{ name: "Table status" },
			),
		).toHaveTextContent("Supply: Out of memory."),
	);
});

test("a failed read of the server's capabilities says so and keeps the custom statistics and Open table, and Try again reads them again", async () => {
	// Arrange
	setUp({ statistics: [WIND_SHARE] });
	server.use(
		http.get("*/capabilities", () =>
			problem(500, "/problems/internal", "The server did not say."),
		),
	);
	await open();
	const alert = await within(await card()).findByRole("alert");
	expect(alert).toHaveTextContent("Couldn't read the statistics.");
	expect(alert).toHaveTextContent("The server did not say.");
	const body = within(await card());
	await waitFor(() =>
		expect(body.getAllByRole("listitem").map((row) => row.textContent)).toEqual(
			[`Wind share${WIND_SHARE.expression}42.5%`],
		),
	);
	expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
		"href",
		`${NETWORK}/statistics`,
	);

	// Act
	server.use(getGetCapabilitiesMockHandler(capabilities()));
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(tableText()).toHaveLength(3));
});

test("a failed read of the framework's keys says so and keeps the custom statistics and Open table, and Try again reads them again", async () => {
	// Arrange
	setUp({ statistics: [WIND_SHARE] });
	server.use(
		http.get("*/constraint-vocabulary", () =>
			problem(500, "/problems/internal", "The framework did not answer."),
		),
	);
	await open();
	const alert = await within(await card()).findByRole("alert");
	expect(alert).toHaveTextContent("The framework did not answer.");
	const body = within(await card());
	await waitFor(() =>
		expect(body.getAllByRole("listitem").map((row) => row.textContent)).toEqual(
			[`Wind share${WIND_SHARE.expression}42.5%`],
		),
	);
	expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
		"href",
		`${NETWORK}/statistics`,
	);

	// Act
	measureKeys(["carrier", "bus"]);
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(tableText()).toHaveLength(3));
});

test("the card has no Custom statistics section and no Add button while the network holds none", async () => {
	// Arrange
	setUp({ statistics: [] });
	await open();
	await waitFor(() => expect(tableText()).toHaveLength(3));
	const body = within(await card());

	// Assert
	expect(body.queryByRole("heading", { name: "Custom statistics" })).toBeNull();
	expect(body.queryByRole("list", { name: "Custom statistics" })).toBeNull();
	expect(
		body.queryByRole("button", { name: "Add custom statistic" }),
	).toBeNull();
});

test("a card whose network holds custom statistics lists them, with no Add button", async () => {
	// Arrange
	setUp({ statistics: [WIND_SHARE] });

	// Act
	await open();

	// Assert
	const body = within(await card());
	expect(
		await body.findByRole("heading", { name: "Custom statistics" }),
	).toBeVisible();
	expect(body.getByRole("list", { name: "Custom statistics" })).toBeVisible();
	expect(
		body.queryByRole("button", { name: "Add custom statistic" }),
	).toBeNull();
});
