import type { AnyRouter } from "@tanstack/react-router";
import { delay, HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { gridTestId, stubGridWidth } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { NetworkSeriesIndexSeries } from "#/sdk/generated/model/networkSeriesIndexSeries";
import { getGetNetworkSeriesIndexQueryKey } from "#/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "#/sdk/generated/runs/runs.msw";
import { captureDownloads } from "#/test/download";
import { storeDraft } from "#/test/draft";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	fieldReference,
	network,
	networkPage,
	portFamily,
	runPage,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import {
	createComponent,
	deleteComponent,
	editField,
	emptyDraft,
	overlayRows,
} from "./draft/draft";
import { planImport } from "./import/plan-import";
import { readComponents } from "./import/read-components";

const PYPSA_TYPES = componentTypeSummaryPage([
	componentTypeSummary("Bus", "buses"),
	componentTypeSummary("Carrier", "carriers"),
	componentTypeSummary("Generator", "generators"),
	componentTypeSummary("Link", "links"),
]);

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", {
			display_name: "Bus",
			value_type: "string",
			required: true,
			references: fieldReference("Bus"),
		}),
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("marginal_cost", {
			display_name: "Marginal Cost",
			unit: "currency/MWh",
			default: 0,
		}),
		field("p_max_pu", {
			display_name: "P Max Pu",
			unit: "p.u.",
			default: 1,
			series_support: "optional",
		}),
		field("location", { display_name: "Location", value_type: "string" }),
		field("capital_cost", {
			display_name: "Capex",
			unit: "currency/MW",
			default: 0,
		}),
		field("p", { display_name: "P", unit: "MW", is_output: true }),
	],
});

const GENERATORS = [
	component("Generator", "ES1-solar", {
		bus: "ES1",
		p_nom: 4200,
		location: "Iberia",
	}),
	component("Generator", "ES1-ccgt", {
		bus: "ES1",
		p_nom: 3450,
		marginal_cost: 61,
		capital_cost: 0,
	}),
];

const LINK = componentTypeDescription("Link", "links", {
	fields: [
		field("bus0", {
			display_name: "Bus0",
			value_type: "string",
			required: true,
			references: fieldReference("Bus"),
		}),
		field("bus1", {
			display_name: "Bus1",
			value_type: "string",
			required: true,
			references: fieldReference("Bus"),
		}),
	],
	port_families: [
		portFamily("bus", "bus1", { references: fieldReference("Bus") }),
	],
});

const LINKS = [component("Link", "chp", { bus0: "gas", bus1: "ES1" })];

const SOLAR_SERIES: NetworkSeriesIndexSeries = {
	generators: { p_max_pu: { "ES1-solar": 8760 } },
};

interface TypeArrangement {
	description: ComponentTypeDescription;
	rows: ComponentBody[];
}

interface Arrangement extends Partial<TypeArrangement> {
	series?: NetworkSeriesIndexSeries;
	timesteps?: string[];
	others?: readonly TypeArrangement[];
}

function arrange({
	description = GENERATOR,
	rows = GENERATORS,
	series = SOLAR_SERIES,
	others = [],
	timesteps,
}: Arrangement = {}) {
	const shown = { description, rows };
	const byToken = new Map(
		[shown, ...others].map((type) => [type.description.url_token, type]),
	);
	const typeOf = (token: unknown) => byToken.get(String(token)) ?? shown;
	const iberia = network("Iberia 2035", "iberia-base", {
		component_counts: Object.fromEntries(
			[...byToken].map(([token, type]) => [token, type.rows.length]),
		),
		timesteps,
	});
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(PYPSA_TYPES),
		getGetFrameworkComponentTypeMockHandler(
			({ params }) => typeOf(params.type).description,
		),
		getListComponentsMockHandler(({ params }) =>
			componentPage(typeOf(params.type).rows),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-1", series }),
	);
}

function showColumns(...names: string[]) {
	localStorage.setItem(
		"composer.columns.PyPSA/generators",
		JSON.stringify(names),
	);
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

test("a type's route deep-links to its grid under the network", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		screen.getByRole("heading", { level: 1, name: "Generator" }),
	).toBeInTheDocument();
	expect(
		await screen.findByTestId(gridTestId.rowNode("ES1-ccgt")),
	).toBeInTheDocument();
	expect(cell("ES1-solar", "name")).toHaveTextContent("ES1-solar");
	expect(
		within(screen.getByRole("main")).getByText("2 components"),
	).toBeInTheDocument();
	const banner = within(screen.getByRole("banner"));
	expect(banner.getByRole("link", { name: "iberia-base" })).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base",
	);
	expect(banner.getByRole("link", { name: "generators" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA/component-types/generators",
	);
	expect(
		within(screen.getByRole("navigation", { name: "breadcrumb" })).getByText(
			"Generator",
		),
	).toBeInTheDocument();
});

test("a value the component sets is in full ink, and one it leaves out shows the default, muted", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.rowNode("ES1-solar"));
	const set = within(cell("ES1-ccgt", "marginal_cost")).getByText("61");
	expect(set).not.toHaveClass("text-muted-foreground");
	expect(set).not.toHaveClass("italic");
	const defaulted = within(cell("ES1-solar", "marginal_cost")).getByText("0");
	expect(defaulted).toHaveClass("text-muted-foreground", "italic");
	const noDefault = within(cell("ES1-ccgt", "location")).getByText("—");
	expect(noDefault).toHaveClass("text-muted-foreground");
	expect(cell("ES1-solar", "p_nom")).toHaveTextContent("4,200");
	expect(cell("ES1-solar", "p_nom")).toHaveClass("tabular-nums");
});

test("a header shows the field's display name with its unit beneath", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();

	// Assert
	const header = within(
		await screen.findByTestId(gridTestId.headerCell("p_nom")),
	);
	expect(await header.findByText("P Nom")).toBeInTheDocument();
	expect(header.getByText("MW")).toBeInTheDocument();
	expect(
		within(screen.getByTestId(gridTestId.headerCell("name"))).getByText("Name"),
	).toBeInTheDocument();
});

function headerWidth(column: string) {
	return Number.parseFloat(
		screen.getByTestId(gridTestId.headerCell(column)).style.width,
	);
}

test("a column is wide enough for its header's name, or its unit where that is longer", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.headerCell("marginal_cost"));
	expect(headerWidth("marginal_cost")).toBeGreaterThanOrEqual(
		"currency/MWh".length * 7 + 60,
	);
	expect(headerWidth("capital_cost")).toBeGreaterThanOrEqual(
		"currency/MW".length * 7 + 60,
	);
	expect(headerWidth("marginal_cost")).toBeGreaterThan(headerWidth("p_nom"));
});

test("a component reference links to the target type's grid", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.rowNode("ES1-solar"));
	expect(
		within(cell("ES1-solar", "bus")).getByRole("link", { name: "ES1" }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/components/buses",
	);
});

test("a field that holds a series for a component shows a chip with its length", async () => {
	// Arrange
	arrange();
	showColumns("bus", "p_max_pu");

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "p_max_pu")),
		).findByText("series · 8,760"),
	).toBeInTheDocument();
	expect(cell("ES1-ccgt", "p_max_pu")).toHaveTextContent("1");
});

test("a series cell sorts with the empty cells, not by the scalar it hides", async () => {
	// Arrange
	arrange({
		rows: [
			component("Generator", "ES1-solar", { bus: "ES1", p_max_pu: 1 }),
			component("Generator", "ES1-ccgt", { bus: "ES1", p_max_pu: 0.5 }),
		],
	});
	await renderComponentGrid();
	await screen.findByTestId(gridTestId.headerCell("p_max_pu"));
	const header = within(screen.getByTestId(gridTestId.headerCell("p_max_pu")));

	// Act
	await userEvent.click(await header.findByText("P Max Pu"));
	await userEvent.click(header.getByText("P Max Pu"));

	// Assert
	expect(
		screen
			.getByTestId(gridTestId.rowNode("ES1-ccgt"))
			.getAttribute("row-index"),
	).toBe("0");
});

test("a network on a framework this deployment lacks says its error, not that the project is missing", async () => {
	// Arrange
	arrange();
	const iberia = network("Iberia 2035", "iberia-base", {
		framework: "calliope",
	});
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		http.get("*/frameworks/:framework/component-types", () =>
			problemResponse(404, "framework-not-found", "no framework 'calliope'"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});

	// Assert
	expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
	expect(screen.getByText("no framework 'calliope'")).toBeInTheDocument();
	expect(screen.queryByText("Project not found")).not.toBeInTheDocument();
});

test("a series index that cannot be read is said, not shown as no series", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/projects/:project/networks/:name/series\\:index", () =>
			problemResponse(500, "internal-error", "The index could not be read."),
		),
	);

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await screen.findByText(
			"2 components · Could not read the network's series.",
		),
	).toBeVisible();
});

test("a selection while the series index cannot be read shows both the count and the failure", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/projects/:project/networks/:name/series\\:index", () =>
			problemResponse(500, "internal-error", "The index could not be read."),
		),
	);
	await renderComponentGrid();
	await screen.findByText(/Could not read the network's series\./);

	// Act
	for (const row of ["ES1-solar", "ES1-ccgt"]) {
		await userEvent.click(
			await screen.findByTestId(gridTestId.selectionColumnCheckbox(row)),
		);
	}

	// Assert
	expect(
		await screen.findByText(
			"2 components · 2 selected · Could not read the network's series.",
		),
	).toBeVisible();
});

describe("export", () => {
	const downloads = captureDownloads();

	async function exportAs(item: string) {
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		await userEvent.click(await screen.findByRole("menuitem", { name: item }));
	}

	test("a series cell exports as its chip, and an unset one as empty, not its default", async () => {
		// Arrange
		arrange();
		showColumns("bus", "p_max_pu");
		await renderComponentGrid();
		await within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "p_max_pu")),
		).findByText("series · 8,760");

		// Act
		await exportAs("CSV (selected columns)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		const [header = [], solar = [], ccgt = []] = (
			(await downloads[0]?.text) ?? ""
		)
			.split(/\r?\n/)
			.map((line) => line.slice(1, -1).split('","'));
		const column = header.indexOf("p_max_pu");
		expect(solar[column]).toBe("series · 8,760");
		expect(ccgt[column]).toBe("");
	});

	test("CSV of all columns names every field by its attribute and leaves out the row actions", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		await screen.findByTestId(gridTestId.cell("ES1-solar", "bus"));

		// Act
		await exportAs("CSV (all columns)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		const [header] = ((await downloads[0]?.text) ?? "").split(/\r?\n/);
		expect(header).toBe(
			'"name","bus","p_nom","marginal_cost","p_max_pu","location","capital_cost"',
		);
	});

	test("a CSV export of the type plans as all unchanged when read back", async () => {
		// Arrange
		const saved = [
			...GENERATORS,
			component("Generator", "ES1-wind", { bus: "ES1", location: "=SUM(A1)" }),
			component("Generator", "ES1-old", { bus: "ES1", location: "Faro" }),
		];
		const ccgt = { type: "generators", name: "ES1-ccgt" };
		const draft = deleteComponent(
			createComponent(
				editField(
					editField(emptyDraft("v-8"), ccgt, "p_nom", 3500, saved[1]),
					ccgt,
					"marginal_cost",
					null,
					saved[1],
				),
				"generators",
				{ name: "ES1-new", bus: "ES1", location: "'+quoted" },
			),
			{ type: "generators", name: "ES1-old" },
			{ cascade: false, referrers: [] },
			[],
		);
		storeDraft([...draft.entries]);
		arrange({ rows: saved });
		await renderComponentGrid();
		await screen.findByTestId(gridTestId.cell("ES1-old", "bus"));

		// Act
		await exportAs("CSV (all columns)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		const text = (await downloads[0]?.text) ?? "";
		expect(text.split(/\r?\n/)[0]).toBe(
			'"name","bus","p_nom","marginal_cost","p_max_pu","location","capital_cost"',
		);
		const file = readComponents(text, "csv");
		if ("problem" in file) {
			throw new Error(file.problem);
		}
		const planned = planImport(
			file,
			{
				description: GENERATOR,
				rows: overlayRows(draft, "generators", "Generator", saved),
				series: SOLAR_SERIES.generators ?? {},
				timesteps: 0,
				references: { components: new Map(), standard: new Map() },
			},
			"update",
		);
		if ("problem" in planned) {
			throw new Error(planned.problem);
		}
		expect(
			planned.rows.map(({ name, state, problems }) => [name, state, problems]),
		).toEqual(
			expect.arrayContaining([
				["ES1-new", "unchanged", []],
				["ES1-solar", "unchanged", []],
				["ES1-ccgt", "unchanged", []],
				["ES1-wind", "unchanged", []],
			]),
		);
		expect(planned.rows).toHaveLength(4);
		expect(planned.warnings).toEqual([]);
	});

	test("a columnar JSON export writes a shared value once, and plans as all unchanged when read back", async () => {
		// Arrange
		const saved = [
			...GENERATORS,
			component("Generator", "ES1-wind", { bus: "ES1", location: "=SUM(A1)" }),
			component("Generator", "ES1-old", { bus: "ES1", location: "Faro" }),
		];
		const ccgt = { type: "generators", name: "ES1-ccgt" };
		const draft = deleteComponent(
			createComponent(
				editField(
					editField(emptyDraft("v-8"), ccgt, "p_nom", 3500, saved[1]),
					ccgt,
					"marginal_cost",
					null,
					saved[1],
				),
				"generators",
				{ name: "ES1-new", bus: "ES1", location: "'+quoted" },
			),
			{ type: "generators", name: "ES1-old" },
			{ cascade: false, referrers: [] },
			[],
		);
		storeDraft([...draft.entries]);
		arrange({ rows: saved });
		await renderComponentGrid();
		await screen.findByTestId(gridTestId.cell("ES1-old", "bus"));

		// Act
		await exportAs("JSON (columnar)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toMatch(/\.json$/);
		const text = (await downloads[0]?.text) ?? "";
		const object = JSON.parse(text);
		expect(object.bus).toBe("ES1");
		expect(object.name).toHaveLength(4);
		expect(object.p_nom).toHaveLength(4);
		const file = readComponents(text, "json");
		if ("problem" in file) {
			throw new Error(file.problem);
		}
		const planned = planImport(
			file,
			{
				description: GENERATOR,
				rows: overlayRows(draft, "generators", "Generator", saved),
				series: SOLAR_SERIES.generators ?? {},
				timesteps: 0,
				references: { components: new Map(), standard: new Map() },
			},
			"update",
		);
		if ("problem" in planned) {
			throw new Error(planned.problem);
		}
		expect(
			planned.rows.map(({ state, problems }) => [state, problems]),
		).toEqual(Array(4).fill(["unchanged", []]));
		expect(planned.warnings).toEqual([]);
	});

	test("a columnar JSON export writes one object, with a list for each property that differs on a series field, and plans as all unchanged when read back", async () => {
		// Arrange
		const description = componentTypeDescription("Generator", "generators", {
			fields: [
				field("bus", { value_type: "string", required: true }),
				field("p_nom", { default: 0 }),
				field("marginal_cost", { default: 0, series_support: "optional" }),
			],
		});
		const rows = [
			component("Generator", "gen_A", {
				bus: "zone_1",
				p_nom: 140.0,
				marginal_cost: 7.5,
			}),
			component("Generator", "gen_B", {
				bus: "zone_1",
				p_nom: 285.0,
				marginal_cost: 6.0,
			}),
			component("Generator", "gen_C", {
				bus: "zone_2",
				p_nom: 90.0,
				marginal_cost: 14.0,
			}),
			component("Generator", "gen_D", {
				bus: "zone_3",
				p_nom: 85.0,
				marginal_cost: 10.0,
			}),
		];
		arrange({ description, rows, series: {}, timesteps: ["t1", "t2", "t3"] });
		await renderComponentGrid();
		await screen.findByTestId(gridTestId.cell("gen_D", "bus"));

		// Act
		await exportAs("JSON (columnar)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		const text = (await downloads[0]?.text) ?? "";
		expect(JSON.parse(text)).toEqual({
			name: ["gen_A", "gen_B", "gen_C", "gen_D"],
			component_type: "Generator",
			bus: ["zone_1", "zone_1", "zone_2", "zone_3"],
			p_nom: [140, 285, 90, 85],
			marginal_cost: [7.5, 6, 14, 10],
		});
		const file = readComponents(text, "json");
		if ("problem" in file) {
			throw new Error(file.problem);
		}
		const planned = planImport(
			file,
			{
				description,
				rows: overlayRows(emptyDraft("v-8"), "generators", "Generator", rows),
				series: {},
				timesteps: 3,
				references: { components: new Map(), standard: new Map() },
			},
			"update",
		);
		if ("problem" in planned) {
			throw new Error(planned.problem);
		}
		expect(
			planned.rows.map(({ state, problems }) => [state, problems]),
		).toEqual(Array(4).fill(["unchanged", []]));
	});

	test("JSON holds each row's component body", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		await screen.findByTestId(gridTestId.cell("ES1-solar", "bus"));

		// Act
		await exportAs("JSON");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toMatch(/\.json$/);
		expect(JSON.parse((await downloads[0]?.text) ?? "")).toEqual(
			expect.arrayContaining(GENERATORS),
		);
	});
});

test("a field a solve writes has no column, though a row holds it", async () => {
	// Arrange
	arrange({
		rows: [component("Generator", "ES1-ccgt", { bus: "ES1", p: 3000 })],
	});

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.headerCell("bus"));
	expect(
		screen.queryByTestId(gridTestId.headerCell("p")),
	).not.toBeInTheDocument();
});

test("the default columns are the name, the required fields and any field a row sets, not one only a series holds", async () => {
	// Arrange
	arrange({
		rows: [component("Generator", "ES1-solar", { p_nom: 4200 })],
		series: SOLAR_SERIES,
	});

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.headerCell("p_nom"));
	for (const shown of ["name", "bus", "p_nom"]) {
		expect(screen.getByTestId(gridTestId.headerCell(shown))).toBeVisible();
	}
	for (const hidden of ["marginal_cost", "p_max_pu", "location"]) {
		expect(
			screen.queryByTestId(gridTestId.headerCell(hidden)),
		).not.toBeInTheDocument();
	}
	expect(screen.getByRole("button", { name: "Columns 3 / 7" })).toBeVisible();
});

describe("a grid with room to spare", () => {
	const ONE_SOLAR = [component("Generator", "ES1-solar", { p_nom: 4200 })];

	test("opens on more fields, in their order, while the next one fits", async () => {
		// Arrange
		stubGridWidth(800);
		arrange({ rows: ONE_SOLAR, series: SOLAR_SERIES });

		// Act
		await renderComponentGrid();

		// Assert
		await screen.findByTestId(gridTestId.headerCell("marginal_cost"));
		for (const hidden of ["p_max_pu", "location", "capital_cost"]) {
			expect(
				screen.queryByTestId(gridTestId.headerCell(hidden)),
			).not.toBeInTheDocument();
		}
		expect(screen.getByRole("button", { name: "Columns 4 / 7" })).toBeVisible();
	});

	test("keeps the columns the user chose", async () => {
		// Arrange
		stubGridWidth(2000);
		showColumns("bus");
		arrange({ rows: ONE_SOLAR, series: SOLAR_SERIES });

		// Act
		await renderComponentGrid();

		// Assert
		await screen.findByTestId(gridTestId.headerCell("bus"));
		expect(screen.getByRole("button", { name: "Columns 2 / 7" })).toBeVisible();
	});

	test("puts an empty column between the last field and the row actions", async () => {
		// Arrange
		stubGridWidth(2000);
		arrange({ rows: ONE_SOLAR, series: SOLAR_SERIES });

		// Act
		await renderComponentGrid();

		// Assert
		await screen.findByTestId(gridTestId.headerCell("capital_cost"));
		const column = (id: string) =>
			Number(
				screen
					.getByTestId(gridTestId.headerCell(id))
					.getAttribute("aria-colindex"),
			);
		expect(column("fill")).toBe(column("capital_cost") + 1);
		expect(column("actions")).toBe(column("fill") + 1);
	});
});

const RANKED = componentTypeDescription("Generator", "generators", {
	fields: [
		field("location", { display_name: "Location", value_type: "string" }),
		field("marginal_cost", {
			display_name: "Marginal Cost",
			default: 0,
			default_rank: 3,
		}),
		field("efficiency", { display_name: "Efficiency", default: 1 }),
		field("p_nom", { display_name: "P Nom", default: 0, default_rank: 2 }),
		field("bus", {
			display_name: "Bus",
			value_type: "string",
			required: true,
			references: fieldReference("Bus"),
			default_rank: 1,
		}),
		field("committable", {
			display_name: "Committable",
			value_type: "bool",
			default: false,
		}),
		field("min_up_time", {
			display_name: "Min Up Time",
			value_type: "int",
			default: 0,
		}),
		field("start_up_cost", { display_name: "Start Up Cost", default: 0 }),
		field("ramp_limit_up", { display_name: "Ramp Limit Up", default: "NaN" }),
	],
});

test("the default columns are the ranked fields in rank order, then any other field a row sets", async () => {
	// Arrange
	arrange({
		description: RANKED,
		rows: [
			component("Generator", "ES1-ccgt", { bus: "ES1", location: "Iberia" }),
		],
		series: {},
	});

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.headerCell("marginal_cost"));
	const column = (id: string) =>
		Number(
			screen
				.getByTestId(gridTestId.headerCell(id))
				.getAttribute("aria-colindex"),
		);
	const order = ["name", "bus", "p_nom", "marginal_cost", "location"];
	expect(order.map(column)).toEqual(order.map(column).sort((a, b) => a - b));
	for (const hidden of [
		"efficiency",
		"committable",
		"min_up_time",
		"start_up_cost",
		"ramp_limit_up",
	]) {
		expect(
			screen.queryByTestId(gridTestId.headerCell(hidden)),
		).not.toBeInTheDocument();
	}
});

test("the column chooser lists the ranked fields in rank order, then the rest in declared order", async () => {
	// Arrange
	arrange({ description: RANKED, series: {} });
	await renderComponentGrid();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /^Columns/ }),
	);

	// Assert
	await screen.findByRole("group", { name: "Required" });
	expect(
		screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent),
	).toEqual([
		"Bus",
		"P Nom",
		"Marginal Cost",
		"Location",
		"Efficiency",
		"Committable",
		"Min Up Time",
		"Start Up Cost",
		"Ramp Limit Up",
	]);
});

test("the unit-commitment fields are default columns once a row is committable", async () => {
	// Arrange
	arrange({
		description: RANKED,
		rows: [
			component("Generator", "ES1-ccgt", { bus: "ES1", committable: true }),
			component("Generator", "ES1-solar", { bus: "ES1" }),
		],
		series: {},
	});

	// Act
	await renderComponentGrid();

	// Assert
	for (const shown of [
		"committable",
		"min_up_time",
		"start_up_cost",
		"ramp_limit_up",
	]) {
		expect(
			await screen.findByTestId(gridTestId.headerCell(shown)),
		).toBeVisible();
	}
	expect(
		screen.queryByTestId(gridTestId.headerCell("efficiency")),
	).not.toBeInTheDocument();
});

test("a row that sets committable false brings no unit-commitment column but its own", async () => {
	// Arrange
	arrange({
		description: RANKED,
		rows: [
			component("Generator", "ES1-ccgt", { bus: "ES1", committable: false }),
		],
		series: {},
	});

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await screen.findByTestId(gridTestId.headerCell("committable")),
	).toBeVisible();
	for (const hidden of ["min_up_time", "start_up_cost", "ramp_limit_up"]) {
		expect(
			screen.queryByTestId(gridTestId.headerCell(hidden)),
		).not.toBeInTheDocument();
	}
});

test("the column chooser lists the required fields first, under their own heading", async () => {
	// Arrange
	arrange({
		description: componentTypeDescription("Generator", "generators", {
			fields: [
				field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
				field("bus", {
					display_name: "Bus",
					value_type: "string",
					required: true,
					references: fieldReference("Bus"),
				}),
				field("location", { display_name: "Location", value_type: "string" }),
			],
		}),
	});
	await renderComponentGrid();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /^Columns/ }),
	);

	// Assert
	const required = await screen.findByRole("group", { name: "Required" });
	expect(
		within(required)
			.getAllByRole("menuitemcheckbox")
			.map((item) => item.textContent),
	).toEqual(["Bus"]);
	expect(
		screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent),
	).toEqual(["Bus", "P Nom", "Location"]);
});

test("the column chooser's choice is remembered for the type", async () => {
	// Arrange
	arrange();
	const { unmount } = await renderComponentGrid();
	await screen.findByTestId(gridTestId.headerCell("location"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
	await userEvent.click(
		await screen.findByRole("menuitemcheckbox", { name: "Location" }),
	);
	await userEvent.keyboard("{Escape}");
	unmount();
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.headerCell("p_nom"));
	expect(
		screen.queryByTestId(gridTestId.headerCell("location")),
	).not.toBeInTheDocument();
	expect(screen.getByTestId(gridTestId.headerCell("bus"))).toBeVisible();
});

describe("column choice", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	async function hideLocation() {
		await screen.findByTestId(gridTestId.headerCell("location"));
		await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
		await userEvent.click(
			await screen.findByRole("menuitemcheckbox", { name: "Location" }),
		);
		await userEvent.keyboard("{Escape}");
	}

	async function showType(router: AnyRouter, type: string) {
		await act(() =>
			router.navigate({
				to: "/projects/$project/networks/$name/components/$type",
				params: { project: "Iberia 2035", name: "iberia-base", type },
			}),
		);
	}

	test("default columns forgets the stored choice", async () => {
		// Arrange
		arrange();
		const { unmount } = await renderComponentGrid();
		await hideLocation();

		// Act
		await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Default columns" }),
		);
		await userEvent.keyboard("{Escape}");
		unmount();
		await renderComponentGrid();

		// Assert
		expect(
			await screen.findByTestId(gridTestId.headerCell("location")),
		).toBeVisible();
		expect(screen.getByRole("button", { name: "Columns 6 / 7" })).toBeVisible();
	});

	test("storage that refuses the choice leaves the default columns, and the choice still applies", async () => {
		// Arrange
		arrange();
		const { getItem, setItem } = Storage.prototype;
		const columnsKey = (key: string) => key.startsWith("composer.columns.");
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
			this: Storage,
			key,
		) {
			if (columnsKey(key)) {
				throw new DOMException("Blocked", "SecurityError");
			}
			return getItem.call(this, key);
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
			this: Storage,
			key,
			value,
		) {
			if (columnsKey(key)) {
				throw new DOMException("Full", "QuotaExceededError");
			}
			setItem.call(this, key, value);
		});
		await renderComponentGrid();
		expect(
			await screen.findByRole("button", { name: "Columns 6 / 7" }),
		).toBeVisible();

		// Act
		await hideLocation();

		// Assert
		expect(
			screen.queryByTestId(gridTestId.headerCell("location")),
		).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Columns 5 / 7" })).toBeVisible();
	});

	test.each([
		["is not JSON", "{"],
		["is not a list", '"location"'],
	])(
		"a stored choice that %s leaves the default columns",
		async (_, stored) => {
			// Arrange
			arrange();
			localStorage.setItem("composer.columns.PyPSA/generators", stored);

			// Act
			await renderComponentGrid();

			// Assert
			expect(
				await screen.findByRole("button", { name: "Columns 6 / 7" }),
			).toBeVisible();
			expect(
				screen.getByTestId(gridTestId.headerCell("location")),
			).toBeVisible();
		},
	);

	test("a choice for one type does not apply to another", async () => {
		// Arrange
		arrange({ others: [{ description: LINK, rows: LINKS }] });
		const { router } = await renderComponentGrid();
		await hideLocation();

		// Act
		await showType(router, "links");

		// Assert
		expect(
			await screen.findByTestId(gridTestId.headerCell("bus0")),
		).toBeVisible();
		expect(screen.getByRole("button", { name: "Columns 3 / 3" })).toBeVisible();
	});

	test("a type with a stored choice keeps its columns when the page re-renders", async () => {
		// Arrange
		arrange({ others: [{ description: LINK, rows: LINKS }] });
		localStorage.setItem(
			"composer.columns.PyPSA/links",
			JSON.stringify(["bus1"]),
		);
		const { router, queryClient } = await renderComponentGrid();
		await screen.findByTestId(gridTestId.rowNode("ES1-solar"));
		await showType(router, "links");
		const before = await within(
			await screen.findByTestId(gridTestId.cell("chp", "bus1")),
		).findByRole("link", { name: "ES1" });
		server.use(
			getGetNetworkSeriesIndexMockHandler({
				version_id: "v-2",
				series: SOLAR_SERIES,
			}),
		);

		// Act
		await act(async () => {
			await queryClient.refetchQueries({
				queryKey: getGetNetworkSeriesIndexQueryKey(
					"Iberia 2035",
					"iberia-base",
				),
			});
			// The query notifies its observers on a timer, after the refetch settles.
			await delay(0);
		});

		// Assert
		expect(within(cell("chp", "bus1")).getByRole("link", { name: "ES1" })).toBe(
			before,
		);
	});
});

test("the row filter starts empty on another type", async () => {
	// Arrange
	arrange({ others: [{ description: LINK, rows: LINKS }] });
	const { router } = await renderComponentGrid();
	await userEvent.type(await screen.findByLabelText("Filter rows…"), "solar");

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project: "Iberia 2035", name: "iberia-base", type: "links" },
		}),
	);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("chp")),
	).toBeInTheDocument();
	expect(screen.getByLabelText("Filter rows…")).toHaveValue("");
});

test("every column can be sorted and filtered", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.headerCell("p_nom"));
	for (const column of [
		"name",
		"bus",
		"p_nom",
		"marginal_cost",
		"location",
		"capital_cost",
	]) {
		expect(
			screen.getByTestId(gridTestId.headerFilterButton(column)),
		).toBeInTheDocument();
	}
	await userEvent.click(
		await within(screen.getByTestId(gridTestId.headerCell("p_nom"))).findByText(
			"P Nom",
		),
	);
	expect(
		screen
			.getByTestId(gridTestId.rowNode("ES1-ccgt"))
			.getAttribute("row-index"),
	).toBe("0");
});

test("a type larger than one page is read whole, every page at the first page's version", async () => {
	// Arrange
	arrange();
	const requests: URLSearchParams[] = [];
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/generators",
			({ request }) => {
				const params = new URL(request.url).searchParams;
				requests.push(params);
				const offset = Number(params.get("offset"));
				return HttpResponse.json(
					componentPage(
						[component("Generator", `G-${offset}`, { bus: "ES1" })],
						{ total: 401, offset, versionId: "v-9" },
					),
				);
			},
		),
	);

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("G-400")),
	).toBeInTheDocument();
	expect(screen.getByTestId(gridTestId.rowNode("G-0"))).toBeInTheDocument();
	expect(screen.getByTestId(gridTestId.rowNode("G-200"))).toBeInTheDocument();
	expect(requests.map((params) => params.get("offset")).sort()).toEqual([
		"0",
		"200",
		"400",
	]);
	expect(requests.map((params) => params.get("limit"))).toEqual([
		"200",
		"200",
		"200",
	]);
	expect(
		requests
			.filter((params) => params.get("offset") !== "0")
			.map((params) => params.get("version")),
	).toEqual(["v-9", "v-9"]);
});

test("a port-family member a row sets gets a column of its own", async () => {
	// Arrange
	arrange({
		description: LINK,
		rows: [
			component("Link", "chp", { bus0: "gas", bus1: "ES1", bus2: "heat" }),
		],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	const header = await screen.findByTestId(gridTestId.headerCell("bus2"));
	expect(await within(header).findByText("Bus2")).toBeInTheDocument();
	expect(
		within(cell("chp", "bus2")).getByRole("link", { name: "heat" }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/components/buses",
	);
});

test("a port-family member takes no rank from its base, so one a row leaves empty has no column", async () => {
	// Arrange
	arrange({
		description: {
			...LINK,
			fields: LINK.fields.map((described, index) => ({
				...described,
				default_rank: index + 1,
			})),
		},
		rows: [component("Link", "chp", { bus0: "gas", bus1: "ES1", bus2: null })],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	await screen.findByTestId(gridTestId.headerCell("bus1"));
	expect(
		screen.queryByTestId(gridTestId.headerCell("bus2")),
	).not.toBeInTheDocument();
});

test("port-family members follow their base in port order", async () => {
	// Arrange
	arrange({
		description: LINK,
		rows: [
			component("Link", "chp", {
				bus0: "gas",
				bus1: "ES1",
				bus10: "steam",
				bus2: "heat",
				bus3: "co2",
			}),
		],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	await screen.findByTestId(gridTestId.headerCell("bus10"));
	const order = ["bus0", "bus1", "bus2", "bus3", "bus10"].map((column) =>
		Number(
			screen
				.getByTestId(gridTestId.headerCell(column))
				.getAttribute("aria-colindex"),
		),
	);
	expect(order).toEqual([...order].sort((a, b) => a - b));
});

function portLink(family: string) {
	return componentTypeDescription("Link", "links", {
		fields: [
			field(`${family}1`, {
				display_name: "Port1",
				value_type: "string",
				references: fieldReference("Bus"),
			}),
		],
		port_families: [
			portFamily(family, `${family}1`, { references: fieldReference("Bus") }),
		],
	});
}

test("a port family's name is matched literally, not as a pattern", async () => {
	// Arrange
	arrange({
		description: portLink("port."),
		rows: [component("Link", "chp", { "port.2": "heat", portx2: "co2" })],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	expect(
		await screen.findByTestId(gridTestId.headerCell("port.2")),
	).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.headerCell("portx2")),
	).not.toBeInTheDocument();
});

test("a port family whose name holds a bracket still gives its members columns", async () => {
	// Arrange
	arrange({
		description: portLink("port("),
		rows: [component("Link", "chp", { "port(2": "heat" })],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	expect(
		await screen.findByTestId(gridTestId.headerCell("port(2")),
	).toBeInTheDocument();
});

// Calliope's family shape: the base is the family's own field, and a member names
// its dimensions in brackets. The pattern is the one tz_ps_calliope publishes.
const BRACKETED = componentTypeDescription("Link", "links", {
	fields: [field("cost_flow_cap", { display_name: "Cost of flow capacity." })],
	port_families: [
		portFamily("cost_flow_cap", "cost_flow_cap", {
			pattern: String.raw`^cost_flow_cap\[[^\[\]]+\](?![\s\S])`,
		}),
	],
});

test("a bracketed member a row sets gets a column of its own", async () => {
	// Arrange
	arrange({
		description: BRACKETED,
		rows: [
			component("Link", "ccgt", {
				cost_flow_cap: 5,
				"cost_flow_cap[costs=monetary]": 750,
				"cost_flow_cap[a][b]": 1,
				cost_flow_capx: 2,
			}),
		],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	const header = await screen.findByTestId(
		gridTestId.headerCell("cost_flow_cap[costs=monetary]"),
	);
	expect(
		within(header).getByText("Cost of flow capacity. [costs=monetary]"),
	).toBeInTheDocument();
	expect(cell("ccgt", "cost_flow_cap[costs=monetary]")).toHaveTextContent(
		"750",
	);
	expect(
		screen.queryByTestId(gridTestId.headerCell("cost_flow_cap[a][b]")),
	).not.toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.headerCell("cost_flow_capx")),
	).not.toBeInTheDocument();
});

test("a bracketed member only a series holds is offered in the column chooser", async () => {
	// Arrange
	arrange({
		description: BRACKETED,
		rows: [component("Link", "ccgt", { cost_flow_cap: 5 })],
		series: { links: { "cost_flow_cap[costs=monetary]": { ccgt: 8760 } } },
	});
	await renderComponentGrid("links");
	await screen.findByTestId(gridTestId.headerCell("cost_flow_cap"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));

	// Assert
	await screen.findByRole("menuitemcheckbox", {
		name: "Cost of flow capacity.",
	});
	expect(
		screen.getByRole("menuitemcheckbox", {
			name: "Cost of flow capacity. [costs=monetary]",
		}),
	).toBeVisible();
});

test("bracketed members follow their base in name order", async () => {
	// Arrange
	arrange({
		description: BRACKETED,
		rows: [
			component("Link", "ccgt", {
				"cost_flow_cap[costs=monetary]": 750,
				cost_flow_cap: 5,
				"cost_flow_cap[carriers=power,costs=monetary]": 700,
				"cost_flow_cap[costs=emissions]": 0.4,
			}),
		],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	await screen.findByTestId(
		gridTestId.headerCell("cost_flow_cap[costs=monetary]"),
	);
	const order = [
		"cost_flow_cap",
		"cost_flow_cap[carriers=power,costs=monetary]",
		"cost_flow_cap[costs=emissions]",
		"cost_flow_cap[costs=monetary]",
	].map((column) =>
		Number(
			screen
				.getByTestId(gridTestId.headerCell(column))
				.getAttribute("aria-colindex"),
		),
	);
	expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("the published pattern, not the port number, decides a member", async () => {
	// Arrange
	arrange({
		description: componentTypeDescription("Link", "links", {
			fields: LINK.fields,
			port_families: [
				portFamily("bus", "bus1", {
					pattern: String.raw`^bus[23](?![\s\S])`,
					references: fieldReference("Bus"),
				}),
			],
		}),
		rows: [
			component("Link", "chp", {
				bus0: "gas",
				bus1: "ES1",
				bus2: "heat",
				bus4: "co2",
			}),
		],
		series: {},
	});

	// Act
	await renderComponentGrid("links");

	// Assert
	expect(
		await screen.findByTestId(gridTestId.headerCell("bus2")),
	).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.headerCell("bus4")),
	).not.toBeInTheDocument();
});

test("a type of many pages is read a few pages at a time", async () => {
	// Arrange
	arrange();
	let inFlight = 0;
	let mostInFlight = 0;
	const offsets: number[] = [];
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/generators",
			async ({ request }) => {
				const offset = Number(new URL(request.url).searchParams.get("offset"));
				offsets.push(offset);
				inFlight += 1;
				mostInFlight = Math.max(mostInFlight, inFlight);
				await delay(5);
				inFlight -= 1;
				return HttpResponse.json(
					componentPage(
						[component("Generator", `G-${offset}`, { bus: "ES1" })],
						{ total: 4001, offset, versionId: "v-9" },
					),
				);
			},
		),
	);

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("G-4000")),
	).toBeInTheDocument();
	expect(offsets).toHaveLength(21);
	expect(mostInFlight).toBeLessThanOrEqual(8);
});

test("a slow page does not hold back the pages after it", async () => {
	// Arrange
	arrange();
	let inFlight = 0;
	let mostInFlight = 0;
	const requestedWhileSlow: number[] = [];
	let slowPending = false;
	let lastRequested: () => void = () => {};
	const lastPage = new Promise<void>((resolve) => {
		lastRequested = resolve;
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/generators",
			async ({ request }) => {
				const offset = Number(new URL(request.url).searchParams.get("offset"));
				if (slowPending) requestedWhileSlow.push(offset);
				if (offset === 4000) lastRequested();
				inFlight += 1;
				mostInFlight = Math.max(mostInFlight, inFlight);
				if (offset === 200) {
					slowPending = true;
					await Promise.race([lastPage, delay(300)]);
					slowPending = false;
				} else {
					await delay(5);
				}
				inFlight -= 1;
				return HttpResponse.json(
					componentPage(
						[component("Generator", `G-${offset}`, { bus: "ES1" })],
						{ total: 4001, offset, versionId: "v-9" },
					),
				);
			},
		),
	);

	// Act
	await renderComponentGrid();

	// Assert
	const rowIndex = async (name: string) =>
		(await screen.findByTestId(gridTestId.rowNode(name))).getAttribute(
			"row-index",
		);
	expect(await rowIndex("G-4000")).toBe("20");
	expect(await rowIndex("G-0")).toBe("0");
	expect(requestedWhileSlow).toContain(4000);
	expect(mostInFlight).toBeLessThanOrEqual(8);
});

test("a value that rounds to zero shows no sign, and a negative one keeps it", async () => {
	// Arrange
	arrange({
		rows: [
			component("Generator", "ES1-solar", { bus: "ES1", p_nom: -1e-9 }),
			component("Generator", "ES1-ccgt", { bus: "ES1", p_nom: -5 }),
		],
	});

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("ES1-solar", "p_nom")),
	).toHaveTextContent(/^0$/);
	expect(cell("ES1-ccgt", "p_nom")).toHaveTextContent(/^-5$/);
});

test("a type with no components still shows its grid and toolbar, counting none", async () => {
	// Arrange
	arrange({ rows: [] });

	// Act
	await renderComponentGrid();

	// Assert
	const main = within(screen.getByRole("main"));
	expect(await main.findByLabelText("Filter rows…")).toBeInTheDocument();
	expect(main.getByText(/^0 components/)).toBeInTheDocument();
	expect(main.getByRole("button", { name: "Add generator" })).toBeVisible();
	expect(screen.queryByText("No generators yet.")).not.toBeInTheDocument();
});

test("Add sits after Export in the grid's toolbar, and the bar holds the network's Run and actions", async () => {
	// Arrange
	arrange();
	server.use(getListRunsMockHandler(runPage([])));

	// Act
	await renderComponentGrid();

	// Assert
	const main = within(screen.getByRole("main"));
	const exported = await main.findByRole("button", { name: "Export" });
	const add = main.getByRole("button", { name: "Add generator" });
	expect(
		exported.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	const banner = within(screen.getByRole("banner"));
	expect(
		banner.queryByRole("button", { name: "Add generator" }),
	).not.toBeInTheDocument();
	expect(
		await banner.findByRole("button", { name: "Network actions" }),
	).toBeInTheDocument();
	expect(banner.getByRole("button", { name: /^Run/ })).toBeInTheDocument();
	expect(await banner.findByRole("link", { name: "PyPSA" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA",
	);
	expect(await banner.findByText("Not run yet")).toBeInTheDocument();
});

test("a type the framework does not declare renders the not-found state naming it", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			problemResponse(
				404,
				"component-type-not-found",
				"no component type 'widgets'",
			),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/widgets",
	});

	// Assert
	expect(
		await screen.findByText("Component type not found"),
	).toBeInTheDocument();
	expect(
		screen.getByText("widgets", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});

test("a type the framework's own read does not find renders the not-found state naming it", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/frameworks/:framework/component-types/:type", () =>
			problemResponse(
				404,
				"component-type-not-found",
				"no component type 'widgets'",
			),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/widgets",
	});

	// Assert
	expect(
		await screen.findByText("Component type not found"),
	).toBeInTheDocument();
	expect(
		screen.getByText("widgets", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});
