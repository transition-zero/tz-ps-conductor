import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	DerivedValueResults,
	FieldDescription,
	FrameworkMeasures,
	MeasureDescription,
	MeasureQuery,
	Network,
	RunMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getQueryRunMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useSavedViews } from "@/features/components/use-saved-views";
import { arrange, CALLIOPE, field, NETWORK } from "@/test/components";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", default: 0, rank: 2 }),
	field("p_nom_opt", { group: "capacity", rank: 1, pairedInput: "p_nom" }),
];

const ROWS = [
	{
		component_type: "Generator",
		name: "G1",
		bus: "Z1",
		p_nom: 100,
	} as ComponentBody,
];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { G1: { p_nom_opt: 120 } },
	series: {},
};

const measure = (
	name: string,
	componentTypes: string[] | null,
): MeasureDescription => ({
	name,
	arguments: [],
	description: "",
	unit: "MWh",
	dimensions: ["components"],
	component_types: componentTypes,
});

const MEASURES: FrameworkMeasures = {
	measures: [
		measure("curtailment", ["Generator"]),
		measure("energy_balance", ["Bus"]),
	],
	built_ins: [],
};

const runMeasures = (names: readonly string[]): RunMeasures => ({
	run_id: "run-1",
	timesteps: [],
	group_by: ["component_type", "component"],
	measures: names.map((name) => ({
		name,
		unit: "MWh",
		dimensions: ["components"],
		rows: [
			{
				group: { component_type: "Generator", component: "G1" },
				total: 5,
				values: null,
			},
		],
	})),
	measures_computing: [],
	measures_unavailable: [],
});

const WIND_SHARE: DerivedValueResults = {
	version_id: "v7",
	authoring_run_id: "run-1",
	timesteps: [],
	derived_values: [],
	measures_computing: [],
	measures_unavailable: [],
	is_live: false,
};

const CHOICE = "conductor.columns.pypsa/generators";
const STORE = "conductor:column-views";

function arrangeStatistics({ custom = ["wind_share"] } = {}) {
	const network = arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		derivedValues: custom.map((name) => ({ name, expression: "x", unit: "%" })),
		resultsRunId: "run-1",
	});
	server.use(
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const body = (await request.json()) as MeasureQuery;
			return runMeasures(body.measures ?? []);
		}),
		getGetNetworkDerivedValueResultsMockHandler(WIND_SHARE),
	);
	return network;
}

const networkAtRows = (network: Network, answer: () => Promise<void>) =>
	getGetNetworkMockHandler(async ({ request }) => {
		const asked = new URL(request.url).searchParams.get("version");
		if (asked === null) return network;
		await answer();
		return { ...network, version_id: asked };
	});

const failed = (detail: string) =>
	HttpResponse.json(
		{ type: "/problems/internal", title: "Failed", status: 500, detail },
		{
			status: 500,
			headers: { "content-type": "application/problem+json" },
		},
	);

beforeEach(() => {
	localStorage.clear();
	// As another tab's clear, which also lets go of what this tab could not store.
	window.dispatchEvent(
		new StorageEvent("storage", { storageArea: localStorage, key: null }),
	);
});

function store(columns: string[]) {
	localStorage.setItem(
		STORE,
		JSON.stringify({
			state: { views: { "pypsa:generators": [{ name: "Stats", columns }] } },
			version: 1,
		}),
	);
	return useSavedViews.persist.rehydrate();
}

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
}

async function openColumns() {
	if (screen.queryByRole("dialog", { name: "Columns" }) === null)
		await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
	return within(await screen.findByRole("dialog", { name: "Columns" }));
}

async function openMenu() {
	const columns = await openColumns();
	await userEvent.click(columns.getByRole("button", { name: /^View/ }));
	return within(await screen.findByRole("menu"));
}

const choice = (): string[] => JSON.parse(localStorage.getItem(CHOICE) ?? "[]");

test("once the type's measures are known, a saved measure the type is not offered is left out", async () => {
	// Arrange
	arrangeStatistics();
	await store(["bus", "measure:curtailment", "measure:energy_balance"]);
	await open();
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitemcheckbox", { name: /^Stats, / }),
	);

	// Assert
	await waitFor(() => expect(choice()).toContain("measure:curtailment"));
	expect(choice()).not.toContain("measure:energy_balance");
});

test("once the network's custom statistics are known, a saved one it does not have is left out", async () => {
	// Arrange
	arrangeStatistics();
	await store(["bus", "statistic:wind_share", "statistic:retired"]);
	await open();
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitemcheckbox", { name: /^Stats, / }),
	);

	// Assert
	await waitFor(() => expect(choice()).toContain("statistic:wind_share"));
	expect(choice()).not.toContain("statistic:retired");
});

test("where the server keeps no run measures, a saved view of statistics cannot be picked and says why in the server's words", async () => {
	// Arrange
	arrangeStatistics();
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
	await store(["bus", "measure:curtailment"]);
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	const item = menu.getByRole("menuitemcheckbox", { name: "Stats" });
	await waitFor(() =>
		expect(item).toHaveAccessibleDescription(
			"This storage keeps no run measures.",
		),
	);
	expect(item).toHaveAttribute("aria-disabled", "true");
});

test("where the framework's measures cannot be listed, a saved view of statistics says so and cannot be picked", async () => {
	// Arrange
	arrangeStatistics();
	server.use(
		getGetFrameworkMeasuresMockHandler(() => {
			throw failed("The measures can't be listed.");
		}),
	);
	await store(["bus", "measure:curtailment"]);
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	const item = menu.getByRole("menuitemcheckbox", { name: /^Stats/ });
	await waitFor(() =>
		expect(item).toHaveAccessibleDescription("Couldn't read the statistics."),
	);
	expect(item).toHaveAttribute("aria-disabled", "true");
});

test("a saved view of statistics waits, saying it is loading, until the network at the rows' version is read", async () => {
	// Arrange
	const network = arrangeStatistics();
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(networkAtRows(network, () => held));
	await store(["bus", "statistic:wind_share"]);
	await open();
	const menu = await openMenu();
	const item = menu.getByRole("menuitemcheckbox", { name: "Stats" });
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription("Loading…");

	// Act
	release();

	// Assert
	expect(
		await menu.findByRole("menuitemcheckbox", { name: /^Stats, / }),
	).not.toHaveAttribute("aria-disabled", "true");
});

test("Save leaves out a chosen custom statistic the network, once read, does not have", async () => {
	// Arrange
	arrangeStatistics({ custom: [] });
	localStorage.setItem(CHOICE, JSON.stringify(["bus", "statistic:wind_share"]));
	await open();
	const menu = await openMenu();
	// The statistics read is in once Statistics can be picked.
	await menu.findByRole("menuitemcheckbox", { name: /^Statistics, / });
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		(await openColumns()).getByRole("button", {
			name: "Save current columns as a view…",
		}),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save view" }),
	);
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(localStorage.getItem(STORE) ?? "{}").state?.views[
				"pypsa:generators"
			]?.[0]?.columns,
		).toEqual(["bus"]),
	);
});

test("Save keeps a chosen statistic the statistics read has not listed yet", async () => {
	// Arrange
	const network = arrange({
		fields: { generators: [...FIELDS, field("active", { group: "basics" })] },
		rows: { generators: ROWS },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
	});
	server.use(networkAtRows(network, () => new Promise(() => {})));
	localStorage.setItem(
		CHOICE,
		JSON.stringify(["bus", "active", "statistic:wind_share"]),
	);
	await open();
	await userEvent.click(
		(await openColumns()).getByRole("button", {
			name: "Save current columns as a view…",
		}),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save view" }),
	);
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(localStorage.getItem(STORE) ?? "{}").state?.views[
				"pypsa:generators"
			]?.[0]?.columns,
		).toContain("statistic:wind_share"),
	);
});

const TECH_FIELDS: FieldDescription[] = [
	field("base_tech", { value_type: "string", required: true, rank: 1 }),
	field("flow_cap_max", { group: "capacity", rank: 2 }),
	field("flow_cap", { group: "capacity", pairedInput: "flow_cap_max" }),
];

function arrangeTechs(outputs: ComponentOutputs) {
	const network = arrange({
		framework: "calliope",
		types: CALLIOPE,
		counts: { techs: 1 },
		fields: { techs: TECH_FIELDS },
		rows: {
			techs: [
				{
					component_type: "Tech",
					name: "T1",
					base_tech: "supply",
					flow_cap_max: 10,
				} as ComponentBody,
			],
		},
		outputs: { techs: outputs },
		measures: { measures: [measure("curtailment", ["Tech"])], built_ins: [] },
		resultsRunId: "run-1",
	});
	server.use(
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const body = (await request.json()) as MeasureQuery;
			return runMeasures(body.measures ?? []);
		}),
		getGetNetworkDerivedValueResultsMockHandler(WIND_SHARE),
	);
	return network;
}

async function openTechs(columns: string[]) {
	localStorage.setItem(
		STORE,
		JSON.stringify({
			state: { views: { "calliope:techs": [{ name: "Mine", columns }] } },
			version: 1,
		}),
	);
	await useSavedViews.persist.rehydrate();
	await renderWithRouter({ initialLocation: `${NETWORK}/components/techs` });
	await screen.findByTestId(gridTestId.cell("T1", "name"));
	return (await openMenu()).getByRole("menuitemcheckbox", { name: /^Mine/ });
}

const TECH_SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { T1: { flow_cap: 12 } },
	series: {},
};

test("on a Calliope tech before a solve, a saved view of outputs cannot be picked, and says a solve shows them", async () => {
	// Arrange
	arrangeTechs({ status: "not_run", values: {}, series: {} });

	// Act
	const item = await openTechs(["base_tech", "flow_cap"]);

	// Assert
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription("Solve the network to see results.");
});

test("on a Calliope tech where the server keeps no run measures, a saved view of statistics says why", async () => {
	// Arrange
	arrangeTechs(TECH_SOLVED);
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

	// Act
	const item = await openTechs(["base_tech", "measure:curtailment"]);

	// Assert
	await waitFor(() =>
		expect(item).toHaveAccessibleDescription(
			"This storage keeps no run measures.",
		),
	);
	expect(item).toHaveAttribute("aria-disabled", "true");
});

test("on a Calliope tech where the measures cannot be listed, a saved view of statistics says so", async () => {
	// Arrange
	arrangeTechs(TECH_SOLVED);
	server.use(
		getGetFrameworkMeasuresMockHandler(() => {
			throw failed("The measures can't be listed.");
		}),
	);

	// Act
	const item = await openTechs(["base_tech", "measure:curtailment"]);

	// Assert
	await waitFor(() =>
		expect(item).toHaveAccessibleDescription("Couldn't read the statistics."),
	);
	expect(item).toHaveAttribute("aria-disabled", "true");
});

test("on a Calliope tech a saved view of statistics says it is loading until the network at the rows' version is read", async () => {
	// Arrange
	const network = arrangeTechs(TECH_SOLVED);
	server.use(networkAtRows(network, () => new Promise(() => {})));

	// Act
	const item = await openTechs(["base_tech", "measure:curtailment"]);

	// Assert
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription("Loading…");
});

test("a saved Link view of statistics whose port no row holds now is gated as Statistics, saying it is loading", async () => {
	// Arrange
	const network = arrange({
		fields: {
			links: [
				field("bus0", { value_type: "string", required: true, rank: 1 }),
				field("bus1", { value_type: "string", required: true, rank: 2 }),
				field("p0", { group: "operation", pairedInput: null }),
			],
		},
		families: {
			links: [
				{
					name: "bus",
					base: "bus1",
					input: true,
					pattern: "^bus(?:[2-9]|[1-9]\\d+)$",
					members: "",
					references: null,
				},
			],
		},
		rows: {
			links: [
				{
					component_type: "Link",
					name: "L1",
					bus0: "Z1",
					bus1: "Z2",
				} as ComponentBody,
			],
		},
		outputs: {
			links: { status: "succeeded", values: { L1: { p0: 1 } }, series: {} },
		},
		measures: { measures: [measure("curtailment", ["Link"])], built_ins: [] },
		resultsRunId: "run-1",
	});
	server.use(networkAtRows(network, () => new Promise(() => {})));
	localStorage.setItem(
		STORE,
		JSON.stringify({
			state: {
				views: {
					"pypsa:links": [
						{
							name: "Ports",
							columns: ["bus0", "bus1", "bus2", "measure:curtailment"],
						},
					],
				},
			},
			version: 1,
		}),
	);
	await useSavedViews.persist.rehydrate();
	await renderWithRouter({ initialLocation: `${NETWORK}/components/links` });
	await screen.findByTestId(gridTestId.cell("L1", "name"));

	// Act
	const menu = await openMenu();

	// Assert
	const item = menu.getByRole("menuitemcheckbox", { name: /^Ports/ });
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription("Loading…");
});

test("before a solve, a saved Link view of an output and a port a row holds can be picked, as the grid shows both", async () => {
	// Arrange
	arrange({
		fields: {
			links: [
				field("bus0", { value_type: "string", required: true, rank: 1 }),
				field("bus1", { value_type: "string", required: true, rank: 2 }),
				field("p0", { group: "operation", pairedInput: null }),
			],
		},
		families: {
			links: [
				{
					name: "bus",
					base: "bus1",
					input: true,
					pattern: "^bus(?:[2-9]|[1-9]\\d+)$",
					members: "",
					references: null,
				},
			],
		},
		rows: {
			links: [
				{
					component_type: "Link",
					name: "L1",
					bus0: "Z1",
					bus1: "Z2",
					bus2: "Z3",
				} as ComponentBody,
			],
		},
		outputs: { links: { status: "not_run", values: {}, series: {} } },
	});
	localStorage.setItem(
		STORE,
		JSON.stringify({
			state: {
				views: {
					"pypsa:links": [
						{ name: "Ports", columns: ["bus0", "bus1", "bus2", "p0"] },
					],
				},
			},
			version: 1,
		}),
	);
	await useSavedViews.persist.rehydrate();
	await renderWithRouter({ initialLocation: `${NETWORK}/components/links` });
	await screen.findByTestId(gridTestId.cell("L1", "name"));

	// Act
	const menu = await openMenu();

	// Assert
	expect(
		menu.getByRole("menuitemcheckbox", { name: /^Ports, / }),
	).not.toHaveAttribute("aria-disabled", "true");
});
