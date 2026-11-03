import { expect, test } from "./support/fixtures";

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
		"bus2, bus3, …",
		"Input",
		/^Bus\s?required$/,
	]);
	await expect(family("efficiency").getByRole("gridcell")).toHaveText([
		"efficiency",
		"efficiency",
		"efficiency2, efficiency3, …",
		"Input",
		"—",
	]);
	await expect(family("p").getByRole("gridcell")).toHaveText([
		"p",
		"p1",
		"p2, p3, …",
		"Output",
		"—",
	]);
	await expect(
		family("bus").getByRole("link", { name: "Bus" }),
	).toHaveAttribute("href", "/frameworks/PyPSA/component-types/buses");
});
