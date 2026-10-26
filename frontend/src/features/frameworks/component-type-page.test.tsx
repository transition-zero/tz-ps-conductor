import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import { captureDownloads } from "#/test/download";
import {
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	framework,
	portFamily,
} from "#/test/fixtures";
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

const PYPSA_TYPES = componentTypeSummaryPage([
	componentTypeSummary("Bus", "buses"),
	componentTypeSummary("Carrier", "carriers"),
	componentTypeSummary("Generator", "generators"),
	componentTypeSummary("Line", "lines"),
	componentTypeSummary("LineType", "line_types"),
	componentTypeSummary("Link", "links"),
]);

const BUS_REFERENCE: FieldReference = {
	kind: "component",
	component_types: ["Bus"],
	type_from_field: null,
	component_type: null,
	strength: "required",
	also_catalogue: false,
};

function fieldRow(name: string) {
	return within(screen.getByRole("region", { name: "Fields" })).getByTestId(
		gridTestId.rowNode(name),
	);
}

const downloads = captureDownloads();

async function renderType(
	urlToken: string,
	description: ReturnType<typeof componentTypeDescription>,
) {
	server.use(
		getListFrameworkComponentTypesMockHandler(PYPSA_TYPES),
		getGetFrameworkComponentTypeMockHandler(description),
	);
	await renderWithRouter({
		initialLocation: `/frameworks/PyPSA/component-types/${urlToken}`,
	});
	await screen.findByRole("heading", { name: description.component_type });
	const firstRow = description.fields[0] ?? description.port_families[0];
	if (firstRow !== undefined) {
		await screen.findByTestId(gridTestId.rowNode(firstRow.name));
	}
}

test("the Generator page shows each field's facts", async () => {
	// Arrange
	const generator = componentTypeDescription("Generator", "generators", {
		description: "Power generator.",
		fields: [
			field("p_nom", {
				display_name: "Nominal power",
				description: "Nominal power for limits in optimization.",
				unit: "MW",
				default: 0,
				required: false,
			}),
			field("p_max_pu", {
				unit: "per unit",
				default: 1,
				series_support: "optional",
			}),
			field("p", {
				unit: "MW",
				is_output: true,
				required: false,
				series_support: "required",
			}),
			field("marginal_cost", {
				unit: "currency/MWh",
				curve: { x: "p_pu", scaled_by: "p_nom", one_sign: false },
			}),
			field("control", { value_type: "string", default: "PQ" }),
		],
	});

	// Act
	await renderType("generators", generator);

	// Assert
	expect(screen.getByText("Power generator.")).toBeInTheDocument();
	const pNom = fieldRow("p_nom");
	expect(within(pNom).getByText("Nominal power")).toBeInTheDocument();
	expect(
		within(pNom).getByText("Nominal power for limits in optimization."),
	).toBeInTheDocument();
	expect(within(pNom).getByText("float")).toBeInTheDocument();
	expect(within(pNom).getByText("MW")).toBeInTheDocument();
	expect(within(pNom).getByText("0")).toBeInTheDocument();
	expect(within(pNom).getByText("Optional")).toBeInTheDocument();
	expect(
		within(fieldRow("p_max_pu")).getByText("Series optional"),
	).toBeInTheDocument();
	expect(within(fieldRow("p")).getByText("Output")).toBeInTheDocument();
	expect(within(fieldRow("p")).queryByText("Optional")).not.toBeInTheDocument();
	expect(
		within(fieldRow("p")).getByText("Series required"),
	).toBeInTheDocument();
	expect(
		within(fieldRow("marginal_cost")).getByText("Curve over p_pu × p_nom"),
	).toBeInTheDocument();
	expect(within(fieldRow("control")).getByText("PQ")).toBeInTheDocument();
});

test("a required field says so", async () => {
	// Arrange
	const generator = componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", {
				value_type: "string",
				required: true,
				references: BUS_REFERENCE,
			}),
		],
	});

	// Act
	await renderType("generators", generator);

	// Assert
	expect(within(fieldRow("bus")).getByText("Required")).toBeInTheDocument();
});

test("a reference links to its target type", async () => {
	// Arrange
	const line = componentTypeDescription("Line", "lines", {
		fields: [
			field("bus0", { value_type: "string", references: BUS_REFERENCE }),
			field("type", {
				value_type: "string",
				references: {
					...BUS_REFERENCE,
					component_types: ["LineType"],
					also_catalogue: true,
				},
			}),
			field("carrier", {
				value_type: "string",
				references: {
					...BUS_REFERENCE,
					component_types: ["Carrier"],
					strength: "advisory",
				},
			}),
		],
	});

	// Act
	await renderType("lines", line);

	// Assert
	const bus0 = fieldRow("bus0");
	expect(within(bus0).getByRole("link", { name: "Bus" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA/component-types/buses",
	);
	expect(within(bus0).getByText("required")).toBeInTheDocument();
	const type = fieldRow("type");
	expect(within(type).getByRole("link", { name: "LineType" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA/component-types/line_types",
	);
	expect(within(type).getByText("or a standard type")).toBeInTheDocument();
	expect(within(fieldRow("carrier")).getByText("advisory")).toBeInTheDocument();
});

test("a reference whose type another field chooses is text, and an attribute reference links to its type", async () => {
	// Arrange
	const shape = componentTypeDescription("Shape", "shapes", {
		fields: [
			field("idx", {
				value_type: "string",
				references: {
					...BUS_REFERENCE,
					component_types: [],
					type_from_field: "component",
					strength: "advisory",
				},
			}),
			field("carrier_attribute", {
				value_type: "string",
				references: {
					...BUS_REFERENCE,
					kind: "attribute",
					component_types: [],
					component_type: "Carrier",
					strength: null,
				},
			}),
		],
	});

	// Act
	await renderType("shapes", shape);

	// Assert
	const idx = fieldRow("idx");
	expect(
		within(idx).getByText("A component of the type in component"),
	).toBeInTheDocument();
	expect(within(idx).queryByRole("link")).not.toBeInTheDocument();
	const attribute = fieldRow("carrier_attribute");
	expect(
		within(attribute).getByRole("link", { name: "Carrier" }),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/carriers");
	expect(within(attribute).getByText("An attribute of")).toBeInTheDocument();
});

test("the Bus page lists the fields that name it, each linking to their type", async () => {
	// Arrange
	const bus = componentTypeDescription("Bus", "buses", {
		referenced_by: [
			{
				component_type: "Generator",
				field: "bus",
				pattern: null,
			},
			{
				component_type: "Line",
				field: "bus0",
				pattern: null,
			},
		],
	});

	// Act
	await renderType("buses", bus);

	// Assert
	const referrers = screen.getByRole("list", { name: "Referenced by" });
	expect(
		within(referrers).getByRole("link", { name: "Generator.bus" }),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/generators");
	expect(
		within(referrers).getByRole("link", { name: "Line.bus0" }),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/lines");
});

test("each section of the type page is named by its heading", async () => {
	// Arrange
	const link = componentTypeDescription("Link", "links", {
		port_families: [portFamily("bus", "bus1", { references: BUS_REFERENCE })],
		referenced_by: [
			{
				component_type: "Generator",
				field: "bus",
				pattern: null,
			},
		],
	});

	// Act
	await renderType("links", link);

	// Assert
	for (const name of ["Port families", "Referenced by", "Fields"]) {
		const region = screen.getByRole("region", { name });
		expect(
			within(region).getByRole("heading", { level: 2, name }),
		).toBeInTheDocument();
	}
});

test("a type's port families show their base and what they name", async () => {
	// Arrange
	const link = componentTypeDescription("Link", "links", {
		port_families: [
			portFamily("bus", "bus1", { references: BUS_REFERENCE }),
			portFamily("p", "p1", { input: false }),
		],
	});

	// Act
	await renderType("links", link);

	// Assert
	const families = screen.getByRole("region", { name: "Port families" });
	const bus = within(families).getByTestId(gridTestId.rowNode("bus"));
	expect(within(bus).getByText("bus1")).toBeInTheDocument();
	expect(within(bus).getByText("Input")).toBeInTheDocument();
	expect(within(bus).getByRole("link", { name: "Bus" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA/component-types/buses",
	);
	const p = within(families).getByTestId(gridTestId.rowNode("p"));
	expect(within(p).getByText("Output")).toBeInTheDocument();
});

test("shows each family's members in words, not its pattern", async () => {
	// Arrange
	const pattern = "^flow_out\\[[^\\[\\]]+\\](?![\\s\\S])";
	const tech = componentTypeDescription("Tech", "techs", {
		port_families: [
			portFamily("cost_flow_cap", "cost_flow_cap", {
				members: "cost_flow_cap[dimension=label, …]",
			}),
			portFamily("flow_out", "flow_out", {
				input: false,
				pattern,
				members: "flow_out[carriers=…, nodes=…]",
			}),
		],
	});

	// Act
	await renderType("techs", tech);

	// Assert
	const families = screen.getByRole("region", { name: "Port families" });
	expect(
		within(families).getByTestId(gridTestId.headerCell("members")),
	).toHaveTextContent("Members");
	expect(
		within(
			within(families).getByTestId(gridTestId.rowNode("cost_flow_cap")),
		).getByText("cost_flow_cap[dimension=label, …]"),
	).toBeInTheDocument();
	const flowOut = within(families).getByTestId(gridTestId.rowNode("flow_out"));
	expect(
		within(flowOut).getByText("flow_out[carriers=…, nodes=…]"),
	).toBeInTheDocument();
	expect(within(families).queryByText(pattern)).not.toBeInTheDocument();
});

test("the type page links back to its framework and shows its version", async () => {
	// Arrange
	server.use(
		getGetFrameworkMockHandler(framework("PyPSA", { version: "1.3.0" })),
	);
	const generator = componentTypeDescription("Generator", "generators");

	// Act
	await renderType("generators", generator);

	// Assert
	const banner = within(screen.getByRole("banner"));
	expect(banner.getByRole("link", { name: "PyPSA" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA",
	);
	expect(await banner.findByText("1.3.0")).toBeInTheDocument();
});

const GENERATOR_FIELDS = [
	field("p_nom", {
		display_name: "Nominal power",
		description:
			"Nominal power for limits in optimization. Ignored if extendable is set to True, in which case the optimised capacity is used.",
		unit: "MW",
		default: 0,
		required: false,
	}),
	field("p", { unit: "MW", is_output: true, series_support: "required" }),
	field("bus", {
		value_type: "string",
		required: true,
		references: BUS_REFERENCE,
	}),
];

test("a field's description wraps and its row grows to fit", async () => {
	// Act
	await renderType(
		"generators",
		componentTypeDescription("Generator", "generators", {
			fields: GENERATOR_FIELDS,
		}),
	);

	// Assert
	expect(
		within(fieldRow("p_nom")).getByTestId(
			gridTestId.cell("p_nom", "description"),
		),
	).toHaveClass("ag-cell-wrap-text", "ag-cell-auto-height");
});

test("the fields filter on their facts", async () => {
	// Arrange
	await renderType(
		"generators",
		componentTypeDescription("Generator", "generators", {
			fields: GENERATOR_FIELDS,
		}),
	);

	// Act
	act(() => screen.getByRole("textbox", { name: "Filter fields…" }).focus());
	await userEvent.keyboard("output");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("p_nom")),
		).not.toBeInTheDocument(),
	);
	expect(fieldRow("p")).toBeInTheDocument();
});

test("the fields sort by name", async () => {
	// Arrange
	await renderType(
		"generators",
		componentTypeDescription("Generator", "generators", {
			fields: GENERATOR_FIELDS,
		}),
	);

	// Act
	await userEvent.click(
		within(screen.getByTestId(gridTestId.headerCell("name"))).getByText(
			"Field",
		),
	);

	// Assert
	await waitFor(() =>
		expect(
			["bus", "p", "p_nom"].map((name) =>
				fieldRow(name).getAttribute("row-index"),
			),
		).toEqual(["0", "1", "2"]),
	);
});

test("the fields export with their facts and references as text", async () => {
	// Arrange
	await renderType(
		"generators",
		componentTypeDescription("Generator", "generators", {
			fields: GENERATOR_FIELDS,
		}),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "CSV (selected columns)" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("PyPSA-generators-fields.csv");
	const lines = (await downloads[0]?.text)?.split(/\r?\n/);
	expect(lines?.[0]).toBe(
		'"Field","Display name","Description","Value","Unit","Default","Facts","References"',
	);
	expect(lines).toContain(
		'"p","p","","float","MW","","Output, Series required",""',
	);
	expect(lines).toContain(
		'"bus","bus","","string","","","Input, Required","Bus (required)"',
	);
});

test("a component type the framework does not declare renders the not-found state naming it", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(PYPSA_TYPES),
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
		initialLocation: "/frameworks/pypsa/component-types/widgets",
	});

	// Assert
	expect(
		await screen.findByText("Component type not found"),
	).toBeInTheDocument();
	expect(
		screen.getByText("widgets", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});

test("a component type under a framework this deployment lacks renders the framework's not-found state", async () => {
	// Arrange
	const missing = () =>
		problemResponse(404, "framework-not-found", "no framework 'calliope'");
	server.use(
		http.get("*/frameworks/:framework/component-types", missing),
		http.get("*/frameworks/:framework/component-types/:type", missing),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/frameworks/calliope/component-types/buses",
	});

	// Assert
	expect(await screen.findByText("Framework not found")).toBeInTheDocument();
	expect(
		screen.getByText("calliope", {
			selector: "[data-slot=empty-description]",
		}),
	).toBeInTheDocument();
	expect(
		screen.queryByText("Component type not found"),
	).not.toBeInTheDocument();
});
