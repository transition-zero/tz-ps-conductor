import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { generateTimesteps } from "#/features/networks/timesteps";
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
	version,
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
			field("lifetime", {
				display_name: "Lifetime",
				unit: "years",
				default: "Infinity",
			}),
		],
	}),
	storage_units: componentTypeDescription("StorageUnit", "storage_units", {
		fields: [
			field("max_hours", { display_name: "Duration", unit: "h", default: 1 }),
			CAPITAL_COST,
		],
	}),
	lines: componentTypeDescription("Line", "lines", {
		fields: [
			field("length", { display_name: "Length", unit: "km", default: 0 }),
			{ ...CAPITAL_COST, unit: "currency/MVA" },
		],
	}),
};

const SAVED: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-solar", { capital_cost: 5000 }),
		component("Generator", "ES1-gas", { overnight_cost: 400000 }),
		component("Generator", "ES1-wind", {
			capital_cost: { "0": 0, "500": 4 },
		}),
	],
	lines: [],
	storage_units: [
		component("StorageUnit", "ES1-battery", { max_hours: 4 }),
		component("StorageUnit", "ES1-default", {}),
	],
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
	descriptions = DESCRIPTIONS,
	objective,
}: {
	timesteps?: string[];
	descriptions?: Record<string, ComponentTypeDescription>;
	objective?: number;
} = {}) {
	const sent: unknown[] = [];
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		component_counts: { generators: 3 },
		timesteps,
	});
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListNetworkVersionsMockHandler({
			items: [version(9, "Edit", { version_id: "v-9" })],
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Line", "lines"),
				componentTypeSummary("StorageUnit", "storage_units"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(descriptions[String(params.type)]),
		),
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				HttpResponse.json(componentPage(SAVED[String(params.type)] ?? [])),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v-8",
			weightings: {
				objective: timesteps.map(() => objective ?? 1),
				generators: timesteps.map(() => 1),
				stores: timesteps.map(() => 1),
			},
		}),
		http.post(
			"*/projects/:project/networks/:name/components\\:batch",
			async ({ request }) => {
				sent.push(await request.json());
				return HttpResponse.json({
					version_id: "v-9",
					components: [],
					warnings: [],
					removed: [],
				});
			},
		),
	);
	return sent;
}

async function openAdd(label = "Add generator") {
	await userEvent.click(await screen.findByRole("button", { name: label }));
	return within(await screen.findByRole("dialog", { name: label }));
}

async function openEdit(row: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: `Edit ${row}` }),
	);
	return within(await screen.findByRole("dialog", { name: `Edit ${row}` }));
}

async function openCalculator(sheet: ReturnType<typeof within>) {
	await userEvent.click(
		sheet.getByRole("button", { name: "Calculate Capital Cost" }),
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

async function enterCost(
	panel: ReturnType<typeof within>,
	{ overnight = "2000", rate = "0.05", lifetime = "30" } = {},
) {
	await typeInto(panel, "Overnight cost", overnight);
	await userEvent.click(panel.getByRole("button", { name: "kW" }));
	await typeInto(panel, "Discount rate (per unit)", rate);
	await typeInto(panel, "Lifetime", lifetime);
}

function breakdown(panel: ReturnType<typeof within>) {
	const list = panel.getByRole("list", { name: "Breakdown" });
	return within(list)
		.getAllByRole("listitem")
		.map((item) => item.textContent);
}

test("2000 per kW at 0.05 over 30 years on a full-year network writes 130102.87016055314, and Save sends it", async () => {
	// Arrange
	const sent = arrange();
	await renderComponentGrid();
	const sheet = await openAdd();
	await typeInto(sheet, "Name", "ES1-new");
	const panel = await openCalculator(sheet);
	await enterCost(panel);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Use" }));
	const written = sheet.getByRole("textbox", { name: "Capital Cost" });
	const shown = (written as HTMLInputElement).value;
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(shown).toBe("130102.87016055314");
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({
		operations: [
			{
				op: "create",
				type: "generators",
				name: "ES1-new",
				body: { capital_cost: 130102.87016055314 },
			},
		],
	});
}, 15_000);

test("the breakdown lists each factor, and the horizon scales a 168-step network by 168 / 8760", async () => {
	// Arrange
	arrange({ timesteps: HOURLY_YEAR.slice(0, 168) });
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);

	// Act
	await enterCost(panel);
	await typeInto(panel, "FOM", "2");

	// Assert
	expect(breakdown(panel)).toEqual([
		"Overnight cost2,000 currency/kW",
		"kW to MW× 1,000",
		"Annuity, 0.05 over 30 years× 0.065051",
		"FOM2 % a year",
		"Annual cost170,103 currency/MW",
		"Model horizon× 168 / 8,760",
		"Capital Cost3,262.25",
	]);
	await userEvent.click(panel.getByRole("button", { name: "Use" }));
	expect(sheet.getByRole("textbox", { name: "Capital Cost" })).toHaveValue(
		"3262.2468249969097",
	);
});

test("with the horizon switched off the annual cost is written", async () => {
	// Arrange
	arrange({ timesteps: HOURLY_YEAR.slice(0, 168) });
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);
	await enterCost(panel);

	// Act
	await userEvent.click(panel.getByRole("checkbox", { name: "Model horizon" }));
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	expect(sheet.getByRole("textbox", { name: "Capital Cost" })).toHaveValue(
		"130102.87016055314",
	);
});

test("an amount FOM is shown as entered, in its unit a year", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);
	await enterCost(panel);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Amount" }));
	await typeInto(panel, "FOM", "40");

	// Assert
	expect(breakdown(panel)).toContain("FOM40 currency/kW a year");
});

test("a component with an overnight cost set warns that PyPSA ignores the capital cost", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openEdit("ES1-gas");

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(
		panel.getByText(
			"Overnight Cost is set on this component, so PyPSA ignores the capital cost written here.",
		),
	).toBeVisible();
});

test("a component with no overnight cost has no such warning", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openEdit("ES1-solar");

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(panel.queryByText(/Overnight Cost is set/)).toBeNull();
});

test("the rate and lifetime are noted as not saved", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(
		panel.getByText(
			"Rate and lifetime aren't saved with the network, and the component's Lifetime is left as it is.",
		),
	).toBeVisible();
});

test("a network with no time axis warns that the horizon is one snapshot", async () => {
	// Arrange
	arrange({ timesteps: [] });
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);

	// Act
	await enterCost(panel);

	// Assert
	expect(
		panel.getByText(
			"The network has no time axis, so PyPSA solves one snapshot and the horizon is 1 / 8,760.",
		),
	).toBeVisible();
	expect(breakdown(panel)).toContain("Model horizon× 1 / 8,760");
});

const THREE_HOURLY_YEAR = generateTimesteps({
	start: "2030-01-01T00:00",
	connector: "for",
	length: "1",
	lengthUnit: "years",
	until: "",
	every: "3",
	unit: "hours",
});

test("an axis that steps every 3 hours, weighted 1, notes that the objective weightings add up to 2,920 hours", async () => {
	// Arrange
	arrange({ timesteps: THREE_HOURLY_YEAR });
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);
	await enterCost(panel);

	// Assert
	expect(
		await panel.findByText(
			"The axis steps every 3 hours, but the objective weightings add up to 2,920 hours, so the horizon is 2,920 / 8,760.",
		),
	).toBeVisible();
	expect(breakdown(panel)).toContain("Model horizon× 2,920 / 8,760");
});

test("an axis that steps every 3 hours, weighted 3, scales by its weighted hours and has no note", async () => {
	// Arrange
	arrange({ timesteps: THREE_HOURLY_YEAR, objective: 3 });
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);

	// Act
	await enterCost(panel);

	// Assert
	await waitFor(() =>
		expect(breakdown(panel)).toContain("Model horizon× 8,760 / 8,760"),
	);
	expect(panel.queryByText(/objective weightings add up/)).toBeNull();
	await userEvent.click(panel.getByRole("button", { name: "Use" }));
	expect(sheet.getByRole("textbox", { name: "Capital Cost" })).toHaveValue(
		"130102.87016055314",
	);
});

test("a monthly axis whose weightings cover its calendar span has no note", async () => {
	// Arrange
	const monthly = generateTimesteps({
		start: "2030-01-01T00:00",
		connector: "for",
		length: "1",
		lengthUnit: "years",
		until: "",
		every: "1",
		unit: "months",
	});
	arrange({ timesteps: monthly, objective: 730 });
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);
	await enterCost(panel);

	// Assert
	await waitFor(() =>
		expect(breakdown(panel)).toContain("Model horizon× 8,760 / 8,760"),
	);
	expect(panel.queryByText(/objective weightings add up/)).toBeNull();
});

test("an hourly axis has no note on the step", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(panel.queryByText(/objective weightings add up/)).toBeNull();
});

test("a field that already has a value shows what the result replaces", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openEdit("ES1-solar");

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(panel.getByText("Replaces 5,000")).toBeVisible();
});

test("an empty field shows nothing replaced", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(panel.queryByText(/^Replaces/)).toBeNull();
});

test("a capital cost holding a curve has no calculator", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	const sheet = await openEdit("ES1-wind");

	// Assert
	expect(
		sheet.getByText("Curves are not edited here: Capital Cost."),
	).toBeInTheDocument();
	expect(
		sheet.queryByRole("button", { name: "Calculate Capital Cost" }),
	).toBeNull();
});

test("a series-only capital cost has no calculator", async () => {
	// Arrange
	arrange({
		descriptions: {
			...DESCRIPTIONS,
			generators: componentTypeDescription("Generator", "generators", {
				fields: [
					field("p_nom", { display_name: "P Nom", default_rank: 1 }),
					{ ...CAPITAL_COST, series_support: "required" },
				],
			}),
		},
	});
	await renderComponentGrid();

	// Act
	const sheet = await openAdd();

	// Assert
	expect(
		sheet.queryByRole("button", { name: "Calculate Capital Cost" }),
	).toBeNull();
});

test("another field has no calculator", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	const sheet = await openAdd();

	// Assert
	expect(sheet.getAllByRole("button", { name: /^Calculate/ })).toHaveLength(1);
});

test("a lifetime of 0 is refused with the reason and nothing can be used", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);

	// Act
	await enterCost(panel, { lifetime: "0" });

	// Assert
	expect(
		panel.getByRole("textbox", { name: "Lifetime" }),
	).toHaveAccessibleDescription("Lifetime must be more than 0 years.");
	expect(
		panel.getAllByText("Lifetime must be more than 0 years."),
	).toHaveLength(1);
	expect(panel.getByRole("button", { name: "Use" })).toBeDisabled();
});

test("a decimal comma is refused rather than read as a thousands separator", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);

	// Act
	await enterCost(panel, { rate: "0,05" });

	// Assert
	expect(panel.getByRole("button", { name: "Use" })).toBeDisabled();
});

test("commas that group digits in threes are still read", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);

	// Act
	await enterCost(panel, { overnight: "2,000" });

	// Assert
	expect(breakdown(panel)[0]).toBe("Overnight cost2,000 currency/kW");
	expect(panel.getByRole("button", { name: "Use" })).toBeEnabled();
});

test("the discount rate is labelled per unit", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(panel.getByText("per unit")).toBeVisible();
});

test("a discount rate above 1 warns that it is a percentage, and is still used", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);
	await enterCost(panel, { rate: "5" });

	// Assert
	expect(
		panel.getByRole("textbox", { name: "Discount rate (per unit)" }),
	).toHaveAccessibleDescription("5 is 500 %. For 5 %, enter 0.05.");
	expect(panel.getByRole("button", { name: "Use" })).toBeEnabled();
});

test("a discount rate of 0.05 shows no percentage warning", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);

	// Act
	await enterCost(panel);

	// Assert
	expect(panel.queryByText(/enter 0\.05/)).toBeNull();
});

test("per km multiplies by the length typed in the sheet", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("lines");
	const sheet = await openAdd("Add line");
	await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
	await typeInto(sheet, "Length", "120");
	const panel = await openCalculator(sheet);
	await typeInto(panel, "Overnight cost", "2000");
	await userEvent.click(panel.getByRole("button", { name: "kVA" }));
	await typeInto(panel, "Discount rate (per unit)", "0.05");
	await typeInto(panel, "Lifetime", "30");

	// Act
	await userEvent.click(panel.getByRole("checkbox", { name: "Per km" }));
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	expect(sheet.getByRole("textbox", { name: "Capital Cost" })).toHaveValue(
		"15612344.419266377",
	);
});

test("per km with no length set refuses with the reason", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("lines");
	const sheet = await openAdd("Add line");
	const panel = await openCalculator(sheet);
	await typeInto(panel, "Overnight cost", "2000");
	await typeInto(panel, "Discount rate (per unit)", "0.05");
	await typeInto(panel, "Lifetime", "30");

	// Act
	await userEvent.click(panel.getByRole("checkbox", { name: "Per km" }));

	// Assert
	expect(
		panel.getByText("Set Length to use a cost per km; it is 0 km."),
	).toBeVisible();
	expect(panel.getByRole("button", { name: "Use" })).toBeDisabled();
});

test("a type with no length offers no per km", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(panel.queryByRole("checkbox", { name: "Per km" })).toBeNull();
});

test("the last inputs reopen for the same type and not for another", async () => {
	// Arrange
	arrange();
	const first = await renderComponentGrid();
	const panel = await openCalculator(await openAdd());
	await enterCost(panel, { rate: "0.07", lifetime: "25" });
	await userEvent.click(panel.getByRole("button", { name: "Millions" }));
	await typeInto(panel, "FOM", "3");
	await userEvent.click(panel.getByRole("button", { name: "Use" }));
	first.unmount();

	// Act
	const lines = await renderComponentGrid("lines");
	const other = await openCalculator(await openAdd("Add line"));
	const otherRate = other.getByRole("textbox", {
		name: "Discount rate (per unit)",
	});
	const otherValue = (otherRate as HTMLInputElement).value;
	lines.unmount();
	await renderComponentGrid();
	const same = await openCalculator(await openAdd());

	// Assert
	expect(otherValue).toBe("");
	expect(
		same.getByRole("textbox", { name: "Discount rate (per unit)" }),
	).toHaveValue("0.07");
	expect(same.getByRole("textbox", { name: "Lifetime" })).toHaveValue("25");
	expect(same.getByRole("textbox", { name: "FOM" })).toHaveValue("3");
	expect(same.getByRole("button", { name: "Millions" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(same.getByRole("button", { name: "kW" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(same.getByRole("textbox", { name: "Overnight cost" })).toHaveValue("");
});

test("remembered inputs of the wrong shape are ignored", async () => {
	// Arrange
	arrange();
	localStorage.setItem(
		"conductor.costs.rate-per-unit.PyPSA/generators",
		JSON.stringify({ rate: 7, lifetime: "25" }),
	);
	await renderComponentGrid();

	// Act
	const panel = await openCalculator(await openAdd());

	// Assert
	expect(panel.getByRole("textbox", { name: "Lifetime" })).toHaveValue("");
});

test("a rate remembered as a percentage is not reopened as a per unit rate", async () => {
	// Arrange
	arrange();
	localStorage.setItem(
		"conductor.costs.PyPSA/generators",
		JSON.stringify({
			scale: "units",
			per: "kW",
			rate: "5",
			lifetime: "25",
			fomKind: "percent",
			fom: "",
		}),
	);
	await renderComponentGrid();

	// Act
	const panel = await openCalculator(await openAdd());

	// Assert
	expect(
		panel.getByRole("textbox", { name: "Discount rate (per unit)" }),
	).toHaveValue("");
});

test("the calculator still works when storage is blocked", async () => {
	// Arrange
	arrange();
	const getItem = Storage.prototype.getItem;
	const setItem = Storage.prototype.setItem;
	const blocked = (key: string) => key.startsWith("conductor.costs.");
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
		this: Storage,
		key,
	) {
		if (blocked(key)) {
			throw new DOMException("denied", "SecurityError");
		}
		return getItem.call(this, key);
	});
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
		this: Storage,
		key,
		value,
	) {
		if (blocked(key)) {
			throw new DOMException("denied", "SecurityError");
		}
		setItem.call(this, key, value);
	});
	await renderComponentGrid();
	const sheet = await openAdd();
	const panel = await openCalculator(sheet);
	await enterCost(panel);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	expect(sheet.getByRole("textbox", { name: "Capital Cost" })).toHaveValue(
		"130102.87016055314",
	);
});

async function addPart(panel: ReturnType<typeof within>) {
	await userEvent.click(panel.getByRole("button", { name: "Add a part" }));
	return within(panel.getByRole("group", { name: "Part 2" }));
}

test("a battery's inverter per kW and storage per kWh times Duration sum into one capital cost", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("storage_units");
	const sheet = await openEdit("ES1-battery");
	const panel = await openCalculator(sheet);
	await enterCost(panel, { overnight: "170", lifetime: "10" });

	// Act
	const storage = await addPart(panel);
	await typeInto(storage, "Overnight cost", "150");
	await userEvent.click(
		storage.getByRole("button", { name: "kWh × Duration" }),
	);
	await typeInto(storage, "Lifetime", "25");
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	const inverter = (170_000 * 0.05) / (1 - 1.05 ** -10);
	const energy = (150_000 * 4 * 0.05) / (1 - 1.05 ** -25);
	const written = sheet.getByRole("textbox", { name: "Capital Cost" });
	expect(Number((written as HTMLInputElement).value)).toBeCloseTo(
		inverter + energy,
		6,
	);
});

test("with two parts the breakdown lists each part's annual cost and their sum", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("storage_units");
	const sheet = await openEdit("ES1-battery");
	const panel = await openCalculator(sheet);
	await enterCost(panel, { overnight: "170", lifetime: "10" });

	// Act
	const storage = await addPart(panel);
	await typeInto(storage, "Overnight cost", "150");
	await userEvent.click(
		storage.getByRole("button", { name: "kWh × Duration" }),
	);
	await typeInto(storage, "Lifetime", "25");

	// Assert
	expect(breakdown(panel)).toEqual([
		"Part 1: Overnight cost170 currency/kW",
		"Part 1: kW to MW× 1,000",
		"Part 1: Annuity, 0.05 over 10 years× 0.129505",
		"Part 1: Annual cost22,015.8 currency/MW",
		"Part 2: Overnight cost150 currency/kWh",
		"Part 2: kWh × Duration to MW× 4,000",
		"Part 2: Annuity, 0.05 over 25 years× 0.070953",
		"Part 2: Annual cost42,571.5 currency/MW",
		"Annual cost64,587.3 currency/MW",
		"Model horizon× 8,760 / 8,760",
		"Capital Cost64,587.3",
	]);
});

test("removing a part leaves the single-part calculator", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("storage_units");
	const sheet = await openEdit("ES1-battery");
	const panel = await openCalculator(sheet);
	await addPart(panel);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Remove part 2" }));

	// Assert
	expect(panel.queryByRole("group", { name: "Part 1" })).toBeNull();
	expect(panel.getByRole("textbox", { name: "Lifetime" })).toBeVisible();
});

test("a storage unit with no Duration set reads the field's default", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("storage_units");
	const sheet = await openEdit("ES1-default");
	const panel = await openCalculator(sheet);
	await typeInto(panel, "Overnight cost", "150");
	await userEvent.click(panel.getByRole("button", { name: "kWh × Duration" }));
	await typeInto(panel, "Discount rate (per unit)", "0");
	await typeInto(panel, "Lifetime", "1");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	expect(sheet.getByRole("textbox", { name: "Capital Cost" })).toHaveValue(
		"150000",
	);
});

test("a unit choice remembered under its old Max Hours label still multiplies by Duration", async () => {
	// Arrange
	arrange();
	localStorage.setItem(
		"conductor.costs.rate-per-unit.PyPSA/storage_units",
		JSON.stringify({
			scale: "units",
			per: "kWh × Max Hours",
			rate: "0",
			lifetime: "1",
			fomKind: "percent",
			fom: "",
		}),
	);
	await renderComponentGrid("storage_units");
	const sheet = await openEdit("ES1-battery");
	const panel = await openCalculator(sheet);
	await typeInto(panel, "Overnight cost", "150");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Use" }));

	// Assert
	expect(sheet.getByRole("textbox", { name: "Capital Cost" })).toHaveValue(
		"600000",
	);
});

test("a type with no Duration offers only per kW and per MW", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openAdd();

	// Act
	const panel = await openCalculator(sheet);

	// Assert
	expect(panel.getByRole("button", { name: "kW" })).toBeVisible();
	expect(panel.queryByRole("button", { name: /Duration/ })).toBeNull();
});

test("a lifetime of 0 in part 2 is the error of part 2's Lifetime control only", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("storage_units");
	const sheet = await openEdit("ES1-battery");
	const panel = await openCalculator(sheet);
	await enterCost(panel, { overnight: "170", lifetime: "10" });
	const storage = await addPart(panel);

	// Act
	await typeInto(storage, "Lifetime", "0");

	// Assert
	const lifetime = storage.getByRole("textbox", { name: "Lifetime" });
	expect(lifetime).toHaveAttribute("aria-invalid", "true");
	expect(lifetime).toHaveAccessibleDescription(
		"Lifetime must be more than 0 years.",
	);
	const first = within(panel.getByRole("group", { name: "Part 1" }));
	expect(
		first.getByRole("textbox", { name: "Lifetime" }),
	).toHaveAccessibleDescription("");
	expect(panel.getByRole("button", { name: "Use" })).toBeDisabled();
});

test("an invalid lifetime in part 2 is the error of part 2's Lifetime control only", async () => {
	// Arrange
	arrange();
	await renderComponentGrid("storage_units");
	const sheet = await openEdit("ES1-battery");
	const panel = await openCalculator(sheet);
	await enterCost(panel, { overnight: "170", lifetime: "10" });
	const storage = await addPart(panel);

	// Act
	await typeInto(storage, "Lifetime", "abc");

	// Assert
	expect(
		storage.getByRole("textbox", { name: "Lifetime" }),
	).toHaveAccessibleDescription("Enter a number.");
	const first = within(panel.getByRole("group", { name: "Part 1" }));
	expect(
		first.getByRole("textbox", { name: "Lifetime" }),
	).toHaveAccessibleDescription("");
	expect(panel.getByRole("button", { name: "Use" })).toBeDisabled();
});
