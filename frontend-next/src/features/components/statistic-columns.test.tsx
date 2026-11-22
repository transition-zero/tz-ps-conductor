import type {
	ComponentBody,
	ComponentOutputs,
	DerivedValueResults,
	FieldDescription,
	FrameworkMeasures,
	MeasureDescription,
	MeasureQuery,
	RunMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkDerivedValueResultsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetRunDerivedValuesMockHandler,
	getQueryRunMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_nom_opt", {
		group: "capacity",
		unit: "MW",
		default: 0,
		rank: 1,
		pairedInput: "p_nom",
	}),
];

const ROWS = [
	{ component_type: "Generator", name: "Z1 wind", bus: "Z1", p_nom: 1200 },
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 850 },
] as ComponentBody[];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { "Z1 wind": { p_nom_opt: 1842.6 }, "Z1 gas": { p_nom_opt: 850 } },
	series: {},
};

const measure = (
	name: string,
	unit: string,
	componentTypes: string[] | null,
	dimensions: MeasureDescription["dimensions"] = ["components"],
): MeasureDescription => ({
	name,
	arguments: [],
	description: "",
	unit,
	dimensions,
	component_types: componentTypes,
});

const MEASURES: FrameworkMeasures = {
	measures: [
		measure("curtailment", "MWh", ["Generator"]),
		measure("capacity_factor", "", null),
		measure("energy_balance", "MWh", ["Bus"]),
		measure("optimal_capacity", "MW", null),
		measure("optimal_energy_capacity", "MWh", ["Store"]),
		measure("system_cost", "currency", null, []),
	],
	built_ins: [],
};

const RUN_MEASURES: RunMeasures = {
	run_id: "run-1",
	timesteps: [],
	group_by: ["component_type", "component"],
	measures: [
		{
			name: "curtailment",
			unit: "MWh",
			dimensions: ["components"],
			rows: [
				{
					group: { component_type: "Generator", component: "Z1 wind" },
					total: 1120,
					values: null,
				},
				{
					group: { component_type: "Generator", component: "Z1 gas" },
					total: 0,
					values: null,
				},
			],
		},
	],
	measures_computing: [],
	measures_unavailable: [],
};

const derived = (total: number): DerivedValueResults => ({
	version_id: "v7",
	authoring_run_id: "run-1",
	timesteps: [],
	derived_values: [
		{
			name: "wind_share",
			expression: "x",
			unit: "%",
			description: "",
			value: {
				dimensions: ["components"],
				rows: [
					{
						component_type: "Generator",
						component: "Z1 wind",
						total,
						values: null,
					},
				],
			},
			problem: null,
		},
	],
	measures_computing: [],
	measures_unavailable: [],
	is_live: false,
});

const downloads = captureDownloads();

const COLUMNS_KEY = "conductor.columns.pypsa/generators";

function leafColumns() {
	return screen
		.getAllByRole("columnheader")
		.map((header) => header.getAttribute("col-id") ?? "")
		.filter(
			(id) =>
				!id.startsWith("group:") && !id.includes("ag-Grid-SelectionColumn"),
		);
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

function setUp() {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
		resultsRunId: "run-1",
	});
	server.use(
		getQueryRunMeasuresMockHandler(RUN_MEASURES),
		getGetRunDerivedValuesMockHandler(derived(0.6)),
	);
}

async function open(location = `${NETWORK}/components/generators`) {
	await renderWithRouter({ initialLocation: location });
	await screen.findByTestId(
		gridTestId.cell("Z1 wind", "name"),
		{},
		{ timeout: 5000 },
	);
}

async function openColumns() {
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	return within(await screen.findByRole("dialog", { name: "Columns" }));
}

beforeEach(() => {
	localStorage.clear();
	setUp();
});

afterEach(() => {
	vi.useRealTimers();
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 300)));

function choose(columns: string[]) {
	localStorage.setItem(
		COLUMNS_KEY,
		JSON.stringify(["bus", "p_nom", "p_nom_opt", ...columns]),
	);
}

function recordReads() {
	const measures: { run: string; body: MeasureQuery }[] = [];
	const derivedRuns: string[] = [];
	server.use(
		getQueryRunMeasuresMockHandler(async ({ params, request }) => {
			measures.push({
				run: String(params.id),
				body: (await request.json()) as MeasureQuery,
			});
			return RUN_MEASURES;
		}),
		getGetRunDerivedValuesMockHandler(({ params }) => {
			derivedRuns.push(String(params.id));
			return derived(0.6);
		}),
	);
	return { measures, derivedRuns };
}

test("Columns lists the framework's measures under Statistics and the network's under Your measures, and each picked shows its values", async () => {
	// Arrange
	await open();
	const columns = await openColumns();
	const statistics = within(columns.getByRole("group", { name: "Statistics" }));
	const yours = within(columns.getByRole("group", { name: "Your measures" }));
	expect(
		statistics
			.getAllByRole("checkbox")
			.map((each) => each.getAttribute("aria-label")),
	).toEqual([
		"Show all Statistics columns",
		"Show curtailment",
		"Show capacity_factor",
		"Show optimal_capacity",
	]);

	// Act
	await userEvent.click(
		statistics.getByRole("checkbox", { name: "Show curtailment" }),
	);
	await userEvent.click(
		yours.getByRole("checkbox", { name: "Show wind_share" }),
	);
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(leafColumns().slice(-2)).toEqual([
			"measure:curtailment",
			"statistic:wind_share",
		]),
	);
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);
	expect(cell("Z1 gas", "measure:curtailment")).toHaveTextContent("0");
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	expect(cell("Z1 gas", "statistic:wind_share")).toHaveTextContent("—");
	expect(
		screen.getByRole("columnheader", { name: /^curtailment/ }),
	).toBeVisible();
});

test("statistic columns show only with Results on", async () => {
	// Arrange
	localStorage.setItem(
		COLUMNS_KEY,
		JSON.stringify(["bus", "p_nom", "p_nom_opt", "measure:curtailment"]),
	);
	await open();
	await waitFor(() => expect(leafColumns()).toContain("measure:curtailment"));

	// Act
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));

	// Assert
	await waitFor(() =>
		expect(leafColumns()).not.toContain("measure:curtailment"),
	);
	const columns = await openColumns();
	expect(columns.queryByRole("group", { name: "Statistics" })).toBeNull();
	expect(columns.queryByRole("group", { name: "Your measures" })).toBeNull();
});

test("a row the draft changes shows no statistic", async () => {
	// Arrange
	localStorage.setItem(
		COLUMNS_KEY,
		JSON.stringify(["bus", "p_nom", "p_nom_opt", "measure:curtailment"]),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 wind",
				patch: { p_nom: 1500 },
				before: { p_nom: 1200 },
			},
		],
		series: {},
	});

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 gas", "measure:curtailment")).toHaveTextContent("0"),
	);
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("—");
});

test("an earlier version shows its own version's measures", async () => {
	// Arrange
	localStorage.setItem(
		COLUMNS_KEY,
		JSON.stringify(["bus", "p_nom", "p_nom_opt", "statistic:wind_share"]),
	);
	server.use(getGetNetworkDerivedValueResultsMockHandler(derived(0.25)));

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
});

test("a Store shows its energy capacity by default, and has no power capacity to offer", async () => {
	// Arrange
	arrange({
		fields: { stores: [field("e_nom", { group: "capacity", rank: 1 })] },
		rows: {
			stores: [{ component_type: "Store", name: "Z1 wind" } as ComponentBody],
		},
		outputs: { stores: { status: "succeeded", values: {}, series: {} } },
		measures: MEASURES,
		resultsRunId: "run-1",
	});

	// Act
	await open(`${NETWORK}/components/stores`);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toContain("measure:optimal_energy_capacity"),
	);
	const columns = await openColumns();
	expect(
		columns.queryByRole("checkbox", { name: "Show optimal_capacity" }),
	).toBeNull();
});

test("a shown statistic exports under its column name, and a hidden one is left out of all columns", async () => {
	// Arrange
	localStorage.setItem(
		COLUMNS_KEY,
		JSON.stringify(["bus", "p_nom", "p_nom_opt", "measure:curtailment"]),
	);
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /^CSV \(all columns\)\s*4$/ }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/).slice(0, 2)).toEqual([
		'"name","bus","p_nom","p_nom_opt","measure:curtailment"',
		'"Z1 wind","Z1","1200","1842.6","1120"',
	]);
});

test("statistics are read only once a column of them shows, and then only the measures shown", async () => {
	// Arrange
	choose(["statistic:gone"]);
	const reads = recordReads();
	await open();
	const columns = await openColumns();
	expect(columns.getByRole("group", { name: "Your measures" })).toBeVisible();
	await settle();
	expect(reads.measures).toEqual([]);
	expect(reads.derivedRuns).toEqual([]);

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show curtailment" }),
	);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);
	expect(reads.measures).toEqual([
		{
			run: "run-1",
			body: {
				measures: ["curtailment"],
				group_by: ["component_type", "component"],
				filters: { component_type: ["Generator"] },
			},
		},
	]);
	expect(reads.derivedRuns).toEqual([]);
});

test("statistics wait while the network has moved past the rows the grid shows", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "y", unit: "MW" }],
		resultsRunId: "run-8",
		currentVersion: "v8",
	});
	choose(["measure:curtailment", "statistic:wind_share"]);
	const reads = recordReads();

	// Act
	await open();
	await screen.findByRole("columnheader", { name: /^curtailment/ });
	await settle();

	// Assert
	expect(reads.measures).toEqual([]);
	expect(reads.derivedRuns).toEqual([]);
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("—");
	expect(leafColumns()).not.toContain("statistic:wind_share");
});

test("an earlier version reads its measures again once the run's backfill ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	let computing = ["curtailment"];
	const probes: MeasureQuery[] = [];
	server.use(
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			probes.push((await request.json()) as MeasureQuery);
			return {
				...RUN_MEASURES,
				measures: [],
				measures_computing: computing,
			};
		}),
		getGetNetworkDerivedValueResultsMockHandler(() =>
			computing.length > 0
				? { ...derived(0.25), derived_values: [] }
				: derived(0.25),
		),
	);
	await open(`${NETWORK}/versions/v3/components/generators`);
	await waitFor(() => expect(probes.length).toBeGreaterThan(0));
	expect(probes[0]).toEqual({ measures: ["curtailment"], group_by: [] });
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");

	// Act
	computing = [];
	await act(() => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
});

test("Export waits while a shown statistic is read", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	server.use(
		getQueryRunMeasuresMockHandler(async () => {
			await delay("infinite");
			return RUN_MEASURES;
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled(),
	);
});

test("a failed read of the statistics says so, and Export goes ahead", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	server.use(
		http.post("*/runs/:id/measures\\:query", () =>
			HttpResponse.json(
				{
					type: "/problems/results-expired",
					title: "Results expired",
					status: 409,
					detail: "The run's results are gone.",
				},
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);

	// Act
	await open();

	// Assert
	expect(
		await screen.findByText("Couldn't read the statistics."),
	).toBeVisible();
	expect(screen.getByText("The run's results are gone.")).toBeVisible();
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("—");
});

test("a generator named __proto__ shows its statistic", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				{ component_type: "Generator", name: "__proto__", bus: "Z1" },
				...ROWS,
			] as ComponentBody[],
		},
		outputs: { generators: SOLVED },
		measures: MEASURES,
		resultsRunId: "run-1",
	});
	choose(["measure:curtailment"]);
	server.use(
		getQueryRunMeasuresMockHandler({
			...RUN_MEASURES,
			measures: [
				{
					name: "curtailment",
					unit: "MWh",
					dimensions: ["components"],
					rows: [
						{
							group: { component_type: "Generator", component: "__proto__" },
							total: 7,
							values: null,
						},
					],
				},
			],
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("__proto__", "measure:curtailment")).toHaveTextContent("7"),
	);
});

test("an earlier version shows its own measures when the run's backfill can't be read", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	server.use(
		http.post("*/runs/:id/measures\\:query", () =>
			HttpResponse.json(
				{ type: "/problems/results-expired", title: "Gone", status: 409 },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
		getGetNetworkDerivedValueResultsMockHandler(derived(0.25)),
	);

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});
