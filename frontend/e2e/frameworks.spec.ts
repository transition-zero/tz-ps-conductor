import { expect, test } from "./support/fixtures";
import { expectScreen } from "./support/visual";

const cell = (row: string, column: string) =>
	`[row-id="${row}"] [col-id="${column}"]`;

test("the Frameworks home lists PyPSA @visual", async ({ page }) => {
	// Act
	await page.goto("/frameworks");

	// Assert
	const main = page.getByRole("main");
	await expect(
		main.getByRole("heading", { name: "Frameworks", level: 1 }),
	).toBeVisible();
	await expect(main.getByText("1 framework installed")).toBeVisible();
	const row = main.getByRole("row").filter({ hasText: "PyPSA" });
	await expect(row.getByRole("gridcell")).toHaveText(["PyPSA", "1.3.0", "15"]);
	await expectScreen(page, "frameworks-home");
});

test("the framework page lists its component types with field counts, and a type opens", async ({
	page,
}) => {
	// Arrange
	await page.goto("/frameworks");

	// Act
	await page.getByRole("main").getByRole("link", { name: "PyPSA" }).click();

	// Assert
	const main = page.getByRole("main");
	await expect(page).toHaveURL("/frameworks/PyPSA");
	await expect(
		main.getByRole("heading", { name: "PyPSA", level: 1 }),
	).toBeVisible();
	await expect(main.getByRole("row")).toHaveCount(16);
	const generator = main.getByRole("row").filter({
		has: page.getByRole("link", { name: "Generator", exact: true }),
	});
	await expect(generator.getByRole("gridcell").last()).toHaveText("60");
	await main.getByPlaceholder("Filter component types…").fill("storage");
	await expect(main.getByRole("link", { name: "StorageUnit" })).toBeVisible();
	await expect(
		main.getByRole("link", { name: "Store", exact: true }),
	).toBeVisible();
	await expect(
		main.getByRole("link", { name: "Generator", exact: true }),
	).toBeHidden();

	// Act
	await main.getByRole("link", { name: "StorageUnit" }).click();

	// Assert
	await expect(page).toHaveURL(
		"/frameworks/PyPSA/component-types/storage_units",
	);
	await expect(
		main.getByRole("heading", { name: "StorageUnit", level: 1 }),
	).toBeVisible();
});

test("Generator's type page shows its fields, with units, defaults, facts and references @visual", async ({
	page,
}) => {
	// Act
	await page.goto("/frameworks/PyPSA/component-types/generators");

	// Assert
	const main = page.getByRole("main");
	await expect(
		main.getByRole("heading", { name: "Generator", level: 1 }),
	).toBeVisible();
	const fields = main.getByRole("region", { name: "Fields" });
	await expect(fields.locator(cell("p_nom", "unit"))).toHaveText("MW");
	await expect(fields.locator(cell("p_nom", "default"))).toHaveText("0");
	await expect(fields.locator(cell("p_nom_max", "default"))).toHaveText(
		"Infinity",
	);
	await expect(fields.locator(cell("p_nom_extendable", "default"))).toHaveText(
		"false",
	);
	await expect(fields.locator(cell("bus", "facts"))).toHaveText(
		/^Input\s?Required$/,
	);
	await expect(fields.locator(cell("bus", "references"))).toHaveText(
		/^Bus\s?required$/,
	);
	await expect(fields.locator(cell("p_nom", "facts"))).toHaveText(
		/^Input\s?Optional$/,
	);
	await expect(
		main.getByRole("region", { name: "Referenced by" }).getByRole("listitem"),
	).toHaveText(["Shape.idx"]);
	await expectScreen(page, "generator-type");

	// Act
	await fields.locator(cell("bus", "references")).getByRole("link").click();

	// Assert
	await expect(page).toHaveURL("/frameworks/PyPSA/component-types/buses");
	await expect(
		main.getByRole("heading", { name: "Bus", level: 1 }),
	).toBeVisible();
	const referencedBy = main.getByRole("region", { name: "Referenced by" });
	await expect(
		referencedBy.getByRole("link", { name: "Generator.bus" }),
	).toBeVisible();

	// Act
	await referencedBy.getByRole("link", { name: "Generator.bus" }).click();

	// Assert
	await expect(page).toHaveURL("/frameworks/PyPSA/component-types/generators");
});

test("Link's type page shows its port families", async ({ page }) => {
	// Act
	await page.goto("/frameworks/PyPSA/component-types/links");

	// Assert
	const families = page
		.getByRole("main")
		.getByRole("region", { name: "Port families" });
	const family = (name: string) =>
		families.getByRole("row").filter({
			has: page.getByRole("gridcell", { name, exact: true }),
		});
	await expect(family("bus").getByRole("gridcell")).toHaveText([
		"bus",
		"bus1",
		"^bus(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
		"Input",
		/^Bus\s?required$/,
	]);
	await expect(family("efficiency").getByRole("gridcell")).toHaveText([
		"efficiency",
		"efficiency",
		"^efficiency(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
		"Input",
		"—",
	]);
	await expect(family("p").getByRole("gridcell")).toHaveText([
		"p",
		"p1",
		"^p(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
		"Output",
		"—",
	]);
	await expect(
		family("bus").getByRole("link", { name: "Bus" }),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/buses");
});
