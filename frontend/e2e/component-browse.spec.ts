import { readFile } from "node:fs/promises";
import { expect, test } from "./support/fixtures";
import { cell, componentsUrl, revealCell } from "./support/grid";
import { iberia, uniqueName } from "./support/seed";
import { expectScreen } from "./support/visual";

test.describe("a type opened from the tree", () => {
	test.use({ isolatedServer: true });

	test("shows set values in full ink, defaults muted, units, references and series @visual", async ({
		page,
		request,
	}) => {
		// Arrange
		await iberia(request, { project: "Iberia", network: "Iberia 2030" });
		await page.goto("/projects/Iberia/networks/Iberia%202030");
		const rail = page.getByRole("navigation", { name: "Projects" });
		await rail.getByRole("button", { name: "Expand Iberia 2030" }).click();

		// Act
		await rail.getByRole("link", { name: "Generator 12 components" }).click();

		// Assert
		await expect(page).toHaveURL(
			componentsUrl("Iberia", "Iberia 2030", "generators"),
		);
		const main = page.getByRole("main");
		await expect(
			main.getByRole("heading", { name: "Generator", level: 1 }),
		).toBeVisible();
		await expect(
			main.getByText("12 components", { exact: true }),
		).toBeVisible();
		await expect(
			main.getByRole("columnheader", { name: /^Capacity MW/ }),
		).toBeVisible();
		await expect(cell(page, "es-gas", "p_nom")).toHaveText("26,000");
		await expect(
			cell(page, "es-gas", "p_nom").locator(".text-muted-foreground"),
		).toHaveCount(0);
		await expect(
			cell(page, "es-coal", "p_nom").locator(".text-muted-foreground"),
		).toHaveText("0");
		await expect(
			cell(page, "es-gas", "p_nom_max").locator(".text-muted-foreground"),
		).toHaveText("Infinity");
		await expect(
			cell(page, "es-gas", "bus").getByRole("link", { name: "ES" }),
		).toHaveAttribute("href", componentsUrl("Iberia", "Iberia 2030", "buses"));
		await expect(
			rail.getByRole("link", { name: "Generator 12 components" }),
		).toHaveAttribute("aria-current", "page");
		await expectScreen(page, "generators-grid");

		// Act
		const series = await revealCell(page, "es-wind", "p_max_pu");

		// Assert
		await expect(
			series.getByRole("button", {
				name: "Open the p_max_pu series of es-wind",
			}),
		).toHaveText("Series · 24");
	});
});

test("the columns chosen persist across a reload, and Default columns restores them", async ({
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
	await main.getByRole("button", { name: "Columns 14 / 70" }).click();

	// Act
	await page.getByRole("checkbox", { name: "Show Efficiency" }).click();
	await page.keyboard.press("Escape");

	// Assert
	await expect(
		main.getByRole("button", { name: "Columns 13 / 70" }),
	).toBeVisible();
	await expect(
		main.getByRole("columnheader", { name: "Efficiency per unit" }),
	).toHaveCount(0);
	await page.reload();
	await expect(
		main.getByRole("button", { name: "Columns 13 / 70" }),
	).toBeVisible();
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("26,000");
	await expect(
		main.getByRole("columnheader", { name: "Efficiency per unit" }),
	).toHaveCount(0);

	// Act
	await main.getByRole("button", { name: "Columns 13 / 70" }).click();
	await page.getByRole("button", { name: "Default columns" }).click();

	// Assert
	await expect(
		main.getByRole("button", { name: "Columns 14 / 70" }),
	).toBeVisible();
});

test("the quick filter, a column sort and the CSV export work on the rows shown", async ({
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
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("26,000");

	// Act
	await main.getByPlaceholder("Filter rows…").fill("nuclear");

	// Assert
	await expect(main.locator("[row-id]")).toHaveCount(2);

	// Act
	const header = main.locator('[role="columnheader"][col-id="p_nom"]');
	await header.getByText("Capacity", { exact: true }).click();
	await header.getByText("Capacity", { exact: true }).click();

	// Assert
	await expect(main.locator('[row-id="fr-nuclear"]')).toHaveAttribute(
		"row-index",
		"0",
	);
	await expect(main.locator('[row-id="es-nuclear"]')).toHaveAttribute(
		"row-index",
		"1",
	);

	// Act
	const download = page.waitForEvent("download");
	await main.getByRole("button", { name: "Export" }).click();
	await page.getByRole("menuitem", { name: "CSV (selected columns)" }).click();

	// Assert
	const file = await (await download).path();
	const lines = (await readFile(file, "utf8")).trim().split(/\r?\n/);
	expect(lines).toHaveLength(3);
	expect(lines[0]).toMatch(/^"?name"?,/);
	expect(lines[1]).toMatch(/^"?fr-nuclear"?,/);
	expect(lines[2]).toMatch(/^"?es-nuclear"?,/);
});
