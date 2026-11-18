import { MagicWandIcon } from "@phosphor-icons/react";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test, vi } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { storedDraft } from "#/test/draft";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";
import type { FieldHelper } from "./field-helper";

vi.mock("#/features/costs/cost-calculator-helper", () => {
	const stub: FieldHelper = {
		label: "Suggest",
		title: "Suggestion",
		icon: MagicWandIcon,
		offers: (field, type) => type === "generators" && field.name === "p_nom",
		Panel: ({ field, current, values, onUse }) => (
			<button
				type="button"
				onClick={() => onUse(Number(values.marginal_cost ?? 0) + 1)}
			>
				Use for {field.display_name} over {String(current)}
			</button>
		),
	};
	return { costCalculatorHelper: stub };
});

function arrange() {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		component_counts: { generators: 1 },
	});
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", () =>
			HttpResponse.json(
				componentTypeDescription("Generator", "generators", {
					fields: [
						field("p_nom", { display_name: "P Nom", default_rank: 1 }),
						field("marginal_cost", {
							display_name: "Marginal Cost",
							default_rank: 2,
						}),
					],
				}),
			),
		),
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(
				componentPage([
					component("Generator", "ES1-gas", {
						p_nom: 100,
						marginal_cost: 41,
					}),
				]),
			),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
	);
}

test("a helper the page gives offers its button in the Add sheet, and Use writes its value", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add generator" }),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: "Add generator" }),
	);
	await userEvent.type(
		sheet.getByRole("textbox", { name: "Marginal Cost" }),
		"9",
	);
	await userEvent.type(sheet.getByRole("textbox", { name: "P Nom" }), "5");

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Suggest P Nom" }));
	const panel = within(
		await screen.findByRole("dialog", { name: "Suggestion" }),
	);
	await userEvent.click(
		panel.getByRole("button", { name: "Use for P Nom over 5" }),
	);

	// Assert
	await waitFor(() =>
		expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveValue("10"),
	);
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Suggestion" })).toBeNull(),
	);
	expect(
		sheet.queryByRole("button", { name: "Suggest Marginal Cost" }),
	).toBeNull();
});

test("a helper the page gives offers its button in the cell editor, and Use writes its value as a draft edit", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("ES1-gas", "p_nom")),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Suggest P Nom" }),
	);
	const panel = within(
		await screen.findByRole("dialog", { name: "Suggestion" }),
	);
	await userEvent.click(
		panel.getByRole("button", { name: "Use for P Nom over 100" }),
	);

	// Assert
	await waitFor(() =>
		expect(storedDraft()?.entries).toEqual([
			{
				op: "update",
				type: "generators",
				name: "ES1-gas",
				patch: { p_nom: 42 },
				before: { p_nom: 100 },
			},
		]),
	);
	expect(screen.queryByRole("dialog", { name: "Suggestion" })).toBeNull();
});
