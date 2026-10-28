import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { cell, componentsUrl } from "./support/grid";
import { iberia, uniqueName } from "./support/seed";
import { expectScreen } from "./support/visual";

const ADDED = /bg-success\//;

function draftBar(page: Page) {
	return page.getByRole("region", { name: "Draft" });
}

async function saveDraft(page: Page) {
	await draftBar(page).getByRole("button", { name: "Save version…" }).click();
	const dialog = page.getByRole("dialog", { name: "Save a new version" });
	await dialog.getByRole("button", { name: "Save version" }).click();
	await expect(dialog).toBeHidden();
}

async function pickReference(page: Page, field: string, name: string) {
	await page
		.getByRole("dialog")
		.first()
		.getByRole("combobox", { name: field, exact: true })
		.click();
	await page
		.getByRole("combobox", { name: `Find a name for ${field}` })
		.fill(name);
}

test.describe("Add a component", () => {
	test.use({ isolatedServer: true });

	test("the sheet puts the required fields first @visual", async ({
		page,
		request,
	}) => {
		// Arrange
		await iberia(request, { project: "Iberia", network: "Iberia 2030" });
		await page.goto(componentsUrl("Iberia", "Iberia 2030", "generators"));

		// Act
		await page.getByRole("button", { name: "Add generator" }).click();

		// Assert
		const sheet = page.getByRole("dialog", { name: "Add generator" });
		await expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(
			"New generator 1",
		);
		const labels = await sheet
			.getByRole("group")
			.filter({ has: page.getByRole("textbox").or(page.getByRole("combobox")) })
			.allInnerTexts();
		expect(labels[0]).toMatch(/^Name\s+required/);
		expect(labels[1]).toMatch(/^Bus\s+required/);
		await expect(sheet.getByRole("combobox", { name: "Bus" })).toHaveText(
			/Choose a bus/,
		);
		await expect(
			sheet.getByRole("region", { name: "Common fields" }),
		).toBeVisible();
		await expectScreen(page, "add-generator");
	});
});

test("Add puts a green row in the draft, warns of a dangling carrier, and the save adds it", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	await page.getByRole("button", { name: "Add generator" }).click();
	const sheet = page.getByRole("dialog", { name: "Add generator" });
	await sheet.getByRole("textbox", { name: "Name" }).fill("es-biomass");
	await pickReference(page, "Bus", "ES");
	await page.getByRole("option", { name: "ES", exact: true }).click();
	await pickReference(page, "Carrier", "biomass");
	await page.getByRole("option", { name: "Use “biomass”" }).click();
	await expect(
		sheet.getByText("No carrier named biomass — saving will warn, not refuse."),
	).toBeVisible();
	await sheet.getByRole("textbox", { name: "P Nom", exact: true }).fill("1200");

	// Act
	await sheet.getByRole("button", { name: "Add to draft" }).click();

	// Assert
	await expect(sheet).toBeHidden();
	const row = page.getByRole("main").locator('[row-id="es-biomass"]').first();
	await expect(row).toHaveClass(ADDED);
	await expect(cell(page, "es-biomass", "p_nom")).toHaveText("1,200");
	await expect(draftBar(page)).toContainText("1 unsaved change");
	const rail = page.getByRole("navigation", { name: "Projects" });

	// Act
	await saveDraft(page);

	// Assert
	const toast = page
		.locator("[data-sonner-toast]")
		.filter({ hasText: "Saved v4 · 1 warning." });
	await expect(toast.getByRole("listitem")).toHaveCount(1);
	await expect(toast.getByRole("listitem")).toContainText("biomass");
	await expect(row).not.toHaveClass(ADDED);
	await expect(cell(page, "es-biomass", "carrier")).toContainText("biomass");
	await expect(
		page.getByRole("main").getByText("13 components", { exact: true }),
	).toBeVisible();
	await expect(
		rail.getByRole("link", { name: "Generator 13 components" }),
	).toBeVisible();
});

test("Duplicate opens the sheet prefilled from the source under the next free name", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));

	// Act
	await page.getByRole("button", { name: "Duplicate es-gas" }).click();

	// Assert
	const sheet = page.getByRole("dialog", { name: /^Duplicate es-gas/ });
	await expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(
		"es-gas 2",
	);
	await expect(sheet.getByRole("combobox", { name: "Bus" })).toHaveText(/ES/);
	await expect(
		sheet.getByRole("textbox", { name: "P Nom", exact: true }),
	).toHaveValue("26000");
	await expect(
		sheet.getByRole("textbox", { name: "Marginal Cost", exact: true }),
	).toHaveValue("70");

	// Act
	await sheet.getByRole("button", { name: "Add to draft" }).click();

	// Assert
	await expect(
		page.getByRole("main").locator('[row-id="es-gas 2"]').first(),
	).toHaveClass(ADDED);
	await expect(cell(page, "es-gas 2", "p_nom")).toHaveText("26,000");
});

test.describe("Delete a bus with referrers", () => {
	test.use({ isolatedServer: true });

	test("lists the cascade, and the save removes every component in it @visual", async ({
		page,
		request,
	}) => {
		// Arrange
		await iberia(request, { project: "Iberia", network: "Iberia 2030" });
		await page.goto(componentsUrl("Iberia", "Iberia 2030", "buses"));

		// Act
		await page.getByRole("button", { name: "Delete PT" }).click();

		// Assert
		const dialog = page.getByRole("dialog", { name: "Delete bus PT?" });
		await expect(
			dialog.getByText(
				"Other components require PT. Deleting it deletes those too, in the same draft.",
			),
		).toBeVisible();
		await expect(dialog.getByRole("listitem")).toHaveText([
			/delete\s*Bus PT/,
			/delete\s*Generator pt-gas\s*bus/,
			/delete\s*Generator pt-hydro\s*bus/,
			/delete\s*Generator pt-solar\s*bus/,
			/delete\s*Generator pt-wind\s*bus/,
			/delete\s*Line es-pt\s*bus1/,
			/delete\s*Link es-fr\s*bus2/,
			/delete\s*Load pt-load\s*bus/,
		]);
		await expectScreen(page, "delete-cascade");

		// Act
		await dialog.getByRole("button", { name: "Delete 8 components" }).click();
		await expect(draftBar(page)).toContainText("1 unsaved change");
		await saveDraft(page);

		// Assert
		await expect(page.getByText("Saved v4.", { exact: true })).toBeVisible();
		await expect(page.getByText(/^(Also|Not) removed:/)).toHaveCount(0);
		await expect(page.getByRole("main").locator('[row-id="PT"]')).toHaveCount(
			0,
		);
		await page.goto(componentsUrl("Iberia", "Iberia 2030", "generators"));
		await expect(
			page.getByRole("main").getByText("8 components", { exact: true }),
		).toBeVisible();
		await expect(page.getByRole("main").locator('[row-id^="pt-"]')).toHaveCount(
			0,
		);
		await page.goto("/projects/Iberia/networks/Iberia%202030");
		const types = page.getByRole("region", { name: "Components" });
		await expect(types.getByRole("link", { name: "Line 1" })).toHaveCount(0);
		await expect(types.getByRole("link", { name: "Link 1" })).toHaveCount(0);
		await expect(types.getByRole("link", { name: "Load 2" })).toBeVisible();
	});
});

test("deleting a carrier only advisory references name asks a plain confirm", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "carriers"));

	// Act
	await page.getByRole("button", { name: "Delete coal" }).click();

	// Assert
	const dialog = page.getByRole("dialog", { name: "Delete carrier coal?" });
	await expect(
		dialog.getByText(
			"The delete joins your draft. Nothing is deleted until you save.",
		),
	).toBeVisible();
	await expect(dialog.getByRole("listitem")).toHaveText([
		/delete\s*Carrier coal/,
	]);
	await expect(
		dialog.getByText("Generator es-coal's carrier will name nothing."),
	).toBeVisible();

	// Act
	await dialog.getByRole("button", { name: "Delete 1 component" }).click();
	await saveDraft(page);

	// Assert
	await expect(page.getByRole("main").locator('[row-id="coal"]')).toHaveCount(
		0,
	);
	await page.goto(componentsUrl(project, network, "generators"));
	await expect(cell(page, "es-coal", "carrier")).toContainText("coal");
});

test("Delete in the right-click menu removes the rows selected in the grid", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	const main = page.getByRole("main");
	for (const row of ["es-coal", "fr-gas"]) {
		await main
			.locator(`[row-id="${row}"]`)
			.first()
			.getByRole("checkbox", { name: /toggle row selection/ })
			.click();
	}

	// Act
	await main
		.locator('[row-id="es-coal"] [col-id="name"]')
		.first()
		.click({ button: "right" });
	await page
		.getByRole("menu")
		.getByRole("menuitem", { name: "Delete 2 components" })
		.click();
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Delete 2 components" })
		.click();
	await saveDraft(page);

	// Assert
	await expect(main.getByText("10 components", { exact: true })).toBeVisible();
	await expect(main.locator('[row-id="es-coal"]')).toHaveCount(0);
	await expect(main.locator('[row-id="fr-gas"]')).toHaveCount(0);
});
