import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { generateTimesteps } from "#/features/networks/timesteps";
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

const CAPITAL_COST = field("capital_cost", {
	display_name: "Capital Cost",
	unit: "currency/MW",
	default: 0,
	default_rank: 2,
	series_support: "optional",
});

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
	links: componentTypeDescription("Link", "links", {
		fields: [
			field("length", {
				display_name: "Length",
				unit: "km",
				default: 0,
				default_rank: 1,
			}),
			CAPITAL_COST,
			field("overnight_cost", {
				display_name: "Overnight Cost",
				unit: "currency/MW",
				default: "NaN",
			}),
		],
	}),
	storage_units: componentTypeDescription("StorageUnit", "storage_units", {
		fields: [
			field("max_hours", { display_name: "Max Hours", unit: "h", default: 1 }),
			CAPITAL_COST,
		],
	}),
	buses: componentTypeDescription("Bus", "buses", {
		fields: [field("v_nom", { display_name: "V Nom", unit: "kV" })],
	}),
};

const SAVED: Record<string, ComponentBody[]> = {
	links: [
		component("Link", "L1", { length: 100, capital_cost: 7 }),
		component("Link", "L2", { length: 25 }),
		component("Link", "L3", { length: 0.5, overnight_cost: 900 }),
		component("Link", "L4", { length: 0 }),
		component("Link", "L5", {}),
		component("Link", "L6", { length: 10, capital_cost: { "0": 0, "500": 4 } }),
		component("Link", "L7", { length: 10 }),
	],
	storage_units: [
		component("StorageUnit", "S2", { max_hours: 2 }),
		component("StorageUnit", "S4", { max_hours: 4 }),
		component("StorageUnit", "S0", { max_hours: 0 }),
		component("StorageUnit", "SD", {}),
	],
	buses: [component("Bus", "B1", { v_nom: 110 })],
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

function arrange({
	timesteps = HOURLY_YEAR,
	objective = 1,
	weightings = "read",
}: {
	timesteps?: string[];
	objective?: number;
	weightings?: "read" | "pending" | "failing" | "stale";
} = {}) {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		component_counts: { links: 7, buses: 1, storage_units: 4 },
		timesteps,
	});
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Link", "links"),
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("StorageUnit", "storage_units"),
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
			series: { links: { capital_cost: { L7: 3 } } },
		}),
		weightings === "read" || weightings === "stale"
			? getGetNetworkSnapshotWeightingsMockHandler({
					version_id: weightings === "stale" ? "v-7" : "v-8",
					weightings: { objective: timesteps.map(() => objective) },
				})
			: http.get(
					"*/projects/:project/networks/:name/snapshot-weightings",
					async () => {
						if (weightings === "pending") {
							await delay("infinite");
						}
						return HttpResponse.json({ title: "Failed" }, { status: 500 });
					},
				),
	);
}

async function renderLinks(network: Parameters<typeof arrange>[0] = {}) {
	arrange(network);
	await renderComponentGrid("links");
	await screen.findByTestId(gridTestId.rowNode("L1"));
}

async function select(...rows: string[]) {
	for (const row of rows) {
		await userEvent.click(
			await screen.findByTestId(gridTestId.selectionColumnCheckbox(row)),
		);
	}
}

async function openCalculator() {
	await userEvent.click(
		screen.getByRole("button", { name: "Cost calculator" }),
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

async function enterCost(panel: ReturnType<typeof within>) {
	await typeInto(panel, "Overnight cost", "2000");
	await userEvent.click(panel.getByRole("button", { name: "kW" }));
	await typeInto(panel, "Discount rate (per unit)", "0.05");
	await typeInto(panel, "Lifetime", "30");
}

function patches() {
	return Object.fromEntries(
		(storedDraft()?.entries ?? []).map(
			(entry: { name: string; patch: ComponentBody }) => [
				entry.name,
				entry.patch,
			],
		),
	);
}

test("Apply writes each selected link its own cost times its length, unrounded", async () => {
	// Arrange
	await renderLinks();
	await select("L1", "L2", "L3");
	const panel = await openCalculator();
	await enterCost(panel);
	await userEvent.click(panel.getByRole("checkbox", { name: "Per km" }));

	// Act
	await userEvent.click(
		panel.getByRole("button", { name: "Apply to 3 selected" }),
	);

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({
			L1: { capital_cost: 13010287.016055314 },
			L2: { capital_cost: 3252571.7540138285 },
			L3: { capital_cost: 65051.43508027657 },
		}),
	);
	expect(storedDraft()?.entries).toHaveLength(3);
	expect(screen.queryByRole("dialog", { name: "Cost calculator" })).toBeNull();
});

test("a link with no length, or a length of 0, is listed and not written", async () => {
	// Arrange
	await renderLinks();
	await select("L1", "L4", "L5");
	const panel = await openCalculator();
	await enterCost(panel);
	await userEvent.click(panel.getByRole("checkbox", { name: "Per km" }));

	// Act
	const skipped = panel.getByRole("list", { name: "Not written" });
	await userEvent.click(
		panel.getByRole("button", { name: "Apply to 3 selected" }),
	);

	// Assert
	expect(within(skipped).getByText("L4").closest("li")).toHaveTextContent(
		"Length is 0 km",
	);
	expect(within(skipped).getByText("L5").closest("li")).toHaveTextContent(
		"Length is not set",
	);
	expect(within(skipped).queryByText("L1")).toBeNull();
	expect(patches()).toEqual({ L1: { capital_cost: 13010287.016055314 } });
});

test("a link whose capital cost is a curve or a series is listed and not written", async () => {
	// Arrange
	await renderLinks();
	await select("L2", "L6", "L7");
	const panel = await openCalculator();
	await enterCost(panel);

	// Act
	const skipped = panel.getByRole("list", { name: "Not written" });
	await userEvent.click(
		panel.getByRole("button", { name: "Apply to 3 selected" }),
	);

	// Assert
	expect(within(skipped).getByText("L6").closest("li")).toHaveTextContent(
		"curve",
	);
	expect(within(skipped).getByText("L7").closest("li")).toHaveTextContent(
		"series",
	);
	expect(patches()).toEqual({ L2: { capital_cost: 130102.87016055314 } });
});

test("without per km every selected link gets the same value", async () => {
	// Arrange
	await renderLinks();
	await select("L1", "L2", "L4");
	const panel = await openCalculator();
	await enterCost(panel);

	// Act
	await userEvent.click(
		panel.getByRole("button", { name: "Apply to 3 selected" }),
	);

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({
			L1: { capital_cost: 130102.87016055314 },
			L2: { capital_cost: 130102.87016055314 },
			L4: { capital_cost: 130102.87016055314 },
		}),
	);
});

test("on a 3-hourly axis weighted 3, every selected link gets the full-year cost", async () => {
	// Arrange
	await renderLinks({
		timesteps: HOURLY_YEAR.filter((_, index) => index % 3 === 0),
		objective: 3,
	});
	await select("L1", "L2");
	const panel = await openCalculator();
	await enterCost(panel);

	// Act
	await userEvent.click(
		panel.getByRole("button", { name: "Apply to 2 selected" }),
	);

	// Assert
	await waitFor(() =>
		expect(patches()).toEqual({
			L1: { capital_cost: 130102.87016055314 },
			L2: { capital_cost: 130102.87016055314 },
		}),
	);
});

test("Apply stays off while the objective weightings are being read", async () => {
	// Arrange
	await renderLinks({ weightings: "pending" });
	await select("L1", "L2");
	const panel = await openCalculator();

	// Act
	await enterCost(panel);

	// Assert
	expect(
		panel.getByRole("button", { name: "Apply to 2 selected" }),
	).toBeDisabled();
	expect(patches()).toEqual({});
});

test("Apply stays off and says so when the objective weightings could not be read", async () => {
	// Arrange
	await renderLinks({ weightings: "failing" });
	await select("L1", "L2");
	const panel = await openCalculator();

	// Act
	await enterCost(panel);

	// Assert
	const apply = panel.getByRole("button", { name: "Apply to 2 selected" });
	await waitFor(() => expect(apply).toHaveAccessibleDescription(/weightings/));
	expect(apply).toBeDisabled();
});

test("Apply stays off when the objective weightings were read at another network version", async () => {
	// Arrange
	await renderLinks({ weightings: "stale" });
	await select("L1", "L2");
	const panel = await openCalculator();

	// Act
	await enterCost(panel);

	// Assert
	const apply = panel.getByRole("button", { name: "Apply to 2 selected" });
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(apply).toBeDisabled();
	expect(patches()).toEqual({});
});

test("the panel warns how many selected links have an overnight cost set", async () => {
	// Arrange
	await renderLinks();
	await select("L1", "L2", "L3");

	// Act
	const panel = await openCalculator();

	// Assert
	expect(
		panel.getByText(/Overnight Cost is set on 1 of the 3 selected/),
	).toBeInTheDocument();
});

test("the action is disabled with nothing selected", async () => {
	// Arrange
	await renderLinks();
	const action = screen.getByRole("button", { name: "Cost calculator" });

	// Assert
	expect(action).toBeDisabled();

	// Act
	await select("L1");

	// Assert
	expect(action).toBeEnabled();
});

test("the action is absent for a type with no capital cost", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("buses");
	await screen.findByTestId(gridTestId.rowNode("B1"));

	// Assert
	expect(screen.getByRole("button", { name: /Columns/ })).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Cost calculator" }),
	).not.toBeInTheDocument();
});

test("a per kWh x Max Hours part writes each selected storage unit its own Max Hours' cost", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("storage_units");
	await select("S2", "S4", "S0");
	const panel = await openCalculator();
	await typeInto(panel, "Overnight cost", "150");
	await userEvent.click(panel.getByRole("button", { name: "kWh × Max Hours" }));
	await typeInto(panel, "Discount rate (per unit)", "0");
	await typeInto(panel, "Lifetime", "1");
	await userEvent.click(panel.getByRole("button", { name: "Add a part" }));
	const inverter = within(panel.getByRole("group", { name: "Part 2" }));
	await typeInto(inverter, "Overnight cost", "10");
	await userEvent.click(inverter.getByRole("button", { name: "kW" }));
	await typeInto(inverter, "Lifetime", "1");
	expect(panel.getByText("Capital Cost for one hour of storage")).toBeVisible();

	// Act
	const skipped = panel.getByRole("list", { name: "Not written" });
	await userEvent.click(
		panel.getByRole("button", { name: "Apply to 3 selected" }),
	);

	// Assert
	expect(within(skipped).getByText("S0").closest("li")).toHaveTextContent(
		"Max Hours is 0",
	);
	await waitFor(() =>
		expect(patches()).toEqual({
			S2: { capital_cost: 310_000 },
			S4: { capital_cost: 610_000 },
		}),
	);
});
