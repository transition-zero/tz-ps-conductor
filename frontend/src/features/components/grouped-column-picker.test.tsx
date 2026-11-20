import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { afterEach, describe, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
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
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", {
			display_name: "Bus",
			value_type: "string",
			required: true,
			references: fieldReference("Bus"),
			group: "basics",
			default_rank: 3,
		}),
		field("carrier", {
			display_name: "Carrier",
			value_type: "string",
			group: "basics",
		}),
		field("p_nom", {
			display_name: "P Nom",
			default: 0,
			group: "capacity",
			default_rank: 2,
		}),
		field("marginal_cost", {
			display_name: "Marginal Cost",
			default: 0,
			group: "costs",
		}),
		field("capital_cost", {
			display_name: "Capex",
			default: 0,
			group: "costs",
			default_rank: 1,
		}),
		field("ramp_limit_up", {
			display_name: "Ramp Limit Up",
			default: "NaN",
			group: "operation",
		}),
		field("committable", {
			display_name: "Committable",
			value_type: "bool",
			default: false,
			group: "unit_commitment",
		}),
		field("min_up_time", {
			display_name: "Min Up Time",
			value_type: "int",
			default: 0,
			group: "unit_commitment",
		}),
		field("start_up_cost", {
			display_name: "Start Up Cost",
			default: 0,
			group: "unit_commitment",
		}),
	],
});

const GENERATORS = [
	component("Generator", "ES1-ccgt", { bus: "ES1", p_nom: 3450 }),
];

function arrange(
	description: ComponentTypeDescription = GENERATOR,
	rows: ComponentBody[] = GENERATORS,
) {
	const iberia = network("Iberia 2035", "iberia-base", {
		component_counts: { [description.url_token]: rows.length },
	});
	server.use(
		getGetFrameworkMeasuresMockHandler({ measures: [], built_ins: [] }),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary(description.component_type, description.url_token),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(description),
		getListComponentsMockHandler(componentPage(rows)),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-1", series: {} }),
	);
}

async function openPicker() {
	await userEvent.click(
		await screen.findByRole("button", { name: /^Columns/ }),
	);
	return await screen.findByRole("dialog", { name: "Columns" });
}

const shownHeader = (name: string) =>
	screen.queryByTestId(gridTestId.headerCell(name));

afterEach(() => {
	localStorage.clear();
});

describe("the grouped column picker", () => {
	test("lists the fields in a section per group, in column order, each with its shown count", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		const picker = await openPicker();

		// Assert
		const sections = within(picker).getAllByRole("group");
		expect(
			sections.map((section) => section.getAttribute("aria-label")),
		).toEqual(["Basics", "Capacity", "Costs", "Operation", "Unit commitment"]);
		const basics = within(
			within(picker).getByRole("group", { name: "Basics" }),
		);
		const unit = within(
			within(picker).getByRole("group", { name: "Unit commitment" }),
		);
		expect(
			basics
				.getAllByRole("checkbox")
				.map((box) => box.getAttribute("aria-label")),
		).toEqual([
			"Show all Basics columns",
			"Show Bus (required)",
			"Show Carrier",
		]);
		expect(basics.getByText("1 of 2")).toBeVisible();
		expect(
			within(within(picker).getByRole("group", { name: "Costs" }))
				.getAllByRole("checkbox", { name: /^Show (?!all)/ })
				.map((box) => box.getAttribute("aria-label")),
		).toEqual(["Show Marginal Cost", "Show Capex"]);
		expect(unit.getByText("0 of 3")).toBeVisible();
	});

	test("shows the field's key beside its label", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		const picker = await openPicker();

		// Assert
		expect(within(picker).getByText("marginal_cost")).toBeVisible();
	});

	test("a section hides a group the type has no field for", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		const picker = await openPicker();

		// Assert
		expect(
			within(picker).queryByRole("group", { name: "Storage" }),
		).not.toBeInTheDocument();
	});

	test("searching narrows every section by label or key, and drops a section left empty", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const picker = await openPicker();

		// Act
		await userEvent.type(
			within(picker).getByRole("searchbox", { name: "Search columns" }),
			"up",
		);

		// Assert
		expect(
			within(picker)
				.getAllByRole("group")
				.map((section) => section.getAttribute("aria-label")),
		).toEqual(["Operation", "Unit commitment"]);
		expect(
			within(picker)
				.getAllByRole("checkbox", { name: /^Show (?!all)/ })
				.map((box) => box.getAttribute("aria-label")),
		).toEqual(["Show Ramp Limit Up", "Show Min Up Time", "Show Start Up Cost"]);
	});

	test("a search that matches nothing says so", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const picker = await openPicker();

		// Act
		await userEvent.type(
			within(picker).getByRole("searchbox", { name: "Search columns" }),
			"zzz",
		);

		// Assert
		expect(within(picker).getByText("No column matches “zzz”.")).toBeVisible();
	});

	test("a section's show all box shows the section's columns, tri-state while only some are shown", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const picker = await openPicker();
		const showAll = () =>
			within(picker).getByRole("checkbox", {
				name: "Show all Unit commitment columns",
			});
		expect(showAll()).not.toBeChecked();

		// Act
		await userEvent.click(
			within(picker).getByRole("checkbox", { name: "Show Min Up Time" }),
		);

		// Assert
		expect(showAll()).toHaveAttribute("aria-checked", "mixed");
		expect(within(picker).getByText("1 of 3")).toBeVisible();

		// Act
		await userEvent.click(showAll());

		// Assert
		expect(showAll()).toBeChecked();
		for (const name of ["committable", "min_up_time", "start_up_cost"]) {
			expect(
				await screen.findByTestId(gridTestId.headerCell(name)),
			).toBeVisible();
		}
		expect(shownHeader("ramp_limit_up")).not.toBeInTheDocument();

		// Act
		await userEvent.click(showAll());

		// Assert
		for (const name of ["committable", "min_up_time", "start_up_cost"]) {
			expect(shownHeader(name)).not.toBeInTheDocument();
		}
		expect(screen.getByTestId(gridTestId.headerCell("bus"))).toBeVisible();
	});

	test("show all under a search shows only what the search lists", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const picker = await openPicker();
		await userEvent.type(
			within(picker).getByRole("searchbox", { name: "Search columns" }),
			"cost",
		);

		// Act
		await userEvent.click(
			within(picker).getByRole("checkbox", {
				name: "Show all Unit commitment columns",
			}),
		);

		// Assert
		expect(
			await screen.findByTestId(gridTestId.headerCell("start_up_cost")),
		).toBeVisible();
		expect(shownHeader("min_up_time")).not.toBeInTheDocument();
		expect(shownHeader("committable")).not.toBeInTheDocument();
	});

	test("a required field is pinned: its box is checked and disabled, and hiding its section keeps it", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const picker = await openPicker();

		// Act
		await userEvent.click(
			within(picker).getByRole("checkbox", { name: "Show all Basics columns" }),
		);
		await userEvent.click(
			within(picker).getByRole("checkbox", { name: "Show all Basics columns" }),
		);

		// Assert
		const bus = within(picker).getByRole("checkbox", {
			name: "Show Bus (required)",
		});
		expect(bus).toBeChecked();
		expect(bus).toHaveAttribute("aria-disabled", "true");
		expect(
			within(picker).getByRole("checkbox", { name: "Show Carrier" }),
		).not.toBeChecked();
		expect(screen.getByTestId(gridTestId.headerCell("bus"))).toBeVisible();
	});

	test("a stored choice that leaves out a required field still shows it", async () => {
		// Arrange
		localStorage.setItem(
			"conductor.columns.PyPSA/generators",
			JSON.stringify(["p_nom"]),
		);
		arrange();

		// Act
		await renderComponentGrid();

		// Assert
		expect(
			await screen.findByTestId(gridTestId.headerCell("p_nom")),
		).toBeVisible();
		expect(screen.getByTestId(gridTestId.headerCell("bus"))).toBeVisible();
		expect(
			screen.getByRole("button", { name: "Columns 3 / 10" }),
		).toBeVisible();
	});

	test("the choice is remembered for the type", async () => {
		// Arrange
		arrange();
		const { unmount } = await renderComponentGrid();
		const picker = await openPicker();

		// Act
		await userEvent.click(
			within(picker).getByRole("checkbox", { name: "Show Carrier" }),
		);
		await userEvent.keyboard("{Escape}");
		unmount();
		await renderComponentGrid();

		// Assert
		expect(
			await screen.findByTestId(gridTestId.headerCell("carrier")),
		).toBeVisible();
	});

	test("the Essentials preset shows the required and ranked fields, All shows every field", async () => {
		// Arrange
		arrange(GENERATOR, [
			component("Generator", "ES1-ccgt", { bus: "ES1", marginal_cost: 61 }),
		]);
		await renderComponentGrid();
		const picker = await openPicker();

		// Act
		await userEvent.click(
			within(picker).getByRole("button", { name: "Essentials" }),
		);

		// Assert
		expect(
			await screen.findByRole("button", { name: "Columns 4 / 10" }),
		).toBeVisible();
		expect(shownHeader("marginal_cost")).not.toBeInTheDocument();
		expect(screen.getByTestId(gridTestId.headerCell("p_nom"))).toBeVisible();

		// Act
		await userEvent.click(within(picker).getByRole("button", { name: "All" }));

		// Assert
		expect(
			await screen.findByRole("button", { name: "Columns 10 / 10" }),
		).toBeVisible();
	});

	test("a field with no group is listed in a last section", async () => {
		// Arrange
		arrange(
			componentTypeDescription("Generator", "generators", {
				fields: [
					field("bus", {
						display_name: "Bus",
						group: "basics",
						required: true,
					}),
					field("spare", { display_name: "Spare", group: null }),
				],
			}),
		);
		await renderComponentGrid();

		// Act
		const picker = await openPicker();

		// Assert
		expect(
			within(picker)
				.getAllByRole("group")
				.map((section) => section.getAttribute("aria-label")),
		).toEqual(["Basics", "Other"]);
	});

	test("lists the sections a Calliope type uses, with no empty one", async () => {
		// Arrange
		arrange(
			componentTypeDescription("Tech", "techs", {
				fields: [
					field("base_tech", {
						display_name: "Base tech",
						group: "basics",
						required: true,
					}),
					field("flow_cap_max", {
						display_name: "Maximum flow capacity",
						group: "capacity",
					}),
					field("cost_flow_cap", {
						display_name: "Cost of flow capacity",
						group: "costs",
					}),
					field("export_max", {
						display_name: "Export max",
						group: "model_settings",
					}),
					field("spores_score", {
						display_name: "SPORES score",
						group: "spores",
					}),
				],
			}),
			[component("Tech", "ccgt", { base_tech: "supply" })],
		);
		await renderComponentGrid("techs");

		// Act
		const picker = await openPicker();

		// Assert
		expect(
			within(picker)
				.getAllByRole("group")
				.map((section) => section.getAttribute("aria-label")),
		).toEqual(["Basics", "Capacity", "Costs", "Model settings", "SPORES"]);
	});

	test("Reset column widths restores a dragged column", async () => {
		// Arrange
		arrange();
		const { container } = await renderComponentGrid();
		const header = await screen.findByTestId(gridTestId.headerCell("p_nom"));
		const initial = header.style.width;
		const handle = container.querySelector(
			'[col-id="p_nom"] .ag-header-cell-resize',
		);
		await userEvent.pointer([
			{
				keys: "[MouseLeft>]",
				target: handle as Element,
				coords: { clientX: 300 },
			},
			{ coords: { clientX: 450 } },
			{ keys: "[/MouseLeft]", coords: { clientX: 450 } },
		]);
		expect(header.style.width).not.toBe(initial);
		const picker = await openPicker();

		// Act
		await userEvent.click(
			within(picker).getByRole("button", { name: "Reset column widths" }),
		);

		// Assert
		await waitFor(() => expect(header.style.width).toBe(initial));
	});
});
