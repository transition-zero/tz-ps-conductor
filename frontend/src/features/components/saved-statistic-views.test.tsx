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
import { getQueryRunMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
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
	measures: [measure("curtailment", ["Generator"])],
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

function arrangeStatistics() {
	const network = arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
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

beforeEach(() => {
	localStorage.clear();
	// As another tab's clear, which also lets go of what this tab could not store.
	window.dispatchEvent(
		new StorageEvent("storage", { storageArea: localStorage, key: null }),
	);
});

function store(columns: string[], name = "Stats") {
	localStorage.setItem(
		STORE,
		JSON.stringify({
			state: { views: { "pypsa:generators": [{ name, columns }] } },
			version: 1,
		}),
	);
	return useSavedViews.persist.rehydrate();
}

const storedViews = (key = "pypsa:generators") =>
	JSON.parse(localStorage.getItem(STORE) ?? "{}").state?.views[key] ?? [];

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

test("a saved view naming inputs and statistics opens with its inputs alone", async () => {
	// Arrange
	arrangeStatistics();
	await store(["bus", "p_nom", "measure:curtailment", "statistic:wind_share"]);
	await open();
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitemcheckbox", { name: /^Stats, / }),
	);

	// Assert
	await waitFor(() => expect(choice()).toEqual(["bus", "p_nom"]));
});

test("a saved view that names inputs and statistics is stored again without the statistics", async () => {
	// Arrange
	arrangeStatistics();
	await store(["bus", "p_nom", "measure:curtailment", "statistic:wind_share"]);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(storedViews()).toEqual([
			{ name: "Stats", columns: ["bus", "p_nom"] },
		]),
	);
});

test("a saved view of statistics alone is not offered, and is gone from storage", async () => {
	// Arrange
	arrangeStatistics();
	await store(["bus", "measure:curtailment", "statistic:wind_share"]);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(storedViews()).toEqual([]));
	const menu = await openMenu();
	expect(menu.queryByRole("menuitemcheckbox", { name: /^Stats/ })).toBeNull();
});

test("a saved view of statistics and a field the type no longer has is not offered, and is gone from storage", async () => {
	// Arrange
	arrangeStatistics();
	await store(["measure:curtailment", "retired_field"]);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(storedViews()).toEqual([]));
	const menu = await openMenu();
	expect(menu.queryByRole("menuitemcheckbox", { name: /^Stats/ })).toBeNull();
});

test("where the browser refuses the rewrite of a saved view that names statistics, the view opens without them and nothing is said", async () => {
	// Arrange
	arrangeStatistics();
	await store(["bus", "p_nom", "measure:curtailment"]);
	const setItem = Storage.prototype.setItem;
	let refusing = true;
	const refuse = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(function (this: Storage, key, value) {
			if (refusing && key === STORE)
				throw new DOMException("Full", "QuotaExceededError");
			setItem.call(this, key, value);
		});
	onTestFinished(() => refuse.mockRestore());

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(refuse.mock.calls.some(([key]) => key === STORE)).toBe(true),
	);
	const menu = await openMenu();
	await userEvent.click(
		await menu.findByRole("menuitemcheckbox", { name: /^Stats, / }),
	);
	await waitFor(() => expect(choice()).toEqual(["bus", "p_nom"]));
	refusing = false;
	expect(screen.queryByText("This browser did not save the view.")).toBeNull();
});

test("a saved view of required fields alone, which names no statistic, stays offered", async () => {
	// Arrange
	arrangeStatistics();
	await store(["bus"], "Bare");

	// Act
	await open();

	// Assert
	const menu = await openMenu();
	expect(
		menu.getByRole("menuitemcheckbox", { name: /^Bare, / }),
	).not.toHaveAttribute("aria-disabled", "true");
	expect(storedViews()).toEqual([{ name: "Bare", columns: ["bus"] }]);
});

test("Save leaves out a statistic a stored choice names", async () => {
	// Arrange
	const FIELDS_WITH_ACTIVE = [...FIELDS, field("active", { group: "basics" })];
	arrange({
		fields: { generators: FIELDS_WITH_ACTIVE },
		rows: { generators: ROWS },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
	});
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
		expect(storedViews()[0]?.columns).toEqual(["bus", "active"]),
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

test("on a Calliope tech before a solve, a saved view of outputs cannot be picked, and says a solve shows them", async () => {
	// Arrange
	arrangeTechs({ status: "not_run", values: {}, series: {} });

	// Act
	const item = await openTechs(["base_tech", "flow_cap"]);

	// Assert
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription("Solve the network to see results.");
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
