import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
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
import {
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunDerivedValuesMockHandler,
	getQueryRunMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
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
		{
			...measure("curtailment", "MWh", ["Generator"]),
			description: "Energy available but not used.",
		},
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
		getGetNetworkDerivedValueResultsMockHandler(({ request }) =>
			derived(
				new URL(request.url).searchParams.get("version") === "v3" ? 0.25 : 0.6,
			),
		),
	);
}

async function open(location = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByTestId(gridTestId.cell("Z1 wind", "name"));
	return rendered;
}

async function openColumns() {
	if (screen.queryByRole("dialog", { name: "Columns" }) === null)
		await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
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

function recordReads(
	answer: (body: MeasureQuery) => RunMeasures = () => RUN_MEASURES,
) {
	const measures: { run: string; body: MeasureQuery }[] = [];
	const derivedRuns: string[] = [];
	const custom: (string | null)[] = [];
	server.use(
		getQueryRunMeasuresMockHandler(async ({ params, request }) => {
			const body = (await request.json()) as MeasureQuery;
			measures.push({ run: String(params.id), body });
			return answer(body);
		}),
		getGetRunDerivedValuesMockHandler(({ params }) => {
			derivedRuns.push(String(params.id));
			return derived(0.9);
		}),
		getGetNetworkDerivedValueResultsMockHandler(({ request }) => {
			custom.push(new URL(request.url).searchParams.get("version"));
			return derived(0.6);
		}),
	);
	return { measures, derivedRuns, custom };
}

const bodyFor = (measure: string): MeasureQuery => ({
	measures: [measure],
	group_by: ["component_type", "component"],
	filters: { component_type: ["Generator"] },
});

const networkAt = (version: string, run: string | null) =>
	getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: version,
		status: "not_run",
		timesteps: [],
		component_counts: { generators: 2 },
		derived_values: [{ name: "wind_share", expression: "x" }],
		results_run_id: run,
	});

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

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
		"Show Curtailment",
		"Show Capacity factor",
		"Show Optimal capacity",
	]);

	// Act
	await userEvent.click(
		statistics.getByRole("checkbox", { name: "Show Curtailment" }),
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
	expect(cell("Z1 gas", "measure:curtailment")).toHaveTextContent(/^0$/);
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	expect(cell("Z1 gas", "statistic:wind_share")).toHaveTextContent("—");
	const header = screen.getByRole("columnheader", { name: /^Curtailment/ });
	expect(header).toBeVisible();
	expect(header.querySelector("[title]")).toHaveAttribute(
		"title",
		"Curtailment",
	);
});

test("a version no solve wrote shows no statistic column, and Columns offers none", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
	});
	choose(["measure:curtailment"]);

	// Act
	await open();

	// Assert
	expect(leafColumns()).not.toContain("measure:curtailment");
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
		expect(cell("Z1 gas", "measure:curtailment")).toHaveTextContent(/^0$/),
	);
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("—");
});

test("a row the draft deletes shows no statistic", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Z1 wind",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 gas", "measure:curtailment")).toHaveTextContent(/^0$/),
	);
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("—");
});

test("an earlier version shows its own version's measures", async () => {
	// Arrange
	localStorage.setItem(
		COLUMNS_KEY,
		JSON.stringify(["bus", "p_nom", "p_nom_opt", "statistic:wind_share"]),
	);

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
});

test("on a Store, Statistics shows its energy capacity, and Columns offers no power capacity", async () => {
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

	await open(`${NETWORK}/components/stores`);

	// Act
	await userEvent.click(
		(await openColumns()).getByRole("button", { name: /^View/ }),
	);
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitemcheckbox", {
			name: /^Statistics/,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			"name",
			"measure:capacity_factor",
			"measure:optimal_energy_capacity",
		]),
	);
	const columns = await openColumns();
	expect(
		columns.queryByRole("checkbox", { name: "Show Optimal capacity" }),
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
		await screen.findByRole("menuitem", { name: /^CSV \(all columns\)\s*5$/ }),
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
	expect(reads.custom).toEqual([]);

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Curtailment" }),
	);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);
	expect(reads.measures).toEqual([
		{ run: "run-1", body: bodyFor("curtailment") },
	]);
	expect(reads.custom).toEqual([]);
});

test("statistics are read at the rows' own version though the network has moved past it", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		currentVersion: "v8",
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return networkAt(asked ?? "v8", asked === "v7" ? "run-1" : "run-8");
		}),
	);
	choose(["measure:curtailment", "statistic:wind_share"]);
	const reads = recordReads();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	expect(reads.measures.map(({ run }) => run)).toEqual(["run-1"]);
	expect(reads.custom).toEqual(["v7"]);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("while the rows lag the network, reading the network again does not read it at the rows' version again", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		measures: MEASURES,
		currentVersion: "v8",
	});
	const reads: (string | null)[] = [];
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			reads.push(asked);
			return networkAt(asked ?? "v8", null);
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(reads.filter((each) => each === null).length).toBeGreaterThan(3),
	);
	expect(reads.filter((each) => each === "v7")).toHaveLength(1);
});

test("the version's custom statistics are read again once the run's backfill ends", async () => {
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
		getGetNetworkDerivedValueResultsMockHandler(async () => {
			if (computing.length > 0) return { ...derived(0.25), derived_values: [] };
			rereads += 1;
			await reread;
			return derived(0.25);
		}),
	);
	let rereads = 0;
	let release = () => {};
	const reread = new Promise<void>((done) => {
		release = done;
	});
	await open();
	await waitFor(() => expect(probes.length).toBeGreaterThan(0));
	expect(probes[0]).toEqual(bodyFor("curtailment"));
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");

	// Act
	computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() => expect(rereads).toBe(1));
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
	release();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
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
		getQueryRunMeasuresMockHandler(() => {
			throw problem(
				409,
				"/problems/results-expired",
				"The run's results are gone.",
			);
		}),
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

test("a generator named __proto__ shows its outputs", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				{ component_type: "Generator", name: "__proto__", bus: "Z1" },
				...ROWS,
			] as ComponentBody[],
		},
		outputs: {
			generators: {
				...SOLVED,
				values: Object.fromEntries([
					...Object.entries(SOLVED.values),
					["__proto__", { p_nom_opt: 321 }],
				]),
			},
		},
		measures: MEASURES,
		resultsRunId: "run-1",
	});

	choose([]);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("__proto__", "p_nom_opt")).toHaveTextContent("321"),
	);
	expect(cell("Z1 wind", "p_nom_opt")).toHaveTextContent("1,842.6");
});

test("an earlier version shows its own measures, and says the run's backfill can't be read", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/results-expired", title: "Gone", status: 409 },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
	expect(
		await screen.findByText("Couldn't read the statistics."),
	).toBeVisible();
});

test("the current version's custom statistics are worked out at its own version, not from the run", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	const reads = recordReads();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	expect(reads.custom).toEqual(["v7"]);
	expect(reads.derivedRuns).toEqual([]);
});

test("ticking a second measure reads it alone, and the first keeps its values", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	const reads = recordReads();
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);
	const columns = await openColumns();

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Capacity factor" }),
	);

	// Assert
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120");
	await waitFor(() => expect(reads.measures).toHaveLength(2));
	expect(reads.measures.map(({ body }) => body)).toEqual([
		bodyFor("curtailment"),
		bodyFor("capacity_factor"),
	]);
	await settle();
	expect(reads.measures).toHaveLength(2);
});

test("unticking a statistic still being computed lets Export go ahead", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	recordReads(() => ({ ...RUN_MEASURES, measures_computing: ["curtailment"] }));
	await open();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled(),
	);
	const columns = await openColumns();

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Curtailment" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
});

test("a read that fails while its measure is computed lets Export go ahead", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["measure:curtailment"]);
	let expired = false;
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			if (expired)
				throw problem(
					409,
					"/problems/results-expired",
					"The run's results are gone.",
				);
			return { ...RUN_MEASURES, measures_computing: ["curtailment"] };
		}),
	);
	await open();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled(),
	);

	// Act
	expired = true;
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(
		await screen.findByText("Couldn't read the statistics."),
	).toBeVisible();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
});

test("a server that keeps no run measures offers and reads no built-in statistic", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This storage keeps no run measures.",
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
	const reads = recordReads();

	// Act
	await open();
	const columns = await openColumns();

	// Assert
	expect(columns.getByRole("group", { name: "Your measures" })).toBeVisible();
	expect(columns.queryByRole("group", { name: "Statistics" })).toBeNull();
	await settle();
	expect(reads.measures).toEqual([]);
	expect(leafColumns()).not.toContain("measure:curtailment");
});

test("the same failed read is told once, however often it is read again", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			throw problem(
				409,
				"/problems/results-expired",
				"The run's results are gone.",
			);
		}),
	);
	await open();
	expect(
		await screen.findByText("Couldn't read the statistics."),
	).toBeVisible();
	const columns = await openColumns();
	const curtailment = columns.getByRole("checkbox", {
		name: "Show Curtailment",
	});

	// Act
	await userEvent.click(curtailment);
	await userEvent.click(curtailment);
	await settle();

	// Assert
	expect(screen.getAllByText("Couldn't read the statistics.")).toHaveLength(1);
});

test("a custom statistic whose name holds a line break shows its values", async () => {
	// Arrange
	const name = "wind\nshare";
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		derivedValues: [
			{ name, expression: "x" },
			{ name: "wind", expression: "y" },
		],
		resultsRunId: "run-1",
	});
	const answer = derived(0.6);
	const first = answer.derived_values[0];
	if (first === undefined) throw new Error("No derived value");
	server.use(
		getGetNetworkDerivedValueResultsMockHandler({
			...answer,
			derived_values: [
				{ ...first, name },
				{
					...first,
					name: "wind",
					value: {
						dimensions: ["components"],
						rows: [
							{
								component_type: "Generator",
								component: "Z1 gas",
								total: 3,
								values: null,
							},
						],
					},
				},
			],
		}),
	);
	choose([`statistic:${name}`]);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("Z1 wind", `statistic:${name}`), {
				normalizer: (text) => text,
			}),
		).toHaveTextContent("0.6"),
	);
	expect(leafColumns()).not.toContain("statistic:wind");
	expect(screen.queryByText("3")).toBeNull();
});

test("Columns finds a built-in statistic by its label", async () => {
	// Arrange
	await open();
	const columns = await openColumns();

	// Act
	await userEvent.type(
		columns.getByRole("searchbox", { name: "Search columns" }),
		"capacity f",
	);

	// Assert
	expect(
		columns.getByRole("checkbox", { name: "Show Capacity factor" }),
	).toBeVisible();
});

test("while the rows move on ahead of the network, a custom statistic keeps its column and Export waits until the network at their version answers", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	let rowsAt = "v7";
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getListComponentsMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? rowsAt,
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: SOLVED,
		})),
		getGetNetworkMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === "v8") await held;
			return networkAt(asked ?? "v7", "run-1");
		}),
	);
	const { queryClient } = await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);

	// Act
	rowsAt = "v8";
	await act(async () =>
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) =>
				String(queryKey[0]).endsWith("/components/generators"),
		}),
	);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—"),
	);
	expect(leafColumns()).toContain("statistic:wind_share");
	await settle();
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
	release();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
});

test("a solved version whose run is not named still shows its custom statistics", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
		resultsRunId: null,
	});
	choose(["statistic:wind_share"]);
	const reads = recordReads();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	expect(reads.measures).toEqual([]);
});

test("another measure still being computed neither holds Export nor reads a shown one again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["measure:curtailment"]);
	const reads = recordReads(() => ({
		...RUN_MEASURES,
		measures_computing: ["supply"],
	}));
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
	expect(reads.measures).toHaveLength(1);
});

test("each different failed read is told", async () => {
	// Arrange
	choose(["measure:curtailment", "measure:capacity_factor"]);
	server.use(
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const { measures } = (await request.json()) as MeasureQuery;
			throw problem(409, "/problems/refused", `No ${measures?.[0]}.`);
		}),
	);

	// Act
	await open();

	// Assert
	expect(await screen.findByText("No curtailment.")).toBeVisible();
	expect(await screen.findByText("No capacity_factor.")).toBeVisible();
});

test("a server error on one poll keeps Export waiting for a measure still computed", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["measure:curtailment"]);
	let failing = false;
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			if (failing) throw problem(503, "/problems/unavailable", "Try again.");
			return { ...RUN_MEASURES, measures_computing: ["curtailment"] };
		}),
	);
	await open();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled(),
	);

	// Act
	failing = true;
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(await screen.findByText("Try again.")).toBeVisible();
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
});

test("a measure and a custom statistic ticked on a solved version whose run is not named let Export go ahead", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
		resultsRunId: null,
	});
	choose(["measure:curtailment", "statistic:wind_share"]);
	const reads = recordReads();

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
	expect(reads.measures).toEqual([]);
});

test("with a measure shown, a custom statistic still waits on the run's backfill and is read again after it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["measure:curtailment", "statistic:wind_share"]);
	let computing = ["capacity_factor"];
	server.use(
		getQueryRunMeasuresMockHandler(() => ({
			...RUN_MEASURES,
			measures_computing: computing,
		})),
		getGetNetworkDerivedValueResultsMockHandler(() =>
			computing.length > 0
				? { ...derived(0.25), derived_values: [] }
				: derived(0.25),
		),
	);
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);
	await settle();
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();

	// Act
	computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("a measure the backfill could not work out, and a formula that could not be worked out, are told", async () => {
	// Arrange
	choose(["measure:curtailment", "statistic:wind_share"]);
	const answer = derived(0.6);
	const first = answer.derived_values[0];
	if (first === undefined) throw new Error("No derived value");
	server.use(
		getQueryRunMeasuresMockHandler({
			...RUN_MEASURES,
			measures: [],
			measures_unavailable: [
				{
					name: "curtailment",
					reason: "backfill-failed",
					detail: "Working it out from the run's results failed: boom",
				},
			],
		}),
		getGetNetworkDerivedValueResultsMockHandler({
			...answer,
			derived_values: [
				{
					...first,
					value: null,
					problem: {
						severity: "error",
						message: "Unknown attribute.",
						position: null,
						end: null,
					},
				},
			],
		}),
	);

	// Act
	await open();

	// Assert
	expect(
		await screen.findByText(
			"Curtailment: Working it out from the run's results failed: boom",
		),
	).toBeVisible();
	expect(
		await screen.findByText("wind_share: Unknown attribute."),
	).toBeVisible();
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("—");
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");
});

test("a failure told on one version is told again on the next, though neither names its run", async () => {
	// Arrange
	let at = "v7";
	const network = () =>
		getGetNetworkResponseMock({
			project: "gb",
			name: "zonal",
			framework: "pypsa",
			version_id: at,
			status: "not_run",
			timesteps: [],
			component_counts: { generators: 2 },
			derived_values: [{ name: "wind_share", expression: "x" }],
			results_run_id: null,
		});
	server.use(
		getGetNetworkMockHandler(() => network()),
		getListComponentsMockHandler(() => ({
			version_id: at,
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: SOLVED,
		})),
		getGetNetworkDerivedValueResultsMockHandler(() => {
			throw problem(409, "/problems/refused", "Not worked out.");
		}),
	);
	choose(["statistic:wind_share"]);
	const { queryClient } = await open();
	expect(await screen.findByText("Not worked out.")).toBeVisible();

	// Act
	at = "v8";
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await waitFor(() =>
		expect(screen.getAllByText("Not worked out.")).toHaveLength(2),
	);
});

// `failing` fails only the reads at a named version, which the statistics make.
function movingNetwork(runId: string | null) {
	const state = { at: "v7", failing: false };
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			if (state.failing && new URL(request.url).searchParams.has("version"))
				throw problem(
					503,
					"/problems/unavailable",
					"The network can't be read.",
				);
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: state.at,
				status: "not_run",
				timesteps: [],
				component_counts: { generators: 2 },
				derived_values: [{ name: "wind_share", expression: "x" }],
				results_run_id: runId,
			});
		}),
		getListComponentsMockHandler(() => ({
			version_id: state.at,
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: SOLVED,
		})),
	);
	return state;
}

const rowsKey = ({ queryKey }: { queryKey: readonly unknown[] }) =>
	String(queryKey[0]).endsWith("/components/generators");

test("a save that keeps the solve does not tell a failure again", async () => {
	// Arrange
	choose(["measure:curtailment"]);
	const network = movingNetwork("run-1");
	const runs: string[] = [];
	server.use(
		getQueryRunMeasuresMockHandler(({ params }) => {
			runs.push(String(params.id));
			return {
				...RUN_MEASURES,
				measures: [],
				measures_unavailable: [
					{ name: "curtailment", reason: "backfill-failed", detail: "boom" },
				],
			};
		}),
	);
	const { queryClient } = await open();
	expect(await screen.findByText("Curtailment: boom")).toBeVisible();
	const before = runs.length;

	// Act
	network.at = "v8";
	await act(async () => queryClient.invalidateQueries({ predicate: rowsKey }));
	await settle();
	await act(async () => queryClient.invalidateQueries());
	await settle();

	// Assert
	expect(runs.length).toBeGreaterThan(before);
	expect(runs.at(-1)).toBe("run-1");
	expect(screen.getAllByText("Curtailment: boom")).toHaveLength(1);
});

test("a custom statistic shown again after the backfill ended while it was hidden is read again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["measure:curtailment", "statistic:wind_share"]);
	let computing = ["curtailment"];
	server.use(
		getQueryRunMeasuresMockHandler(() => ({
			...RUN_MEASURES,
			measures_computing: computing,
		})),
		getGetNetworkDerivedValueResultsMockHandler(() =>
			computing.length > 0
				? { ...derived(0.25), derived_values: [] }
				: derived(0.25),
		),
	);
	await open();
	await settle();
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");
	const columns = await openColumns();
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show wind_share" }),
	);
	computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show wind_share" }),
	);

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("an open Export menu offers nothing once the statistics have to wait", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	const network = movingNetwork("run-1");
	const { queryClient } = await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	await userEvent.click(screen.getByRole("button", { name: "Export" }));
	const item = await screen.findByRole("menuitem", {
		name: /^CSV \(shown columns\)/,
	});

	// Act
	network.at = "v8";
	server.use(
		getGetNetworkMockHandler(async () => {
			await delay("infinite");
			throw new Error("never");
		}),
	);
	act(() => {
		void queryClient.invalidateQueries();
	});
	await waitFor(() => expect(item).toHaveAttribute("aria-disabled", "true"));
	item.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	await settle();
	expect(downloads).toHaveLength(0);
});

test("a network that can't be read again ends the wait and says so", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	const network = movingNetwork("run-1");
	const { queryClient } = await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);

	// Act
	network.at = "v8";
	network.failing = true;
	await act(async () => queryClient.invalidateQueries());

	// Assert
	expect(await screen.findByText("The network can't be read.")).toBeVisible();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");
});

// The run's measures read fails once, then reports `run.computing`.
function busyThenComputing(run: { computing: string[] }) {
	let calls = 0;
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			calls += 1;
			if (calls === 1)
				throw problem(503, "/problems/unavailable", "Measures are busy.");
			return { ...RUN_MEASURES, measures_computing: run.computing };
		}),
	);
	return () => calls;
}

test.each([
	[409, "/problems/results-expired"],
	[503, "/problems/unavailable"],
])(
	"a failed %i re-read after the backfill is told once, lets Export go ahead and is not tried again",
	async (status, type) => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		choose(["statistic:wind_share"]);
		const run = { computing: ["curtailment"] };
		busyThenComputing(run);
		let customReads = 0;
		server.use(
			getGetNetworkDerivedValueResultsMockHandler(() => {
				customReads += 1;
				if (customReads === 1) return { ...derived(0.25), derived_values: [] };
				throw problem(status, type, "Can't work it out now.");
			}),
		);
		await open();
		expect(await screen.findByText("Measures are busy.")).toBeVisible();
		await waitFor(() => expect(customReads).toBe(1));
		await act(async () => vi.advanceTimersByTimeAsync(5_000));

		// Act
		run.computing = [];
		await act(async () => vi.advanceTimersByTimeAsync(5_000));

		// Assert
		expect(await screen.findByText("Can't work it out now.")).toBeVisible();
		expect(screen.getAllByText("Can't work it out now.")).toHaveLength(1);
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
		);
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");
		for (let poll = 0; poll < 3; poll += 1)
			await act(async () => vi.advanceTimersByTimeAsync(5_000));
		expect(customReads).toBe(2);
	},
);

test("a ready measure shown beside the watched one does not hide the backfill's end", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose([
		"measure:curtailment",
		"measure:capacity_factor",
		"statistic:wind_share",
	]);
	let computing = ["supply"];
	server.use(
		getQueryRunMeasuresMockHandler(() => ({
			...RUN_MEASURES,
			measures_computing: computing,
		})),
		getGetNetworkDerivedValueResultsMockHandler(() =>
			computing.length > 0
				? { ...derived(0.25), derived_values: [] }
				: derived(0.25),
		),
	);
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);

	// Act
	computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("a custom read started before the backfill ended is read again, however late it answers", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	const run = { computing: ["curtailment"] };
	busyThenComputing(run);
	let release = () => {};
	const late = new Promise<void>((done) => {
		release = done;
	});
	let customReads = 0;
	server.use(
		getGetNetworkDerivedValueResultsMockHandler(async () => {
			customReads += 1;
			if (customReads === 1) {
				await late;
				return { ...derived(0.25), derived_values: [] };
			}
			return derived(0.25);
		}),
	);
	await open();
	await waitFor(() => expect(customReads).toBe(1));
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(customReads).toBe(2);
});

test("ticking a measure whose read has not answered yet does not read the custom statistics again", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	let customReads = 0;
	server.use(
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const { measures } = (await request.json()) as MeasureQuery;
			if (measures?.[0] === "capacity_factor") await delay(200);
			return RUN_MEASURES;
		}),
		getGetNetworkDerivedValueResultsMockHandler(() => {
			customReads += 1;
			return derived(0.6);
		}),
	);
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	const columns = await openColumns();

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Capacity factor" }),
	);
	await settle();
	await settle();

	// Assert
	expect(customReads).toBe(1);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("a failed network read being read again holds Export once more, and is not told again", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	const network = movingNetwork("run-1");
	const { queryClient } = await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	network.at = "v8";
	network.failing = true;
	await act(async () => queryClient.invalidateQueries());
	expect(await screen.findByText("The network can't be read.")).toBeVisible();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);

	// Act
	server.use(
		getGetNetworkMockHandler(async () => {
			await delay("infinite");
			throw new Error("never");
		}),
	);
	act(() => {
		void queryClient.invalidateQueries({
			predicate: ({ queryKey }) => queryKey.at(-1) === "statistics",
		});
	});

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled(),
	);
	expect(screen.getAllByText("The network can't be read.")).toHaveLength(1);
});

function computingThen(run: { computing: string[] }) {
	const reads: string[] = [];
	server.use(
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const { measures } = (await request.json()) as MeasureQuery;
			reads.push(measures?.[0] ?? "");
			return { ...RUN_MEASURES, measures_computing: run.computing };
		}),
	);
	return reads;
}

function countCustomReads() {
	const count = { reads: 0 };
	server.use(
		getGetNetworkDerivedValueResultsMockHandler(() => {
			count.reads += 1;
			return derived(0.25);
		}),
	);
	return count;
}

test("unticking the watched measure does not take an older answer of another for a backfill still running", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose([
		"measure:curtailment",
		"measure:capacity_factor",
		"statistic:wind_share",
	]);
	const run = { computing: ["supply"] };
	computingThen(run);
	const custom = countCustomReads();
	await open();
	await settle();
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	const columns = await openColumns();

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Curtailment" }),
	);
	await settle();

	// Assert
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(custom.reads).toBe(1);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("ticking a measure whose cached answer predates the backfill's end does not reopen it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["measure:capacity_factor"]);
	const run = { computing: ["supply"] };
	computingThen(run);
	const custom = countCustomReads();
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:capacity_factor")).toBeInTheDocument(),
	);
	await settle();
	const columns = await openColumns();
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Capacity factor" }),
	);
	run.computing = [];
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show wind_share" }),
	);
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show Capacity factor" }),
	);
	await settle();

	// Assert
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(custom.reads).toBe(1);
});

test("opening another type after the backfill ended does not read the custom statistics again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrange({
		fields: { generators: FIELDS, buses: [field("v_nom", { unit: "kV" })] },
		rows: {
			generators: ROWS,
			buses: [
				{ component_type: "Bus", name: "Z1", v_nom: 400 },
			] as ComponentBody[],
		},
		outputs: { generators: SOLVED, buses: { ...SOLVED, values: {} } },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
		resultsRunId: "run-1",
	});
	choose(["statistic:wind_share"]);
	localStorage.setItem(
		"conductor.columns.pypsa/buses",
		JSON.stringify(["v_nom", "statistic:wind_share"]),
	);
	const probes = computingThen({ computing: [] });
	const custom = countCustomReads();
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	const list = within(
		screen.getByRole("navigation", { name: "Component types" }),
	);
	const before = probes.length;

	// Act
	await userEvent.click(list.getByRole("link", { name: /Buses/ }));
	await screen.findByTestId(gridTestId.cell("Z1", "v_nom"));
	await waitFor(() => expect(probes.length).toBeGreaterThan(before));
	await settle();

	// Assert
	expect(custom.reads).toBe(1);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("a refused backfill read is told and not polled", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	let probes = 0;
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			probes += 1;
			throw problem(409, "/problems/results-expired", "Results are gone.");
		}),
	);

	// Act
	await open();
	expect(await screen.findByText("Results are gone.")).toBeVisible();
	for (let poll = 0; poll < 3; poll += 1)
		await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(probes).toBe(1);
});

test("a failed read of the framework's measures is told", async () => {
	// Arrange
	server.use(
		getGetFrameworkMeasuresMockHandler(() => {
			throw problem(500, "/problems/internal", "The measures can't be listed.");
		}),
	);

	// Act
	await open();
	const columns = await openColumns();

	// Assert
	expect(
		await screen.findByText("The measures can't be listed."),
	).toBeVisible();
	expect(columns.queryByRole("group", { name: "Statistics" })).toBeNull();
});

test("rows read a version newer than the network's last read still get their statistics", async () => {
	// Arrange
	choose(["measure:curtailment", "statistic:wind_share"]);
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return networkAt(asked ?? "v7", "run-1");
		}),
		getListComponentsMockHandler(() => ({
			version_id: "v8",
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: SOLVED,
		})),
	);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);
	expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120");
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("custom statistics are not read while the backfill runs, and show nothing meanwhile", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	const run = { computing: ["curtailment"] };
	const probes = computingThen(run);
	const custom = countCustomReads();
	await open();
	await waitFor(() => expect(probes.length).toBeGreaterThan(0));
	await settle();
	expect(custom.reads).toBe(0);
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");

	// Act
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(custom.reads).toBe(1);
});

test("a backfill read failing after it reported computing lets the custom statistics be read provisionally, and keeps watching", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	let probes = 0;
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			probes += 1;
			if (probes === 1)
				return { ...RUN_MEASURES, measures_computing: ["curtailment"] };
			throw problem(503, "/problems/unavailable", "Measures are busy.");
		}),
	);
	const custom = countCustomReads();
	await open();
	await waitFor(() => expect(probes).toBe(1));
	await settle();
	expect(custom.reads).toBe(0);

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(probes).toBe(3);
});

test("a provisional custom read that failed is read again once the backfill ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	let probes = 0;
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			probes += 1;
			if (probes === 2)
				throw problem(503, "/problems/unavailable", "Measures are busy.");
			return {
				...RUN_MEASURES,
				measures_computing: probes === 1 ? ["curtailment"] : [],
			};
		}),
	);
	let customReads = 0;
	server.use(
		getGetNetworkDerivedValueResultsMockHandler(() => {
			customReads += 1;
			if (customReads === 1)
				throw problem(503, "/problems/unavailable", "Not now.");
			return derived(0.25);
		}),
	);
	await open();
	await waitFor(() => expect(probes).toBe(1));
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(customReads).toBe(1));

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(customReads).toBe(2);
	expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
});

test("a failed read of the framework's measures is not told on a version no solve wrote", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		measures: MEASURES,
	});
	server.use(
		getGetFrameworkMeasuresMockHandler(() => {
			throw problem(500, "/problems/internal", "The measures can't be listed.");
		}),
	);

	// Act
	await open();

	// Assert
	await settle();
	expect(screen.queryByText("The measures can't be listed.")).toBeNull();
});

test("a column choice naming a custom statistic holds Export until the rows' version is read, and lets it go once that version has none", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) return networkAt("v7", "run-1");
			await held;
			return { ...networkAt(asked, "run-1"), derived_values: [] };
		}),
	);
	await open();
	await settle();
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
	expect(leafColumns()).not.toContain("statistic:wind_share");
});

test.each([
	["shows its values", MEASURES, true],
	[
		"lets it go once the framework has none",
		{ measures: [], built_ins: [] },
		false,
	],
])(
	"a column choice naming a built-in measure holds Export until the framework's measures are read, and %s",
	async (_, answer, offered) => {
		// Arrange
		choose(["measure:curtailment"]);
		let release = () => {};
		const held = new Promise<void>((done) => {
			release = done;
		});
		server.use(
			getGetFrameworkMeasuresMockHandler(async () => {
				await held;
				return answer;
			}),
		);
		await open();
		await settle();
		expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();

		// Act
		release();

		// Assert
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
		);
		if (offered)
			await waitFor(() =>
				expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent(
					"1,120",
				),
			);
		else expect(leafColumns()).not.toContain("measure:curtailment");
	},
);

test("a custom statistic on a type offered no measure still waits on the run's backfill", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [measure("energy_balance", "MWh", ["Bus"])],
			built_ins: [],
		}),
	);
	const run = { computing: ["energy_balance"] };
	const probes = computingThen(run);
	const custom = countCustomReads();
	await open();
	await waitFor(() => expect(probes).toContain("energy_balance"));
	await settle();
	expect(custom.reads).toBe(0);
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();

	// Act
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(custom.reads).toBe(1);
});

test("a custom read started before the backfill ended is read again, though it fails after the end", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	const run = { computing: ["curtailment"] };
	busyThenComputing(run);
	let release = () => {};
	const late = new Promise<void>((done) => {
		release = done;
	});
	let customReads = 0;
	server.use(
		getGetNetworkDerivedValueResultsMockHandler(async () => {
			customReads += 1;
			if (customReads === 1) {
				await late;
				throw problem(503, "/problems/unavailable", "Not now.");
			}
			return derived(0.25);
		}),
	);
	await open();
	await waitFor(() => expect(customReads).toBe(1));
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	run.computing = [];
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.25"),
	);
	expect(customReads).toBe(2);
});

test("each version of the run read before the backfill ended is read again once it is the rows' version", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	let rowsAt = "v7";
	let busy = true;
	const reads: (string | null)[] = [];
	server.use(
		getListComponentsMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? rowsAt,
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: SOLVED,
		})),
		getQueryRunMeasuresMockHandler(() => {
			if (busy) throw problem(503, "/problems/unavailable", "Busy.");
			return RUN_MEASURES;
		}),
		getGetNetworkDerivedValueResultsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			reads.push(version);
			return derived(version === "v8" ? 0.8 : 0.7);
		}),
	);
	const { queryClient } = await open();
	const moveRowsTo = (version: string) => {
		rowsAt = version;
		return act(() =>
			queryClient.invalidateQueries({
				predicate: ({ queryKey }) =>
					String(queryKey[0]).endsWith("/components/generators"),
			}),
		);
	};
	await waitFor(() => expect(reads).toEqual(["v7"]));
	await moveRowsTo("v8");
	await waitFor(() => expect(reads).toEqual(["v7", "v8"]));
	await moveRowsTo("v7");
	busy = false;
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(reads).toEqual(["v7", "v8", "v7"]));

	// Act
	await moveRowsTo("v8");

	// Assert
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.8"),
	);
	expect(reads).toEqual(["v7", "v8", "v7", "v8"]);
});

test("a version whose re-read failed is read once more, not twice, when it is the rows' version again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["statistic:wind_share"]);
	let rowsAt = "v7";
	let busy = true;
	const reads: (string | null)[] = [];
	server.use(
		getListComponentsMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? rowsAt,
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: SOLVED,
		})),
		getQueryRunMeasuresMockHandler(() => {
			if (busy) throw problem(503, "/problems/unavailable", "Busy.");
			return RUN_MEASURES;
		}),
		getGetNetworkDerivedValueResultsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			reads.push(version);
			if (version === "v7" && reads.length > 1)
				throw problem(503, "/problems/unavailable", "Not now.");
			return derived(version === "v8" ? 0.8 : 0.7);
		}),
	);
	const { queryClient } = await open();
	const moveRowsTo = (version: string) => {
		rowsAt = version;
		return act(() =>
			queryClient.invalidateQueries({
				predicate: ({ queryKey }) =>
					String(queryKey[0]).endsWith("/components/generators"),
			}),
		);
	};
	await waitFor(() => expect(reads).toEqual(["v7"]));
	await moveRowsTo("v8");
	await waitFor(() => expect(reads).toEqual(["v7", "v8"]));
	await moveRowsTo("v7");
	busy = false;
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(await screen.findByText("Not now.")).toBeVisible();
	await moveRowsTo("v8");
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.8"),
	);

	// Act
	await moveRowsTo("v7");

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
	);
	await act(async () => vi.advanceTimersByTimeAsync(2_000));
	expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—");
	expect(reads).toEqual(["v7", "v8", "v7", "v8", "v7"]);
});

test("a custom read refused after it answered shows its values no more", async () => {
	// Arrange
	choose(["statistic:wind_share"]);
	let expired = false;
	server.use(
		getGetNetworkDerivedValueResultsMockHandler(() => {
			if (expired)
				throw problem(
					409,
					"/problems/results-expired",
					"The version's results are gone.",
				);
			return derived(0.6);
		}),
	);
	const { queryClient } = await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("0.6"),
	);

	// Act
	expired = true;
	await act(async () =>
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) =>
				String(queryKey[0]).endsWith("/results/derived-values"),
		}),
	);

	// Assert
	expect(
		await screen.findByText("The version's results are gone."),
	).toBeVisible();
	await waitFor(() =>
		expect(cell("Z1 wind", "statistic:wind_share")).toHaveTextContent("—"),
	);
});

test("a measure read refused after it answered shows its values no more", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	choose(["measure:curtailment", "statistic:wind_share"]);
	let expired = false;
	server.use(
		getQueryRunMeasuresMockHandler(() => {
			if (expired)
				throw problem(
					409,
					"/problems/results-expired",
					"The run's results are gone.",
				);
			return { ...RUN_MEASURES, measures_computing: ["supply"] };
		}),
	);
	await open();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("1,120"),
	);

	// Act
	expired = true;
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(await screen.findByText("The run's results are gone.")).toBeVisible();
	await waitFor(() =>
		expect(cell("Z1 wind", "measure:curtailment")).toHaveTextContent("—"),
	);
});

test("a failed read of the server's capabilities is told", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(() => {
			throw problem(500, "/problems/internal", "The server can't say.");
		}),
	);

	// Act
	await open();

	// Assert
	expect(await screen.findByText("The server can't say.")).toBeVisible();
	expect(screen.getByText("Couldn't read the statistics.")).toBeVisible();
});
