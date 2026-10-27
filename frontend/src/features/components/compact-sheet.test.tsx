import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "#/sdk/generated/registry/registry.msw";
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
	project,
	projectPage,
	version,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", {
				display_name: "Bus",
				value_type: "string",
				required: true,
				references: fieldReference("Bus"),
				description: "The bus the generator feeds.",
			}),
			field("p_nom", {
				display_name: "P Nom",
				unit: "MW",
				default: 0,
				description: "Nominal power.",
			}),
			field("committable", {
				display_name: "Committable",
				value_type: "bool",
				default: false,
				description: "Use unit commitment.",
			}),
			field("marginal_cost", {
				display_name: "Marginal Cost",
				unit: "currency/MWh",
				default: 0,
			}),
		],
	}),
	buses: componentTypeDescription("Bus", "buses"),
};

const IBERIA = network("Iberia 2035", "iberia-base", {
	version_id: "v-8",
	component_counts: { generators: 1, buses: 1 },
});

function arrange() {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetNetworkMockHandler(IBERIA),
		getListNetworksMockHandler(networkPage([IBERIA])),
		getListNetworkVersionsMockHandler({
			items: [version(9, "Edit", { version_id: "v-9" })],
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(DESCRIPTIONS[String(params.type)]),
		),
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				HttpResponse.json(
					componentPage(
						params.type === "buses"
							? [component("Bus", "ES1")]
							: [component("Generator", "ES1-solar", { bus: "ES1" })],
					),
				),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
	);
}

async function openSheet() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Add generator" }),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: "Add generator" }),
	);
	await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
	return sheet;
}

test.each([
	["textbox", "P Nom", "Nominal power."],
	["combobox", "Bus", "The bus the generator feeds."],
	["checkbox", "Committable, default", "Use unit commitment."],
] as const)(
	"a %s's description is its accessible description, shown under its name only while the name is hovered",
	async (role, name, description) => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		const input = sheet.getByRole(role, { name });
		const label = input
			.closest("[data-slot=field]")
			?.querySelector("[data-slot=field-label]") as HTMLElement;
		expect(input).toHaveAccessibleDescription(description);
		expect(sheet.getByText(description)).toHaveClass("sr-only");

		// Act
		await userEvent.hover(label);

		// Assert
		await waitFor(() =>
			expect(sheet.getByText(description)).not.toHaveClass("sr-only"),
		);

		// Act
		await userEvent.unhover(label);

		// Assert
		await waitFor(() =>
			expect(sheet.getByText(description)).toHaveClass("sr-only"),
		);
	},
);

test.each([
	["textbox", "P Nom", "Nominal power."],
	["combobox", "Bus", "The bus the generator feeds."],
	["checkbox", "Committable, default", "Use unit commitment."],
] as const)(
	"a %s's description is shown under its name while it has keyboard focus",
	async (role, name, description) => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		const input = sheet.getByRole(role, { name });
		input.focus();
		await userEvent.tab();
		expect(sheet.getByText(description)).toHaveClass("sr-only");

		// Act
		await userEvent.tab({ shift: true });

		// Assert
		expect(input).toHaveFocus();
		expect(sheet.getByText(description)).not.toHaveClass("sr-only");

		// Act
		await userEvent.tab();

		// Assert
		expect(sheet.getByText(description)).toHaveClass("sr-only");
	},
);

test("a click into a field does not show its description", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await userEvent.click(sheet.getByRole("textbox", { name: "P Nom" }));

	// Assert
	expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveFocus();
	expect(sheet.getByText("Nominal power.")).toHaveClass("sr-only");
});

test("a required bool field left unset is marked invalid on its checkbox", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(
				params.type === "generators"
					? componentTypeDescription("Generator", "generators", {
							fields: [
								field("active", {
									display_name: "Active",
									value_type: "bool",
									required: true,
								}),
								field("p_nom", { display_name: "P Nom", default: 0 }),
							],
						})
					: DESCRIPTIONS[String(params.type)],
			),
		),
	);
	await renderComponentGrid();
	const sheet = await openSheet();
	const name = sheet.getByRole("textbox", { name: "Name" });
	await userEvent.clear(name);
	await userEvent.type(name, "ES2");

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	const active = sheet.getByRole("checkbox", { name: "Active, default" });
	await waitFor(() => expect(active).toBeInvalid());
	expect(active).toHaveAccessibleDescription("Active is required.");
});

test("a field with no description has none", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	expect(
		sheet.getByRole("textbox", { name: "Marginal Cost" }),
	).not.toHaveAttribute("aria-describedby");
});

test("a refusal shows in the field it belongs to", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	const bus = sheet.getByRole("combobox", { name: "Bus" });
	const message = await sheet.findByText("Bus is required.");
	expect(bus.closest("[data-slot=field]")).toContainElement(message);
});

test("spaces around the name still warn in the compact sheet", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	const name = sheet.getByRole("textbox", { name: "Name" });

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, " ES2 ");

	// Assert
	expect(
		sheet.getByText("The spaces at the start and end will be removed."),
	).toBeVisible();
});

test("a field's error is part of its accessible description", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	const name = sheet.getByRole("textbox", { name: "Name" });

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "ES1-solar");
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	const bus = sheet.getByRole("combobox", { name: "Bus" });
	await sheet.findByText("Bus is required.");
	expect(bus).toHaveAccessibleDescription(
		expect.stringContaining("Bus is required."),
	);
	expect(name).toHaveAccessibleDescription("ES1-solar is already in use.");
});

test("a field's warning is part of its accessible description", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	const name = sheet.getByRole("textbox", { name: "Name" });

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, " ES2 ");

	// Assert
	expect(name).toHaveAccessibleDescription(
		expect.stringContaining("The spaces at the start and end will be removed."),
	);
});
