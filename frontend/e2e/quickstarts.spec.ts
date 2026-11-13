import type { Page, TestInfo } from "@playwright/test";
import {
	type AxisSpec,
	addComponent,
	newNetwork,
	newProject,
	numberIn,
	openNetworkPage,
	runToResults,
	saveVersion,
} from "./support/build";
import { expect, test } from "./support/fixtures";
import { cell, revealCell } from "./support/grid";
import { uniqueName } from "./support/seed";
import { sevilleSolar } from "./support/solar";

// The docs solved with Gurobi; these solve with HiGHS.
const OBJECTIVE = 0.001;
const MW = 0.5;
const CAPACITY = 0.005;

function expectWithin(actual: number, expected: number, tolerance: number) {
	expect(
		Math.abs(actual - expected),
		`${actual} should be within ${tolerance} of ${expected}`,
	).toBeLessThanOrEqual(tolerance);
}

async function objective(page: Page) {
	const region = page
		.getByRole("main")
		.getByRole("region", { name: "Objective" });
	await expect(region).toContainText(/\d/);
	// The region shows the value rounded, then in full; the last number is the full one.
	const numbers = (await region.innerText())
		.replace(/,/g, "")
		.match(/-?\d+(\.\d+)?/g);
	return Number(numbers?.at(-1));
}

async function solved(page: Page, network: string, type: string) {
	const fromRun = page
		.getByRole("banner")
		.getByRole("link", { name: new RegExp(` / ${network}$`) });
	if ((await fromRun.count()) > 0) {
		await fromRun.click();
	}
	await openNetworkPage(page, network);
	await page
		.getByRole("region", { name: "Components" })
		.getByRole("link", { name: new RegExp(`^${type} \\d+`) })
		.click();
}

// "marginal_price" is the picker's "Show Marginal Price".
async function showOutput(page: Page, column: string) {
	const label = column
		.split("_")
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
	const main = page.getByRole("main");
	await main.getByRole("button", { name: /^Columns/ }).click();
	const box = page.getByRole("checkbox", {
		name: `Show ${label}`,
		exact: true,
	});
	if (!(await box.isChecked())) {
		await box.click();
	}
	await page.keyboard.press("Escape");
}

async function output(page: Page, row: string, column: string) {
	if ((await cell(page, row, column).count()) === 0) {
		await showOutput(page, column);
	}
	const found = await revealCell(page, row, column);
	await expect(found).toContainText(/\d/);
	return numberIn(await found.innerText());
}

const ONE_HOUR: AxisSpec = {
	start: "2026-01-01T00:00",
	step: "Hourly",
	length: "1",
	lengthUnit: "hours",
};

async function buildQuickstart1(
	page: Page,
	testInfo: TestInfo,
	network: string,
	axis?: AxisSpec,
) {
	await newProject(page, uniqueName(testInfo, "Quickstart 1"));
	await newNetwork(page, network, axis);
	for (const zone of ["zone_1", "zone_2"]) {
		await addComponent(page, network, { type: "Bus", name: zone });
	}
	await addComponent(page, network, {
		type: "Load",
		name: "load_1",
		references: { Bus: "zone_1" },
		fields: { "P Set": "500" },
	});
	await addComponent(page, network, {
		type: "Load",
		name: "load_2",
		references: { Bus: "zone_2" },
		fields: { "P Set": "1500" },
	});
	await addComponent(page, network, {
		type: "Generator",
		name: "gen_1",
		references: { Bus: "zone_1" },
		fields: {
			"P Nom": "2000",
			"Marginal Cost": "10",
			"Marginal Cost Quadratic": "0.005",
		},
	});
	await addComponent(page, network, {
		type: "Generator",
		name: "gen_2",
		references: { Bus: "zone_2" },
		fields: {
			"P Nom": "2000",
			"Marginal Cost": "13",
			"Marginal Cost Quadratic": "0.01",
		},
	});
	await addComponent(page, network, {
		type: "Line",
		name: "line_1",
		references: { Bus0: "zone_1", Bus1: "zone_2" },
		fields: { X: "0.01", "S Nom": "400" },
	});
	await saveVersion(page, "Quickstart 1: markets");
}

async function buildQuickstart3(
	page: Page,
	testInfo: TestInfo,
	network: string,
) {
	const solar = await sevilleSolar();
	if ("problem" in solar) {
		if (process.env.CI) {
			throw new Error(
				`Quickstart 3 needs model.energy's solar series: ${solar.problem}`,
			);
		}
		test.skip(
			true,
			`model.energy's solar series is not to hand: ${solar.problem}`,
		);
		return;
	}
	await newProject(page, uniqueName(testInfo, "Quickstart 3"));
	await newNetwork(page, network, {
		start: "2011-01-01T00:00",
		step: "Hourly",
		length: "1",
		lengthUnit: "years",
	});
	await expect(
		page
			.getByRole("region", { name: "Time axis" })
			.locator("dt")
			.filter({ hasText: /^Timesteps$/ })
			.locator("xpath=following-sibling::dd[1]"),
	).toHaveText("8,760");
	for (const carrier of ["grid", "solar", "battery"]) {
		await addComponent(page, network, { type: "Carrier", name: carrier });
	}
	await addComponent(page, network, { type: "Bus", name: "seville" });
	await addComponent(page, network, {
		type: "Load",
		name: "demand",
		references: { Bus: "seville" },
		fields: { "P Set": "100" },
	});
	await addComponent(page, network, {
		type: "Generator",
		name: "grid",
		references: { Bus: "seville", Carrier: "grid" },
		fields: { "P Nom": "100", "Marginal Cost": "120" },
	});
	// annuity(0.05, 25) * 400_000
	await addComponent(page, network, {
		type: "Generator",
		name: "solar",
		references: { Bus: "seville", Carrier: "solar" },
		fields: { "Capital Cost": "28380.98291969184" },
		checked: ["P Nom Extendable"],
	});
	// annuity(0.05, 10) * 170_000 + 4 * annuity(0.05, 25) * 150_000, and sqrt(0.9)
	await addComponent(page, network, {
		type: "StorageUnit",
		name: "battery",
		references: { Bus: "seville", Carrier: "battery" },
		fields: {
			"Capital Cost": "64587.252123665385",
			"Efficiency Store": "0.9486832980505138",
			"Efficiency Dispatch": "0.9486832980505138",
			"Max Hours": "4",
		},
		checked: ["P Nom Extendable"],
	});
	await saveVersion(page, "Quickstart 3: investment and storage");
	await expect(page.getByText("Saved v2.", { exact: true })).toBeVisible();
	await openNetworkPage(page, network);
	await page
		.getByRole("region", { name: "Components" })
		.getByRole("link", { name: "Generator 2" })
		.click();
	const chip = await revealCell(page, "solar", "p_max_pu");
	await chip
		.getByRole("button", { name: "Add series for p_max_pu of solar" })
		.click();
	await page
		.getByRole("dialog", { name: "solar · p_max_pu" })
		.getByRole("button", { name: "Load from CSV" })
		.click();
	const upload = page.getByRole("dialog", {
		name: "Load p_max_pu for solar",
	});
	const chooser = page.waitForEvent("filechooser");
	await upload.getByRole("button", { name: "Choose file" }).click();
	await (await chooser).setFiles(solar.path);
	await expect(
		upload.getByRole("combobox", { name: "Value column" }),
	).toContainText("solar");
	await upload.getByRole("button", { name: "Load 8,760 values" }).click();
	await expect(upload).toBeHidden({ timeout: 60_000 });
	await page.keyboard.press("Escape");
}

test("Quickstart 1, markets: built and solved in the UI, with the docs' dispatch, prices and flow", async ({
	page,
}, testInfo) => {
	test.setTimeout(240_000);
	// Arrange
	const network = "Markets";
	await buildQuickstart1(page, testInfo, network, ONE_HOUR);

	// Act
	await runToResults(page, network, 120_000);

	// Assert
	await expect(
		page
			.getByRole("banner")
			.getByText(/^Succeeded/)
			.first(),
	).toBeVisible();
	expectWithin(await objective(page), 39_450, 39_450 * OBJECTIVE);
	await solved(page, network, "Bus");
	expectWithin(await output(page, "zone_1", "marginal_price"), 19, 0.01);
	expectWithin(await output(page, "zone_2", "marginal_price"), 35, 0.01);
	await solved(page, network, "Generator");
	expectWithin(await output(page, "gen_1", "p"), 900, MW);
	expectWithin(await output(page, "gen_2", "p"), 1_100, MW);
	await solved(page, network, "Line");
	expectWithin(await output(page, "line_1", "p0"), 400, MW);
});

test("Quickstart 1 on a network with no time axis solves to the docs' objective", async ({
	page,
}, testInfo) => {
	test.setTimeout(240_000);
	// Arrange
	const network = "Markets, no axis";
	await buildQuickstart1(page, testInfo, network);

	// Act
	await runToResults(page, network, 120_000);

	// Assert
	expectWithin(await objective(page), 39_450, 39_450 * OBJECTIVE);
});

test("Quickstart 2, power flow: the optimisation built and solved in the UI, with the docs' dispatch, prices and flows", async ({
	page,
}, testInfo) => {
	test.setTimeout(240_000);
	// Arrange
	await newProject(page, uniqueName(testInfo, "Quickstart 2"));
	const network = "Power flow";
	await newNetwork(page, network, ONE_HOUR);
	for (const zone of ["zone_1", "zone_2", "zone_3"]) {
		await addComponent(page, network, {
			type: "Bus",
			name: zone,
			fields: { "V Nom": "11" },
		});
	}
	for (const [load, zone, demand] of [
		["load_1", "zone_1", "50"],
		["load_2", "zone_2", "60"],
		["load_3", "zone_3", "300"],
	] as const) {
		await addComponent(page, network, {
			type: "Load",
			name: load,
			references: { Bus: zone },
			fields: { "P Set": demand },
		});
	}
	for (const [generator, zone, capacity, cost] of [
		["gen_A", "zone_1", "140", "7.5"],
		["gen_B", "zone_1", "285", "6"],
		["gen_C", "zone_2", "90", "14"],
		["gen_D", "zone_3", "85", "10"],
	] as const) {
		await addComponent(page, network, {
			type: "Generator",
			name: generator,
			references: { Bus: zone },
			fields: { "P Nom": capacity, "Marginal Cost": cost },
		});
	}
	for (const [line, from, to, rating, reactance] of [
		["line_1", "zone_1", "zone_2", "126", "0.02"],
		["line_2", "zone_1", "zone_3", "250", "0.02"],
		["line_3", "zone_2", "zone_3", "130", "0.01"],
	] as const) {
		await addComponent(page, network, {
			type: "Line",
			name: line,
			references: { Bus0: from, Bus1: to },
			fields: { X: reactance, R: "0.01", "S Nom": rating },
		});
	}
	await saveVersion(page, "Quickstart 2: power flow");

	// Act
	await runToResults(page, network, 120_000);

	// Assert
	expectWithin(await objective(page), 2_835, 2_835 * OBJECTIVE);
	await solved(page, network, "Bus");
	expectWithin(await output(page, "zone_1", "marginal_price"), 7.5, 0.01);
	expectWithin(await output(page, "zone_2", "marginal_price"), 11.25, 0.01);
	expectWithin(await output(page, "zone_3", "marginal_price"), 10, 0.01);
	await solved(page, network, "Generator");
	for (const [generator, dispatch] of [
		["gen_A", 50],
		["gen_B", 285],
		["gen_C", 0],
		["gen_D", 75],
	] as const) {
		expectWithin(await output(page, generator, "p"), dispatch, MW);
	}
	await solved(page, network, "Line");
	for (const [line, flow] of [
		["line_1", 126],
		["line_2", 159],
		["line_3", 66],
	] as const) {
		expectWithin(await output(page, line, "p0"), flow, MW);
	}
});

test("Quickstart 3, investment and storage: a year of hourly solar built and solved in the UI, with the docs' capacities @slow", async ({
	page,
}, testInfo) => {
	test.setTimeout(900_000);
	// Arrange
	const network = "Seville";
	await buildQuickstart3(page, testInfo, network);

	// Act
	await runToResults(page, network, 600_000);

	// Assert
	expectWithin(await objective(page), 5.1746e7, 5.1746e7 * OBJECTIVE);
	await solved(page, network, "Generator");
	expectWithin(
		await output(page, "solar", "p_nom_opt"),
		656.63,
		656.63 * CAPACITY,
	);
	await solved(page, network, "StorageUnit");
	expectWithin(
		await output(page, "battery", "p_nom_opt"),
		345.05,
		345.05 * CAPACITY,
	);
});
