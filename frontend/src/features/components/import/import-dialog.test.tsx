import { File as NodeFile } from "node:buffer";
import { fireEvent } from "@testing-library/react";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { NetworkSeriesIndexSeries } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndexSeries";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import { storeDraft, storedDraft } from "#/test/draft";
import { drop, fakeFile } from "#/test/drop";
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
} from "#/test/fixtures";
import { refuseIndexedDbWrites } from "#/test/indexed-db";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { LABELS } from "#/test/series";
import { server } from "#/test/server";
import { writeDraft } from "../draft/store";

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
		field("p", { display_name: "P", unit: "MW", is_output: true }),
	],
});

const GENERATORS = [
	component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
	component("Generator", "ES1-ccgt", {
		bus: "ES1",
		p_nom: 3450,
		marginal_cost: 61,
	}),
];

const LINK = componentTypeDescription("Link", "links", {
	fields: [
		field("bus0", { display_name: "Bus0", value_type: "string" }),
		field("bus1", { display_name: "Bus1", value_type: "string" }),
	],
	port_families: [portFamily("bus", "bus1")],
});

const SOLAR_SERIES: NetworkSeriesIndexSeries = {
	generators: { p_max_pu: { "ES1-solar": 8760 } },
};

const BUSES = [component("Bus", "ES1"), component("Bus", "ES2")];

function arrange({
	description = GENERATOR,
	rows = GENERATORS,
	buses = BUSES,
	timesteps = LABELS,
}: {
	description?: ComponentTypeDescription;
	rows?: ComponentBody[];
	buses?: ComponentBody[];
	timesteps?: string[];
} = {}) {
	const iberia = network("Iberia 2035", "iberia-base", {
		component_counts: { [description.url_token]: rows.length },
		timesteps,
	});
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Carrier", "carriers"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Link", "links"),
				componentTypeSummary("Process", "processes"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(description),
		getListComponentsMockHandler(({ params }) =>
			componentPage(
				params.type === description.url_token
					? rows
					: params.type === "buses"
						? buses
						: [],
			),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-1",
			series: SOLAR_SERIES,
		}),
	);
}

function textFile(name: string, text: string): File {
	return new NodeFile([text], name) as unknown as File;
}

async function openImport(type = "generators") {
	await renderComponentGrid(type);
	const button = await screen.findByRole("button", { name: "Import" });
	await waitFor(() => expect(button).toBeEnabled());
	await userEvent.click(button);
	return screen.findByRole("dialog", { name: /Import/ });
}

async function importFile(file: File, type?: string) {
	const dialog = await openImport(type);
	await userEvent.upload(within(dialog).getByLabelText("File"), file);
	return dialog;
}

async function review(dialog: HTMLElement) {
	return within(await within(dialog).findByRole("table", { name: "Rows" }));
}

function resultOf(table: ReturnType<typeof within>, name: string) {
	return table.getByRole("row", { name: new RegExp(`\\b${name}\\b`) });
}

const entries = () => storedDraft()?.entries;

test("a CSV of three new generators reviews as three new rows, and Apply adds three creates to the draft", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(
		textFile("new.csv", "name,bus,p_nom\nG1,ES1,10\nG2,ES1,20\nG3,ES2,30\n"),
	);
	const table = await review(dialog);
	expect(table.getAllByText("new")).toHaveLength(3);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 3" }));

	// Assert
	expect(entries()).toEqual([
		{
			op: "create",
			type: "generators",
			name: "G1",
			body: { bus: "ES1", p_nom: 10 },
		},
		{
			op: "create",
			type: "generators",
			name: "G2",
			body: { bus: "ES1", p_nom: 20 },
		},
		{
			op: "create",
			type: "generators",
			name: "G3",
			body: { bus: "ES2", p_nom: 30 },
		},
	]);
	expect(
		await screen.findByText("Added 3 generators in your draft."),
	).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	expect(
		await screen.findByTestId(gridTestId.rowNode("G2")),
	).toBeInTheDocument();
});

test("a header in a field's legacy display name still names it, beside a header naming a key", async () => {
	// Arrange
	arrange({
		description: {
			...GENERATOR,
			fields: GENERATOR.fields.map((each) =>
				each.name === "p_nom" ? { ...each, display_name: "Capacity" } : each,
			),
		},
	});
	const dialog = await importFile(
		textFile("old.csv", "name,bus,P Nom [MW]\nG1,ES1,10\n"),
	);
	await review(dialog);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));

	// Assert
	expect(entries()).toEqual([
		{
			op: "create",
			type: "generators",
			name: "G1",
			body: { bus: "ES1", p_nom: 10 },
		},
	]);
});

test("the review shows the values each new or changed row will write", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await importFile(
		textFile(
			"mixed.csv",
			"name,bus,p_nom,marginal_cost\nG1,ES1,10,2.5\nES1-ccgt,,3500,\n",
		),
	);

	// Assert
	const table = await review(dialog);
	expect(resultOf(table, "G1")).toHaveTextContent("bus = ES1");
	expect(resultOf(table, "G1")).toHaveTextContent(/p_nom = 10(?!\d)/);
	expect(resultOf(table, "G1")).toHaveTextContent("marginal_cost = 2.5");
	expect(resultOf(table, "ES1-ccgt")).toHaveTextContent("p_nom = 3500");
	expect(resultOf(table, "ES1-ccgt")).not.toHaveTextContent("bus");
});

test("a row naming a saved component patches only the file's non-empty columns", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(
		textFile("update.csv", "name,p_nom,marginal_cost\nES1-ccgt,3500,\n"),
	);
	expect(
		within(resultOf(await review(dialog), "ES1-ccgt")).getByText("changed"),
	).toBeInTheDocument();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Update 1" }),
	);

	// Assert
	expect(entries()).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 3500 },
			before: { p_nom: 3450 },
		},
	]);
	expect(
		await screen.findByText("Updated 1 generator in your draft."),
	).toBeInTheDocument();
});

test("a row merges into the draft's own edits: a create takes its values, and an update keeps its saved before-values", async () => {
	// Arrange
	storeDraft([
		{ op: "create", type: "generators", name: "G9", body: { bus: "ES1" } },
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { marginal_cost: 70 },
			before: { marginal_cost: 61 },
		},
	]);
	arrange();
	const dialog = await importFile(
		textFile(
			"merge.csv",
			"name,p_nom,marginal_cost\nG9,5,\nES1-ccgt,3500,61\n",
		),
	);
	await review(dialog);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Update 2" }),
	);

	// Assert
	expect(entries()).toEqual([
		{
			op: "create",
			type: "generators",
			name: "G9",
			body: { bus: "ES1", p_nom: 5 },
		},
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 3500 },
			before: { p_nom: 3450 },
		},
	]);
});

test("the draft's edits the file does not name survive the import", async () => {
	// Arrange
	const untouched = [
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { p_nom: 4300 },
			before: { p_nom: 4200 },
		},
		{ op: "create", type: "buses", name: "ES9", body: {} },
		{
			op: "delete",
			type: "buses",
			name: "ES2",
			cascade: false,
			referrers: [],
		},
	];
	storeDraft(untouched);
	arrange();
	const dialog = await importFile(
		textFile("other.csv", "name,p_nom\nES1-ccgt,3500\n"),
	);
	await review(dialog);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Update 1" }),
	);

	// Assert
	expect(entries()).toEqual([
		...untouched,
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { p_nom: 3500 },
			before: { p_nom: 3450 },
		},
	]);
});

test("the review's rows scroll in a region the keyboard reaches", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(textFile("g.csv", "name,bus\nG1,ES1\n"));
	await review(dialog);
	within(dialog).getByRole("radio", { name: "Update existing" }).focus();

	// Act
	await userEvent.tab();

	// Assert
	expect(
		within(dialog).getByRole("region", { name: "Import review" }),
	).toHaveFocus();
});

test("an import goes ahead while the draft is stale", async () => {
	// Arrange
	storeDraft(
		[{ op: "create", type: "generators", name: "G9", body: { bus: "ES1" } }],
		{ baseVersion: "v-old" },
	);
	arrange();
	const dialog = await importFile(textFile("g.csv", "name,bus\nG1,ES1\n"));
	await review(dialog);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));

	// Assert
	expect(storedDraft()).toEqual({
		baseVersion: "v-old",
		entries: [
			{ op: "create", type: "generators", name: "G9", body: { bus: "ES1" } },
			{ op: "create", type: "generators", name: "G1", body: { bus: "ES1" } },
		],
	});
});

test("Skip existing leaves saved components untouched", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(
		textFile("skip.csv", "name,bus,p_nom\nES1-ccgt,ES1,1\nG1,ES1,2\n"),
	);
	await review(dialog);

	// Act
	await userEvent.click(
		within(dialog).getByRole("radio", { name: "Skip existing" }),
	);

	// Assert
	expect(
		within(resultOf(await review(dialog), "ES1-ccgt")).getByText("skipped"),
	).toBeInTheDocument();
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));
	expect(entries()).toEqual([
		{
			op: "create",
			type: "generators",
			name: "G1",
			body: { bus: "ES1", p_nom: 2 },
		},
	]);
});

test("Rename imports an existing name as the next free name", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(
		textFile("rename.csv", "name,bus,p_nom\nES1-ccgt,ES2,1\n"),
	);
	await review(dialog);

	// Act
	await userEvent.click(within(dialog).getByRole("radio", { name: "Rename" }));

	// Assert
	expect(
		within(resultOf(await review(dialog), "ES1-ccgt")).getByText(
			"Imported as ES1-ccgt 2.",
		),
	).toBeInTheDocument();
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));
	expect(entries()).toEqual([
		{
			op: "create",
			type: "generators",
			name: "ES1-ccgt 2",
			body: { bus: "ES2", p_nom: 1 },
		},
	]);
});

test("duplicate names refuse every row that shares the name, and the button counts what it leaves out", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await importFile(
		textFile("dupes.csv", "name,bus\nG1,ES1\nG1,ES2\nG2,ES1\n"),
	);

	// Assert
	const table = await review(dialog);
	expect(table.getAllByText("Rows 2 and 3 share the name G1.")).toHaveLength(2);
	expect(table.getAllByText("refused")).toHaveLength(2);
	await userEvent.click(
		within(dialog).getByRole("button", {
			name: "Add 1, leaving out 2 refused",
		}),
	);
	expect(entries()).toEqual([
		{ op: "create", type: "generators", name: "G2", body: { bus: "ES1" } },
	]);
});

test("a cell that does not read is refused with its row and column, and unknown and output columns are warned about", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await importFile(
		textFile("bad.csv", "name,bus,p_nom,colour,p\nG1,ES1,abc,red,5\n"),
	);

	// Assert
	const table = await review(dialog);
	const row = within(resultOf(table, "G1"));
	expect(row.getByText("2")).toBeInTheDocument();
	expect(row.getByText("p_nom: Enter a number.")).toBeInTheDocument();
	expect(
		within(dialog).getByText("colour matches no field and is ignored."),
	).toBeInTheDocument();
	expect(
		within(dialog).getByText("p is an output and is ignored."),
	).toBeInTheDocument();
	expect(
		within(dialog).getByRole("button", { name: /^Nothing to import/ }),
	).toBeDisabled();
});

test("a cell where the component holds a series is skipped, with a warning", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await importFile(
		textFile("series.csv", "name,p_max_pu,p_nom\nES1-solar,0.5,4300\n"),
	);

	// Assert
	const row = within(resultOf(await review(dialog), "ES1-solar"));
	expect(
		row.getByText("p_max_pu holds a series; left as it is."),
	).toBeInTheDocument();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Update 1" }),
	);
	expect(entries()?.[0]?.patch).toEqual({ p_nom: 4300 });
});

test("a semicolon file reads a decimal comma", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(
		textFile("semi.csv", "name;bus;p_nom\nG1;ES1;1,5\n"),
	);
	await review(dialog);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));

	// Assert
	expect(entries()?.[0]?.body).toEqual({ bus: "ES1", p_nom: 1.5 });
});

test("a bus2 header on links maps to the port family", async () => {
	// Arrange
	arrange({
		description: LINK,
		rows: [component("Link", "chp", { bus0: "gas", bus1: "ES1" })],
	});
	const dialog = await importFile(
		textFile("links.csv", "name,bus2\nchp,heat\n"),
		"links",
	);
	await review(dialog);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Update 1" }),
	);

	// Assert
	expect(entries()?.[0]?.patch).toEqual({ bus2: "heat" });
});

test.each([
	{
		type: "links",
		description: componentTypeDescription("Link", "links", {
			fields: [
				field("bus0", { display_name: "From bus", value_type: "string" }),
				field("bus1", { display_name: "To bus", value_type: "string" }),
			],
			port_families: [portFamily("bus", "bus1")],
		}),
		csv: "name,bus0,Bus1,Bus2\nchp,gas,ES1,heat\n",
		body: { bus0: "gas", bus1: "ES1", bus2: "heat" },
	},
	{
		type: "processes",
		description: componentTypeDescription("Process", "processes", {
			fields: [
				field("bus0", { display_name: "Bus 0", value_type: "string" }),
				field("bus1", { display_name: "Bus 1", value_type: "string" }),
				field("rate1", { display_name: "Transfer rate at bus 1" }),
			],
			port_families: [portFamily("bus", "bus1"), portFamily("rate", "rate1")],
		}),
		csv: "name,bus0,Bus2,Rate2\nelectrolyser,ES1,h2,0.7\n",
		body: { bus0: "ES1", bus2: "h2", rate2: 0.7 },
	},
])(
	"a header in a port's legacy display name still names it on $type",
	async ({ type, description, csv, body }) => {
		// Arrange
		arrange({ description, rows: [] });
		const dialog = await importFile(textFile("old.csv", csv), type);
		await review(dialog);

		// Act
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Add 1" }),
		);

		// Assert
		expect(entries()?.[0]?.body).toEqual(body);
	},
);

test("an old export's header for a dimensioned member still names it", async () => {
	// Arrange
	arrange({
		description: componentTypeDescription("Process", "processes", {
			fields: [
				field("carrier_in", {
					display_name: "Input carrier",
					value_type: "string",
				}),
			],
			port_families: [
				portFamily("carrier_in", "carrier_in", {
					pattern: "^carrier_in\\[[^\\]]+\\](?![\\s\\S])",
				}),
			],
		}),
		rows: [],
	});
	const dialog = await importFile(
		textFile("old.csv", "name,carrier_in [carriers=electricity]\nG1,power\n"),
		"processes",
	);
	await review(dialog);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));

	// Assert
	expect(entries()?.[0]?.body).toEqual({
		"carrier_in[carriers=electricity]": "power",
	});
});

test("a header in a port's legacy display name names it where its base's name ends in no number", async () => {
	// Arrange
	arrange({
		description: componentTypeDescription("Link", "links", {
			fields: [
				field("bus0", { display_name: "From bus", value_type: "string" }),
				field("bus1", { display_name: "To bus", value_type: "string" }),
				field("cyclic_delay", {
					display_name: "Cyclic delay",
					value_type: "bool",
				}),
			],
			port_families: [
				portFamily("bus", "bus1"),
				portFamily("cyclic_delay", "cyclic_delay"),
			],
		}),
		rows: [],
	});
	const dialog = await importFile(
		textFile("old.csv", "name,bus0,bus1,Cyclic Delay 2\nchp,gas,ES1,false\n"),
		"links",
	);
	await review(dialog);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));

	// Assert
	expect(entries()?.[0]?.body).toEqual({
		bus0: "gas",
		bus1: "ES1",
		cyclic_delay2: false,
	});
});

test("a Component Type column of the file's own is ignored, not read as the row's type", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(
		textFile("typed.csv", "name,bus,Component Type\nG1,ES1,thermal\n"),
	);
	await review(dialog);
	expect(
		within(dialog).getByText("Component Type matches no field and is ignored."),
	).toBeInTheDocument();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));

	// Assert
	expect(entries()).toEqual([
		{ op: "create", type: "generators", name: "G1", body: { bus: "ES1" } },
	]);
});

describe("export", () => {
	const downloads = captureDownloads();

	test("an export of the type reads back as all unchanged", async () => {
		// Arrange
		arrange({
			rows: [
				...GENERATORS,
				component("Generator", "ES1-gt", {
					bus: "ES1",
					marginal_cost: 87.65432109,
				}),
			],
		});
		await renderComponentGrid();
		await screen.findByTestId(gridTestId.cell("ES1-solar", "bus"));
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "CSV (all columns)" }),
		);
		await waitFor(() => expect(downloads).toHaveLength(1));
		const text = (await downloads[0]?.text) ?? "";

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Import" }));
		const dialog = await screen.findByRole("dialog", { name: /Import/ });
		await userEvent.upload(
			within(dialog).getByLabelText("File"),
			textFile("generators.csv", text),
		);

		// Assert
		const table = await review(dialog);
		expect(table.getAllByText("unchanged")).toHaveLength(3);
		expect(
			within(dialog).getByRole("button", { name: /^Nothing to import/ }),
		).toBeDisabled();
	});

	test("a text value with spaces at either end reads back unchanged", async () => {
		// Arrange
		arrange({
			description: componentTypeDescription("Generator", "generators", {
				fields: [
					...GENERATOR.fields,
					field("carrier", { value_type: "string", default: "" }),
				],
			}),
			rows: [
				component("Generator", "ES1-gas", { bus: "ES1", carrier: "gas " }),
			],
		});
		await renderComponentGrid();
		await screen.findByTestId(gridTestId.cell("ES1-gas", "bus"));
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "CSV (all columns)" }),
		);
		await waitFor(() => expect(downloads).toHaveLength(1));
		const text = (await downloads[0]?.text) ?? "";
		expect(text).toContain('"gas "');

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Import" }));
		const dialog = await screen.findByRole("dialog", { name: /Import/ });
		await userEvent.upload(
			within(dialog).getByLabelText("File"),
			textFile("generators.csv", text),
		);

		// Assert
		const table = await review(dialog);
		expect(table.getAllByText("unchanged")).toHaveLength(1);
		expect(
			within(dialog).getByRole("button", { name: /^Nothing to import/ }),
		).toBeDisabled();
	});
});

describe("template", () => {
	const downloads = captureDownloads();

	async function downloadTemplate(type?: string) {
		const dialog = await openImport(type);
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Download template" }),
		);
		await waitFor(() => expect(downloads).toHaveLength(1));
		return { dialog, text: (await downloads[0]?.text) ?? "" };
	}

	test("the template holds name and the input fields, by attribute name, in grid order", async () => {
		// Arrange
		arrange({
			description: componentTypeDescription("Link", "links", {
				fields: [
					field("efficiency", { display_name: "Efficiency" }),
					field("bus0", {
						display_name: "Bus0",
						value_type: "string",
						default_rank: 0,
					}),
					field("bus1", {
						display_name: "Bus1",
						value_type: "string",
						default_rank: 1,
					}),
					field("p_nom", {
						display_name: "P Nom",
						unit: "MW",
						default_rank: 2,
					}),
					field("p0", { display_name: "P0", is_output: true, default_rank: 3 }),
				],
				port_families: [portFamily("bus", "bus1")],
			}),
			rows: [
				component("Link", "chp", { bus0: "gas", bus1: "ES1", bus2: "heat" }),
			],
		});

		// Act
		const { text } = await downloadTemplate("links");

		// Assert
		expect(downloads[0]?.fileName).toBe("links-template.csv");
		expect(text).toBe("name,bus0,bus1,p_nom,efficiency\r\n");
	});

	test("a template filled in and imported back plans its rows as new", async () => {
		// Arrange
		arrange();
		const { dialog, text } = await downloadTemplate();
		const headers = text.trimEnd().split(",");
		const filled = (values: Record<string, string>) =>
			headers.map((header) => values[header] ?? "").join(",");
		const file = [
			text.trimEnd(),
			filled({ name: "G1", bus: "ES1", p_nom: "10" }),
			filled({ name: "G2", bus: "ES2", marginal_cost: "5" }),
		].join("\n");

		// Act
		await userEvent.upload(
			within(dialog).getByLabelText("File"),
			textFile("generators-template.csv", file),
		);

		// Assert
		const table = await review(dialog);
		expect(table.getAllByText("new")).toHaveLength(2);
		expect(within(dialog).getByRole("button", { name: "Add 2" })).toBeEnabled();
	});
});

test("Undo import restores the draft as it was before", async () => {
	// Arrange
	const before = [
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { marginal_cost: 70 },
			before: { marginal_cost: 61 },
		},
	];
	storeDraft(before);
	arrange();
	const dialog = await importFile(
		textFile("g.csv", "name,bus,marginal_cost\nG1,ES1,1\nES1-ccgt,,80\n"),
	);
	await review(dialog);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Add 1 and update 1" }),
	);
	await screen.findByText("Added 1 and updated 1 generators in your draft.");

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(await screen.findByRole("button", { name: "Undo import" }));

	// Assert
	expect(entries()).toEqual(before);
});

test("Undo import after a later edit leaves the draft and says why", async () => {
	// Arrange
	arrange();
	const dialog = await importFile(textFile("g.csv", "name,bus\nG1,ES1\n"));
	await review(dialog);
	await userEvent.click(within(dialog).getByRole("button", { name: "Add 1" }));
	await screen.findByText("Added 1 generator in your draft.");
	writeDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-8",
		entries: [
			{ op: "create", type: "generators", name: "G7", body: { bus: "ES1" } },
		],
	});

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(await screen.findByRole("button", { name: "Undo import" }));

	// Assert
	expect(
		await screen.findByText(
			"Your draft changed after the import, so it was not undone.",
		),
	).toBeInTheDocument();
	expect(entries()?.map(({ name }: { name: string }) => name)).toEqual(["G7"]);
});

test("Undo import after a later write that left the draft empty, as the import did, leaves it empty", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-ccgt",
			patch: { marginal_cost: 70 },
			before: { marginal_cost: 61 },
		},
	]);
	arrange();
	const dialog = await importFile(
		textFile("g.csv", "name,marginal_cost\nES1-ccgt,61\n"),
	);
	await review(dialog);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Update 1" }),
	);
	await screen.findByText("Updated 1 generator in your draft.");
	expect(storedDraft()).toBeNull();
	writeDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-8",
		entries: [
			{ op: "create", type: "generators", name: "G7", body: { bus: "ES1" } },
		],
	});
	writeDraft("Iberia 2035", "iberia-base", undefined);

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(await screen.findByRole("button", { name: "Undo import" }));

	// Assert
	expect(
		await screen.findByText(
			"Your draft changed after the import, so it was not undone.",
		),
	).toBeInTheDocument();
	expect(storedDraft()).toBeNull();
});

describe("references", () => {
	const WITH_CARRIER = componentTypeDescription("Generator", "generators", {
		fields: [
			...GENERATOR.fields,
			field("carrier", {
				display_name: "Carrier",
				value_type: "string",
				references: fieldReference("Carrier", { strength: "advisory" }),
			}),
		],
	});

	test("a required reference to a missing bus is refused, and an advisory one warned", async () => {
		// Arrange
		arrange({ description: WITH_CARRIER });

		// Act
		const dialog = await importFile(
			textFile(
				"g.csv",
				"name,bus,carrier\nG1,ES9,wind\nG2,ES2,wind\nG3,ES1,\n",
			),
		);
		const table = await review(dialog);

		// Assert
		expect(
			within(resultOf(table, "G1")).getByText("refused"),
		).toBeInTheDocument();
		expect(
			within(resultOf(table, "G1")).getByText("bus: No bus named ES9."),
		).toBeInTheDocument();
		expect(
			within(resultOf(table, "G2")).getByText(
				"carrier: No carrier named wind — saving will warn, not refuse.",
			),
		).toBeInTheDocument();
		expect(
			within(dialog).getByRole("button", {
				name: "Add 2, leaving out 1 refused",
			}),
		).toBeEnabled();
	});

	test("a bus the draft creates counts as existing, and one it deletes does not", async () => {
		// Arrange
		storeDraft(
			[
				{ op: "create", type: "buses", name: "ES9", body: {} },
				{
					op: "delete",
					type: "buses",
					name: "ES2",
					cascade: false,
					referrers: [],
				},
			],
			{ baseVersion: "iberia-base-v1" },
		);
		arrange();

		// Act
		const dialog = await importFile(
			textFile("g.csv", "name,bus\nG1,ES9\nG2,ES2\n"),
		);
		const table = await review(dialog);

		// Assert
		expect(within(resultOf(table, "G1")).getByText("new")).toBeInTheDocument();
		expect(
			within(resultOf(table, "G2")).getByText("bus: No bus named ES2."),
		).toBeInTheDocument();
	});
});

describe("refused files", () => {
	test("a file over 5 MB is refused before it is read", async () => {
		// Arrange
		arrange();
		const file = textFile("big.csv", "name\nG1\n");
		Object.defineProperty(file, "size", { value: 5_000_001 });

		// Act
		const dialog = await importFile(file);

		// Assert
		expect(
			await within(dialog).findByText(
				"The file is over 5 MB, the most an import takes.",
			),
		).toBeInTheDocument();
		expect(within(dialog).queryByRole("table")).not.toBeInTheDocument();
	});

	test("a file of more than 5,000 rows is refused", async () => {
		// Arrange
		arrange();
		const lines = Array.from({ length: 5001 }, (_, index) => `G${index},ES1`);

		// Act
		const dialog = await importFile(
			textFile("many.csv", `name,bus\n${lines.join("\n")}\n`),
		);

		// Assert
		expect(
			await within(dialog).findByText(
				"The file holds 5,001 components; an import takes at most 5,000.",
			),
		).toBeInTheDocument();
	});

	test("a JSON file is refused", async () => {
		// Arrange
		arrange();
		const dialog = await openImport();

		// Act
		await userEvent
			.setup({ applyAccept: false })
			.upload(
				within(dialog).getByLabelText("File"),
				textFile("model.json", "[]"),
			);

		// Assert
		expect(
			await within(dialog).findByText("Choose a .csv file."),
		).toBeInTheDocument();
	});

	test("a drop of several files is refused", async () => {
		// Arrange
		arrange();
		const dialog = await openImport();
		const files = [
			textFile("a.csv", "name\nA\n"),
			textFile("b.csv", "name\nB\n"),
		];

		// Act
		fireEvent.drop(dialog, { dataTransfer: drop(...files) });

		// Assert
		expect(
			await within(dialog).findByText("Drop one file at a time."),
		).toBeInTheDocument();
	});
});

describe("storage", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("a draft the browser will not store is kept in the tab, with a warning", async () => {
		// Arrange
		arrange();
		const dialog = await importFile(textFile("g.csv", "name,bus\nG1,ES1\n"));
		await review(dialog);
		refuseIndexedDbWrites();

		// Act
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Add 1" }),
		);

		// Assert
		expect(
			await screen.findByText("This browser would not store your draft."),
		).toBeInTheDocument();
		expect(
			await screen.findByTestId(gridTestId.rowNode("G1")),
		).toBeInTheDocument();
	});
});

describe("a drop on the type page", () => {
	async function openPage() {
		await renderComponentGrid();
		const button = await screen.findByRole("button", { name: "Import" });
		await waitFor(() => expect(button).toBeEnabled());
	}

	function overlay() {
		return screen.queryByText(/^Drop .* to import/);
	}

	test("a .csv opens the dialog at its review, and the overlay shows the page's label", async () => {
		// Arrange
		arrange();
		await openPage();
		const dataTransfer = drop(textFile("new.csv", "name,bus\nG1,ES1\n"));

		// Act
		fireEvent.dragEnter(document.body, { dataTransfer });

		// Assert
		expect(overlay()).toHaveTextContent(
			"Drop a .csv file to import generators",
		);

		// Act
		fireEvent.drop(document.body, { dataTransfer });

		// Assert
		const dialog = await screen.findByRole("dialog", {
			name: "Import generators",
		});
		const table = await review(dialog);
		expect(resultOf(table, "G1")).toHaveTextContent("new");
		expect(within(dialog).getByText("new.csv")).toBeVisible();
		expect(overlay()).not.toBeInTheDocument();
	});

	test("a .nc is refused as not a .csv file, and imports nothing", async () => {
		// Arrange
		arrange();
		const sent: string[] = [];
		server.use(
			http.post("*/projects/:project/networks:import", ({ request }) => {
				sent.push(request.url);
				return new HttpResponse(null, { status: 500 });
			}),
		);
		await openPage();

		// Act
		const dataTransfer = drop(fakeFile("example_3.nc"));
		fireEvent.dragEnter(document.body, { dataTransfer });
		fireEvent.drop(document.body, { dataTransfer });

		// Assert
		expect(
			await screen.findByText("Could not import example_3.nc."),
		).toBeInTheDocument();
		expect(screen.getByText("It is not a .csv file.")).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(sent).toEqual([]);
	});

	test("a .csv dropped before the network's series are read is refused, since its plan would miss them", async () => {
		// Arrange
		arrange();
		server.use(
			http.get(
				"*/projects/:project/networks/:name/series\\:index",
				() => new HttpResponse(null, { status: 500 }),
			),
		);
		await renderComponentGrid();
		await screen.findByText(/Could not read the network's series/);
		const dataTransfer = drop(textFile("new.csv", "name,bus\nG1,ES1\n"));

		// Act
		fireEvent.dragEnter(document.body, { dataTransfer });
		fireEvent.drop(document.body, { dataTransfer });

		// Assert
		expect(
			await screen.findByText("Could not import new.csv."),
		).toBeInTheDocument();
		expect(
			screen.getByText("The network's series are not read yet. Try again."),
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	test("a drop of several files opens the dialog refusing them", async () => {
		// Arrange
		arrange();
		await openPage();
		const dataTransfer = drop(
			textFile("a.csv", "name\nA\n"),
			textFile("b.csv", "name\nB\n"),
		);

		// Act
		fireEvent.dragEnter(document.body, { dataTransfer });
		fireEvent.drop(document.body, { dataTransfer });

		// Assert
		const dialog = await screen.findByRole("dialog", {
			name: "Import generators",
		});
		expect(
			await within(dialog).findByText("Drop one file at a time."),
		).toBeInTheDocument();
	});
});

test("the review shows a number as written, without rounding it", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await importFile(
		textFile("small.csv", "name,bus,p_nom\nG1,ES1,0.0000012345\n"),
	);

	// Assert
	const table = await review(dialog);
	expect(resultOf(table, "G1")).toHaveTextContent("p_nom = 0.0000012345");
});
