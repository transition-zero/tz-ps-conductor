import { expect, test } from "vitest";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import {
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
} from "#/test/fixtures";
import { renderWithRouter, screen, within } from "#/test/render";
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
	return screen.getByRole("row", { name: new RegExp(`^${name}\\b`) });
}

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
			{ component_type: "Generator", field: "bus" },
			{ component_type: "Line", field: "bus0" },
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

test("a type's port families show their base and what they name", async () => {
	// Arrange
	const link = componentTypeDescription("Link", "links", {
		port_families: [
			{ name: "bus", base: "bus1", input: true, references: BUS_REFERENCE },
			{ name: "p", base: "p1", input: false, references: null },
		],
	});

	// Act
	await renderType("links", link);

	// Assert
	const families = screen.getByRole("table", { name: "Port families" });
	const bus = within(families).getByRole("row", { name: /^bus\b/ });
	expect(within(bus).getByText("bus1")).toBeInTheDocument();
	expect(within(bus).getByText("Input")).toBeInTheDocument();
	expect(within(bus).getByRole("link", { name: "Bus" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA/component-types/buses",
	);
	const p = within(families).getByRole("row", { name: /^p\b/ });
	expect(within(p).getByText("Output")).toBeInTheDocument();
});

test("the type page links back to its framework", async () => {
	// Arrange
	const generator = componentTypeDescription("Generator", "generators");

	// Act
	await renderType("generators", generator);

	// Assert
	expect(screen.getByRole("link", { name: "PyPSA" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA",
	);
});
