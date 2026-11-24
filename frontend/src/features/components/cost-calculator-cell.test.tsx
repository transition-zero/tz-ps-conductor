import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { generateTimesteps } from "#/features/networks/timesteps";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft, storedDraft } from "#/test/draft";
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

afterEach(() => {
	vi.restoreAllMocks();
});

const CAPITAL_COST = field("capital_cost", {
	display_name: "Capital Cost",
	unit: "currency/MW",
	default: 0,
	default_rank: 2,
	series_support: "optional",
});

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("p_nom", { display_name: "P Nom", unit: "MW", default_rank: 1 }),
			CAPITAL_COST,
			field("overnight_cost", {
				display_name: "Overnight Cost",
				unit: "currency/MW",
				default: "NaN",
			}),
		],
	}),
	lines: componentTypeDescription("Line", "lines", {
		fields: [
			field("length", {
				display_name: "Length",
				unit: "km",
				default: 0,
				default_rank: 1,
			}),
			{ ...CAPITAL_COST, unit: "currency/MVA" },
		],
	}),
};

const SAVED: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-solar", { p_nom: 4200, capital_cost: 5000 }),
		component("Generator", "ES1-gas", { overnight_cost: 400000 }),
		component("Generator", "ES1-wind", {
			capital_cost: { "0": 0, "500": 4 },
		}),
		component("Generator", "ES1-hydro", {}),
	],
	lines: [component("Line", "L1", { length: 100 })],
};

const HOURLY_YEAR = generateTimesteps({
	start: "2030-01-01T00:00",
	connector: "for",
	length: "1",
	lengthUnit: "years",
	until: "",
	every: "1",
	unit: "hours",
});

function arrange() {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		component_counts: { generators: 4, lines: 1 },
		timesteps: HOURLY_YEAR,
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
				componentTypeSummary("Line", "lines"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(DESCRIPTIONS[String(params.type)]),
		),
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				HttpResponse.json(componentPage(SAVED[String(params.type)] ?? [])),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-8",
			series: { generators: { capital_cost: { "ES1-hydro": 3 } } },
		}),
	);
}

async function cell(row: string, column: string) {
	return screen.findByTestId(gridTestId.cell(row, column));
}

async function openEditor(row: string, column = "capital_cost") {
	await userEvent.dblClick(await cell(row, column));
}

async function openCalculator(row: string) {
	await openEditor(row);
	await userEvent.click(
		await screen.findByRole("button", { name: "Calculate Capital Cost" }),
	);
	return within(await screen.findByRole("dialog", { name: "Cost calculator" }));
}

async function typeInto(
	scope: ReturnType<typeof within>,
	label: string,
	text: string,
) {
	const input = scope.getByRole("textbox", { name: label });
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

async function enterCost(panel: ReturnType<typeof within>, per = "kW") {
	await typeInto(panel, "Overnight cost", "2000");
	await userEvent.click(panel.getByRole("button", { name: per }));
	await typeInto(panel, "Discount rate (per unit)", "0.05");
	await typeInto(panel, "Lifetime", "30");
}

test("Use writes the calculated capital cost as a draft edit on the cell", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const panel = await openCalculator("ES1-solar");
	await enterCost(panel);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	await waitFor(() =>
		expect(storedDraft()?.entries).toEqual([
			{
				op: "update",
				type: "generators",
				name: "ES1-solar",
				patch: { capital_cost: 130102.87016055314 },
				before: { capital_cost: 5000 },
			},
		]),
	);
	expect(screen.queryByRole("dialog", { name: "Cost calculator" })).toBeNull();
	expect(
		screen.queryByRole("textbox", { name: "Capital Cost" }),
	).not.toBeInTheDocument();
	expect(await cell("ES1-solar", "capital_cost")).toHaveTextContent(
		"130,102.87016",
	);
});

test("the calculated edit reverts like any other", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const panel = await openCalculator("ES1-solar");
	await enterCost(panel);
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Act
	await userEvent.click(
		await within(await cell("ES1-solar", "capital_cost")).findByRole("button", {
			name: "Revert Capital Cost",
		}),
	);

	// Assert
	await waitFor(() => expect(storedDraft()?.entries ?? []).toEqual([]));
	expect(await cell("ES1-solar", "capital_cost")).toHaveTextContent("5,000");
});

test("Escape in the panel closes the panel and leaves the cell edit open", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const panel = await openCalculator("ES1-solar");
	await enterCost(panel);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Cost calculator" }),
		).not.toBeInTheDocument(),
	);
	const input = screen.getByRole("textbox", { name: "Capital Cost" });
	await userEvent.clear(input);
	await userEvent.type(input, "4200{Enter}");
	await waitFor(() =>
		expect(storedDraft()?.entries[0]?.patch).toEqual({ capital_cost: 4200 }),
	);
});

test("Enter in the panel leaves the cell edit open", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const panel = await openCalculator("ES1-solar");

	// Act
	await typeInto(panel, "Overnight cost", "2000{Enter}");

	// Assert
	expect(
		screen.getByRole("dialog", { name: "Cost calculator" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("textbox", { name: "Capital Cost" }),
	).toBeInTheDocument();
	expect(storedDraft()).toBeNull();
});

test("a capital cost holding a curve opens no editor and so no calculator", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	await openEditor("ES1-wind");

	// Assert
	expect(
		screen.queryByRole("textbox", { name: "Capital Cost" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Calculate Capital Cost" }),
	).not.toBeInTheDocument();
});

test("a capital cost held as a series has no calculator", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await within(await cell("ES1-hydro", "capital_cost")).findByText(
		/Series · 3/,
	);

	// Act
	await openEditor("ES1-hydro");

	// Assert
	expect(
		screen.queryByRole("textbox", { name: "Capital Cost" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Calculate Capital Cost" }),
	).not.toBeInTheDocument();
});

test("a row the draft deletes has no calculator", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "delete",
			type: "generators",
			name: "ES1-solar",
			cascade: false,
			referrers: [],
		},
	]);
	await renderComponentGrid();

	// Act
	await openEditor("ES1-solar");

	// Assert
	expect(
		screen.queryByRole("textbox", { name: "Capital Cost" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Calculate Capital Cost" }),
	).not.toBeInTheDocument();
});

test("another field's editor has no calculator", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	await openEditor("ES1-solar", "p_nom");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "P Nom" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: /^Calculate/ }),
	).not.toBeInTheDocument();
});

test("per km multiplies by the row's length as the draft leaves it", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "lines",
			name: "L1",
			patch: { length: 50 },
			before: { length: 100 },
		},
	]);
	await renderComponentGrid("lines");
	const panel = await openCalculator("L1");
	await enterCost(panel, "kVA");

	// Act
	await userEvent.click(panel.getByRole("checkbox", { name: "Per km" }));
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	await waitFor(() =>
		expect(storedDraft()?.entries[0]?.patch).toEqual({
			length: 50,
			capital_cost: 6505143.508027657,
		}),
	);
});

test("an overnight cost set in the draft warns that PyPSA ignores the capital cost", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { overnight_cost: 300000 },
			before: {},
		},
	]);
	await renderComponentGrid();

	// Act
	const panel = await openCalculator("ES1-solar");

	// Assert
	expect(
		panel.getByText(
			"Overnight Cost is set on this component, so PyPSA ignores the capital cost written here.",
		),
	).toBeVisible();
});

test("a row with no overnight cost has no such warning", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	const panel = await openCalculator("ES1-solar");

	// Assert
	expect(panel.queryByText(/Overnight Cost is set/)).toBeNull();
});
