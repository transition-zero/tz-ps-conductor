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
import {
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	getGetRunMockHandler,
	getGetRunResponseMock,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { arrange, CALLIOPE, NETWORK } from "@/test/components";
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
			totals: { optimal_capacity: 1842.6, supply: 4000, capex: 300 },
		},
		{
			group: {
				component_type: "Generator",
				component: "Z1 gas",
				carrier: "gas",
				bus: "Z1",
			},
			totals: {
				optimal_capacity: 850,
				supply: 2500,
				capex: 118.5,
				opex: 876000,
			},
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
	units: {
		optimal_capacity: "MW",
		installed_capacity: "MW",
		supply: "MWh",
		withdrawal: "MWh",
		capex: "currency",
		opex: "currency",
		revenue: "currency",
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
			totals: { optimal_capacity: 30, supply: 120, capex: 2.5, opex: 5.25 },
		},
		{
			group: {
				component_type: "TechNode",
				component: "pv:region1",
				nodes: "region1",
				techs: "pv",
			},
			totals: { optimal_capacity: 12, supply: 20, withdrawal: 2 },
		},
		{
			group: {
				component_type: "TechNode",
				component: "pv:region2",
				nodes: "region2",
				techs: "pv",
			},
			totals: { optimal_capacity: 8, supply: 14, withdrawal: 1 },
		},
	],
	units: {
		optimal_capacity: "power",
		supply: "energy",
		withdrawal: "energy",
		capex: "cost",
		opex: "cost",
	},
};

// Neither capacity nor capex, so the card fills their places with the others.
const FILL_RUN: Fake = {
	components: [
		{
			group: { component_type: "Generator", component: "Z1 wind" },
			totals: {
				revenue: 10,
				supply: 40,
				curtailment: 3,
				opex: 6,
				withdrawal: 2,
			},
		},
	],
	units: {
		revenue: "currency",
		supply: "MWh",
		curtailment: "MWh",
		opex: "currency",
		withdrawal: "MWh",
	},
};

// Each run's objective, so a test can tell which run the card read.
const OBJECTIVES: Record<string, number> = {
	"run-1": 9038530.2,
	"run-3": 512.25,
	"run-4": 777,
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
		getGetRunMockHandler(({ params }) => {
			const objective = OBJECTIVES[String(params.id)] ?? 0;
			return getGetRunResponseMock({
				id: String(params.id),
				status: "succeeded",
				output_version_id: "v7",
				started_at: "2026-12-06T14:00:00Z",
				finished_at: "2026-12-06T14:05:00Z",
				objective,
				facts: [
					{
						name: "objective",
						label: "Objective",
						value: objective,
						unit: calliope ? "cost" : "currency",
						description: "The objective the solve reached.",
					},
				],
			});
		}),
		getGetFrameworkMeasuresMockHandler({
			measures: [
				{
					name: "supply",
					arguments: [],
					description: "Energy each component supplies.",
					unit: calliope ? "energy" : "MWh",
					dimensions: ["components", "time"],
					component_types: null,
				},
			],
			built_ins: [
				{
					name: "objective",
					arguments: [],
					description: "What the solve minimised.",
					unit: "currency",
					dimensions: [],
					component_types: null,
				},
			],
		}),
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
const builtIn = async () =>
	within(await card()).findByRole("list", { name: "Built-in" });
const builtInText = async () =>
	within(await builtIn())
		.getAllByRole("listitem")
		.map((row) => row.textContent);
const custom = async () =>
	within(await within(await card()).findByRole("list", { name: "Custom" }));
const customText = async () =>
	(await custom()).getAllByRole("listitem").map((row) => row.textContent);
const PYPSA_TOTALS = [
	"Objective9,038,530",
	"Optimal capacity3,293MW",
	"Supply8,000MWh",
	"Capex418.5",
	"Opex876,000",
	"All 7",
];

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

test.each(FRAMEWORKS)(
	"%s: a version no solve has written says No solve yet. and nothing else, and learns it from the server",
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
		const empty = body.getByText("No solve yet.");
		expect(empty).toHaveClass("text-sm", "text-muted-foreground");
		expect(empty.parentElement?.children).toHaveLength(1);
		expect(body.queryByRole("list")).toBeNull();
		expect(body.queryByRole("heading", { level: 3 })).toBeNull();
		expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
			"href",
			`${NETWORK}/statistics`,
		);
		expect(body.queryByRole("button")).toBeNull();
		// The server refuses a version that holds no results, so the card's own read is
		// what tells it there are none. The card draws its sections until that refusal
		// arrives, so the custom statistics read once and draw nothing. Each read names
		// the version the card shows.
		expect(reads.map(({ query }) => query)).toContainEqual({ group_by: [] });
		expect(reads.every(({ version }) => version === "v7")).toBe(true);
	},
);

test("an earlier version no solve wrote says so, and nothing else", async () => {
	// Arrange
	setUp();
	atEarlierVersion(null, false, [WIND_SHARE, FAILING]);

	// Act
	await open(`${NETWORK}/versions/v6`);

	// Assert
	const body = within(await card());
	const empty = await body.findByText("This version holds no results.");
	expect(empty).toHaveClass("text-sm", "text-muted-foreground");
	expect(body.queryByRole("list")).toBeNull();
	expect(body.queryByText(/Solve the network/)).toBeNull();
});

test("Built-in lists the objective, then the totals of capacity, supply, capex and opex with their units, and All for every measure, each a link to the Statistics tab", async () => {
	// Arrange
	const { reads } = setUp();

	// Act
	await open();

	// Assert
	await waitFor(async () => expect(await builtInText()).toEqual(PYPSA_TOTALS));
	expect(reads.map(({ query }) => query)).toContainEqual({ group_by: [] });
	const links = within(await builtIn()).getAllByRole("link");
	expect(links).toHaveLength(6);
	for (const link of links)
		expect(link).toHaveAttribute("href", `${NETWORK}/statistics`);
	expect(
		within(await card()).getByRole("heading", { level: 3, name: "Built-in" }),
	).toBeVisible();
	expect(
		within(await card()).getByRole("link", { name: "Open table" }),
	).toHaveAttribute("href", `${NETWORK}/statistics`);
});

test("Calliope's Built-in totals its capacity, supply, capex and opex, with no unit beside its cost", async () => {
	// Arrange
	setUp({ calliope: true });

	// Act
	await open();

	// Assert
	await waitFor(async () =>
		expect(await builtInText()).toEqual([
			"Objective9,038,530",
			"Optimal capacity50power",
			"Supply154energy",
			"Capex2.5",
			"Opex5.25",
			"All 5",
		]),
	);
});

test("a framework without capacity or capex fills their places with its other measures, in its own order", async () => {
	// Arrange
	setUp({ respond: (query) => answer(FILL_RUN, query) });

	// Act
	await open();

	// Assert
	await waitFor(async () =>
		expect(await builtInText()).toEqual([
			"Objective9,038,530",
			"Supply40MWh",
			"Opex6",
			"Revenue10",
			"Curtailment3MWh",
			"All 5",
		]),
	);
});

test("while the solve's record is read, the totals show and the objective waits in its row", async () => {
	// Arrange
	setUp();
	server.use(
		getGetRunMockHandler(async () => {
			await delay("infinite");
			return getGetRunResponseMock();
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(async () =>
		expect(await builtInText()).toEqual([
			"Objective",
			...PYPSA_TOTALS.slice(1),
		]),
	);
	const objective = within(
		within(await builtIn()).getAllByRole("listitem")[0] as HTMLElement,
	);
	expect(
		objective.getByRole("status", { name: "Loading the objective" }),
	).toBeVisible();
	expect(objective.getByRole("link")).toHaveAccessibleName("Objective");
});

test("a solve that reached no objective shows a dash in its row", async () => {
	// Arrange
	setUp();
	server.use(
		getGetRunMockHandler(
			getGetRunResponseMock({
				id: "run-1",
				status: "succeeded",
				objective: null,
				facts: [],
			}),
		),
	);

	// Act
	await open();

	// Assert
	await waitFor(async () =>
		expect(await builtInText()).toEqual([
			"Objective—",
			...PYPSA_TOTALS.slice(1),
		]),
	);
});

test("a failed read of the solve's record says so in the objective's row, keeps the totals, and Try again reads it again", async () => {
	// Arrange
	setUp();
	let failing = true;
	server.use(
		getGetRunMockHandler(() => {
			if (failing)
				throw problem(500, "/problems/internal", "The runs did not answer.");
			return getGetRunResponseMock({
				id: "run-1",
				status: "succeeded",
				objective: OBJECTIVES["run-1"],
				facts: [],
			});
		}),
	);
	await open();
	const list = within(await builtIn());
	const retry = await list.findByRole("button", {
		name: "Try again to read the objective",
	});
	const objective = within(list.getAllByRole("listitem")[0] as HTMLElement);
	expect(objective.getByRole("alert")).toHaveTextContent(
		"The runs did not answer.",
	);
	expect(objective.getByRole("link")).toHaveAccessibleName("Objective");
	await waitFor(async () =>
		expect((await builtInText()).slice(1)).toEqual(PYPSA_TOTALS.slice(1)),
	);

	// Act
	failing = false;
	await userEvent.click(retry);

	// Assert
	await waitFor(async () => expect(await builtInText()).toEqual(PYPSA_TOTALS));
});

test("a successful Try again on the objective from the keyboard hands the focus to the objective's row", async () => {
	// Arrange
	setUp();
	let failing = true;
	server.use(
		getGetRunMockHandler(() => {
			if (failing)
				throw problem(500, "/problems/internal", "The runs did not answer.");
			return getGetRunResponseMock({
				id: "run-1",
				status: "succeeded",
				objective: OBJECTIVES["run-1"],
				facts: [],
			});
		}),
	);
	await open();
	const list = within(await builtIn());
	const retry = await list.findByRole("button", {
		name: "Try again to read the objective",
	});
	act(() => retry.focus());
	failing = false;

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(async () =>
		expect((await builtInText())[0]).toBe("Objective9,038,530"),
	);
	await waitFor(() =>
		expect(list.getByRole("link", { name: /^Objective/ })).toHaveFocus(),
	);
});

test("a run record cached while the solve ran is read again when the Overview opens", async () => {
	// Arrange
	setUp();
	const { router, queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});
	queryClient.setQueryData(
		getGetRunQueryKey("run-1"),
		getGetRunResponseMock({
			id: "run-1",
			status: "running",
			objective: null,
			facts: [],
		}),
	);

	// Act
	await act(async () => router.navigate({ href: NETWORK }));

	// Assert
	await waitFor(async () =>
		expect((await builtInText())[0]).toBe("Objective9,038,530"),
	);
});

test("a failed read again of a run record cached while the solve ran says so in the objective's row, and Try again from the keyboard reads it and hands the focus to the row", async () => {
	// Arrange
	setUp();
	let failing = true;
	server.use(
		getGetRunMockHandler(() => {
			if (failing)
				throw problem(500, "/problems/internal", "The runs did not answer.");
			return getGetRunResponseMock({
				id: "run-1",
				status: "succeeded",
				objective: OBJECTIVES["run-1"],
				facts: [],
			});
		}),
	);
	const { router, queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});
	queryClient.setQueryData(
		getGetRunQueryKey("run-1"),
		getGetRunResponseMock({
			id: "run-1",
			status: "running",
			objective: null,
			facts: [],
		}),
	);
	await act(async () => router.navigate({ href: NETWORK }));
	const list = within(await builtIn());
	const retry = await list.findByRole("button", {
		name: "Try again to read the objective",
	});
	const objective = within(list.getAllByRole("listitem")[0] as HTMLElement);
	expect(objective.getByRole("alert")).toHaveTextContent(
		"The runs did not answer.",
	);
	act(() => retry.focus());
	failing = false;

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(async () =>
		expect((await builtInText())[0]).toBe("Objective9,038,530"),
	);
	await waitFor(() =>
		expect(list.getByRole("link", { name: /^Objective/ })).toHaveFocus(),
	);
});

test("Try again on the objective from the keyboard keeps the focus on it while it reads, and after it fails again", async () => {
	// Arrange
	setUp();
	let reads = 0;
	let release = () => {};
	server.use(
		getGetRunMockHandler(async () => {
			reads += 1;
			if (reads > 1)
				await new Promise<void>((done) => {
					release = done;
				});
			throw problem(500, "/problems/internal", "The runs did not answer.");
		}),
	);
	await open();
	const retry = await within(await builtIn()).findByRole("button", {
		name: "Try again to read the objective",
	});
	act(() => retry.focus());

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(reads).toBe(2));
	await waitFor(() => expect(retry).toHaveAttribute("aria-busy", "true"));
	expect(retry).toHaveFocus();
	release();
	await waitFor(() => expect(retry).not.toHaveAttribute("aria-busy", "true"));
	expect(retry).toBeInTheDocument();
	expect(retry).toHaveFocus();
});

test("a measure's ⓘ says what it measures, and the objective's what it is", async () => {
	// Arrange
	setUp();
	await open();
	const list = within(await builtIn());

	// Act
	await userEvent.click(
		await list.findByRole("button", { name: "About Supply" }),
	);

	// Assert
	expect(
		await screen.findByText("Energy each component supplies."),
	).toBeVisible();
	await userEvent.keyboard("{Escape}");
	await userEvent.click(list.getByRole("button", { name: "About Objective" }));
	expect(await screen.findByText("What the solve minimised.")).toBeVisible();
});

test("a total still being worked out says so, and shows once it is", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live = { computing: ["supply"], failing: false };
	setUp({ live });
	await open();
	await waitFor(async () =>
		expect(await builtInText()).toContain("SupplyStill being worked out"),
	);

	// Act
	live.computing = [];
	await advanceUntil(() => screen.queryByText("8,000") !== null);

	// Assert
	await waitFor(async () => expect(await builtInText()).toEqual(PYPSA_TOTALS));
});

test("a measure the solve could not give says why in place of its total", async () => {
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
	await waitFor(async () =>
		expect(await builtInText()).toContain("SupplyOut of memory."),
	);
});

test.each(FRAMEWORKS)(
	"%s: while the totals are read, Built-in shows a loading state",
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
		await waitFor(async () =>
			expect(await builtInText()).toEqual(["Objective9,038,530"]),
		);
	},
);

test.each(FRAMEWORKS)(
	"%s: a server that keeps no run values shows the objective and says so, and each custom statistic still shows its value or its own problem",
	async (_, calliope) => {
		// Arrange
		const { reads } = setUp({
			calliope,
			statistics: [WIND_SHARE, NEEDS_MEASURE],
		});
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
		expect(await builtInText()).toEqual(["Objective9,038,530"]);
		await waitFor(async () =>
			expect(await customText()).toEqual([
				"Wind share42.5%",
				"Supply totalsupply needs run values, which this server does not keep.",
			]),
		);
		expect(reads).toEqual([]);
	},
);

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
	await waitFor(async () =>
		expect(await builtInText()).toEqual(["Objective9,038,530"]),
	);
	expect(
		(await builtIn()).compareDocumentPosition(alert) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(alert).toHaveTextContent("This solve's results are no longer kept");
	expect(alert).toHaveTextContent(
		"Run run-1's results are no longer available.",
	);
	expect(alert).toHaveTextContent(
		"Solve the network again to see its statistics.",
	);
});

test("results that expire on a later read leave the objective and the notice, and no totals", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let expired = false;
	setUp({
		respond: (query) =>
			expired
				? problem(
						409,
						"/problems/results-expired",
						"Run run-1's results are no longer available.",
					)
				: answer(PYPSA_RUN, query, { computing: ["supply"] }),
	});
	await open();
	await waitFor(async () =>
		expect(await builtInText()).toContain("Optimal capacity3,293MW"),
	);

	// Act
	expired = true;
	await advanceUntil(() => screen.queryByRole("alert") !== null);

	// Assert
	const alert = await within(await card()).findByRole("alert");
	expect(alert).toHaveTextContent("This solve's results are no longer kept");
	await waitFor(async () =>
		expect(await builtInText()).toEqual(["Objective9,038,530"]),
	);
});

test("a failed read of the totals says so, and Try again reads them again", async () => {
	// Arrange
	const live = { computing: [], failing: true };
	setUp({ live });
	await open();
	const alert = await within(await card()).findByRole("alert");
	expect(alert).toHaveTextContent("Couldn't read the statistics.");
	expect(alert).toHaveTextContent("The warehouse did not answer.");
	await waitFor(async () =>
		expect(await builtInText()).toEqual(["Objective9,038,530"]),
	);
	expect(
		(await builtIn()).compareDocumentPosition(alert) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();

	// Act
	live.failing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(async () => expect(await builtInText()).toEqual(PYPSA_TOTALS));
});

test("a refresh that fails after the totals were shown keeps them and says so with Try again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const live = { computing: ["supply"], failing: false };
	setUp({ live });
	await open();
	await waitFor(async () =>
		expect(await builtInText()).toContain("SupplyStill being worked out"),
	);

	// Act
	live.failing = true;
	await advanceUntil(() => screen.queryByRole("alert") !== null);

	// Assert
	const alert = await within(await card()).findByRole("alert");
	expect(alert).toHaveTextContent("The warehouse did not answer.");
	expect(await builtInText()).toContain("Optimal capacity3,293MW");
	live.failing = false;
	live.computing = [];
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);
	await waitFor(async () => expect(await builtInText()).toEqual(PYPSA_TOTALS));
	expect(within(await card()).queryByRole("alert")).toBeNull();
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
	await waitFor(async () =>
		expect(await builtInText()).toEqual(["Objective9,038,530"]),
	);
	expect(
		(await builtIn()).compareDocumentPosition(alert) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	await waitFor(async () =>
		expect(await customText()).toEqual(["Wind share42.5%"]),
	);
	expect(
		within(await card()).getByRole("link", { name: "Open table" }),
	).toHaveAttribute("href", `${NETWORK}/statistics`);

	// Act
	server.use(getGetCapabilitiesMockHandler(capabilities()));
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(async () => expect(await builtInText()).toEqual(PYPSA_TOTALS));
});

test.each(FRAMEWORKS)(
	"%s: an earlier version's card reads that version's solve and opens the tab at that version",
	async (_, calliope) => {
		// Arrange
		const { reads } = setUp({ calliope });
		atEarlierVersion("run-3", calliope);

		// Act
		await open(`${NETWORK}/versions/v6`);

		// Assert
		await waitFor(async () =>
			expect((await builtInText())[0]).toBe("Objective512.3"),
		);
		expect(reads.map(({ version }) => version)).toEqual(["v6"]);
		const body = within(await card());
		expect(body.queryByText(/read only/)).toBeNull();
		expect(body.getByRole("link", { name: "Open table" })).toHaveAttribute(
			"href",
			`${NETWORK}/versions/v6/statistics`,
		);
		expect(
			within(await builtIn()).getByRole("link", { name: /^All/ }),
		).toHaveAttribute("href", `${NETWORK}/versions/v6/statistics`);
	},
);

test("a custom statistic's figure takes the card's format, and a money unit is not shown", async () => {
	// Arrange
	setUp({
		statistics: [
			{ ...WIND_SHARE, value: figure(42.123456) },
			{
				...WIND_SHARE,
				name: "System cost",
				unit: "currency",
				value: figure(1234567.891),
			},
			{
				...WIND_SHARE,
				name: "Calliope cost",
				unit: "cost",
				value: figure(98.76543),
			},
		],
	});

	// Act
	await open();

	// Assert
	await waitFor(async () =>
		expect(await customText()).toEqual([
			"Wind share42.12%",
			"System cost1,234,568",
			"Calliope cost98.77",
		]),
	);
});

test("the card has no Custom section while the network holds no custom statistics", async () => {
	// Arrange
	setUp({ statistics: [] });

	// Act
	await open();

	// Assert
	await waitFor(async () => expect(await builtInText()).toEqual(PYPSA_TOTALS));
	const body = within(await card());
	expect(body.queryByRole("heading", { name: "Custom" })).toBeNull();
	expect(body.queryByRole("list", { name: "Custom" })).toBeNull();
	expect(body.queryByText(/custom statistics/i)).toBeNull();
});

test("each custom statistic shows its name, its value and unit, and an ⓘ with its expression, links to the Statistics tab, and offers no actions or Add", async () => {
	// Arrange
	setUp({ statistics: [WIND_SHARE, BY_COMPONENT, OVER_TIME, BOTH] });
	await open();
	await waitFor(async () =>
		expect(await customText()).toEqual([
			"Wind share42.5%",
			"Capacity by component4 componentsMW",
			"System price2 values£/MWh",
			"Dispatch4 components · 2 timestepsMW",
		]),
	);
	const list = await custom();

	// Act
	await userEvent.click(list.getByRole("button", { name: "About Wind share" }));

	// Assert
	const expression = await screen.findByText(WIND_SHARE.expression);
	expect(expression.tagName).toBe("CODE");
	expect(expression).toBeVisible();
	for (const link of list.getAllByRole("link"))
		expect(link).toHaveAttribute("href", `${NETWORK}/statistics`);
	expect(list.getAllByRole("link")).toHaveLength(4);
	expect(
		within(await card()).getByRole("heading", { level: 3, name: "Custom" }),
	).toBeVisible();
	expect(
		within(await card()).queryByRole("button", { name: /^Actions for/ }),
	).toBeNull();
	expect(
		within(await card()).queryByRole("button", {
			name: "Add custom statistic",
		}),
	).toBeNull();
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
		await (await custom()).findByText("Still being worked out"),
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
	expect((await custom()).queryByText("Still being worked out")).toBeNull();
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
	const body = await custom();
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
	expect(
		await (await custom()).findByText("Still being worked out"),
	).toBeVisible();
	expect(
		body.queryByText(
			"Values may change while the solve's measures are worked out.",
		),
	).toBeNull();
	live.computing = [];
	await advanceUntil(() => screen.queryByText("42.5") !== null);
	expect(await body.findByText("42.5")).toBeVisible();
	expect((await custom()).queryByText("Still being worked out")).toBeNull();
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
	expect((await custom()).queryByText("Still being worked out")).toBeNull();
	live.derivedFailing = false;
	await userEvent.click(
		within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", {
			name: "Try again",
		}),
	);
	expect(await body.findByText("42.5")).toBeVisible();
});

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
	const empty = await body.findByText("This version holds no results.");
	expect(empty).toBeVisible();
	expect(empty).toHaveClass("text-sm", "text-muted-foreground");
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
			const shown = asked === null ? undefined : own[asked];
			if (shown?.run === "run-4") await held;
			return answer(shown?.fake ?? PYPSA_RUN, query);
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
			.queryAllByRole("list", { name: "Custom" })
			.flatMap((list) => within(list).getAllByRole("listitem"))
			.map((row) => row.querySelector("span")?.textContent);
	const capacity = async () =>
		(await builtInText()).find((row) => row?.startsWith("Optimal capacity"));
	await waitFor(() =>
		expect(capacity()).resolves.toBe("Optimal capacity3,293MW"),
	);
	expect((await builtInText())[0]).toBe("Objective9,038,530");
	await waitFor(() => expect(names()).resolves.toEqual(["Wind share"]));

	// Act
	await act(async () => router.navigate({ href: `${NETWORK}/versions/v6` }));

	// Assert
	await waitFor(() => expect(capacity()).resolves.toBe("Optimal capacity70MW"));
	expect((await builtInText())[0]).toBe("Objective512.3");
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
	expect(await capacity()).toBeUndefined();
	expect(
		await within(await card()).findByRole("status", {
			name: "Loading custom statistics",
		}),
	).toBeVisible();
	expect(await names()).toEqual([]);
	expect(within(await card()).queryByText("4 components")).toBeNull();
	release();
	await waitFor(() => expect(capacity()).resolves.toBe("Optimal capacity33MW"));
	await waitFor(async () =>
		expect((await builtInText())[0]).toBe("Objective777"),
	);
	expect(await names()).toEqual([]);
	releaseCustom();
	await waitFor(() => expect(names()).resolves.toEqual(["System price"]));
	expect(await (await custom()).findByText("2 values")).toBeVisible();
});
