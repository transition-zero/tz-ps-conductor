import { expect, test } from "./support/fixtures";
import { cell, componentsUrl, editCell } from "./support/grid";
import { iberia, uniqueName } from "./support/seed";

test("a 500 shows the page and rail errors, and Try again recovers both", async ({
	page,
}) => {
	// Arrange
	await page.route("**/api/**", (route) =>
		route.fulfill({ status: 500, body: "" }),
	);
	await page.goto("/projects");
	const main = page.getByRole("main");
	const rail = page.getByRole("navigation", { name: "Projects" });
	await expect(main.getByText("Something went wrong")).toBeVisible();
	await expect(main.getByText("The server answered 500.")).toBeVisible();
	await expect(rail.getByText("Projects could not be loaded.")).toBeVisible();
	await page.unroute("**/api/**");

	// Act
	await main.getByRole("button", { name: "Try again" }).click();

	// Assert
	await expect(main.getByRole("heading", { name: "Projects" })).toBeVisible();
	await expect(rail.getByRole("button", { name: "New project" })).toBeVisible();
	await expect(rail.getByText("Projects could not be loaded.")).toBeHidden();
});

test("an unreachable API says the server could not be reached, and Try again recovers", async ({
	page,
}) => {
	// Arrange
	await page.route("**/api/**", (route) => route.abort("connectionrefused"));
	await page.goto("/projects");
	const main = page.getByRole("main");
	await expect(main.getByText("Something went wrong")).toBeVisible();
	await expect(
		main.getByText("The server could not be reached."),
	).toBeVisible();
	await page.unroute("**/api/**");

	// Act
	await main.getByRole("button", { name: "Try again" }).click();

	// Assert
	await expect(main.getByRole("heading", { name: "Projects" })).toBeVisible();
});

test("a 4xx without a problem document says what the server answered", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.route("**/api/**/networks/*", (route) =>
		route.request().method() === "GET"
			? route.fulfill({ status: 418, contentType: "text/plain", body: "" })
			: route.fallback(),
	);

	// Act
	await page.goto(
		`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}`,
	);

	// Assert
	const main = page.getByRole("main");
	await expect(main.getByText("Something went wrong")).toBeVisible();
	await expect(main.getByText("The server answered 418.")).toBeVisible();
	await expect(
		page.getByRole("navigation", { name: "Projects" }).getByRole("link", {
			name: project,
			exact: true,
		}),
	).toBeVisible();
});

test("a save the server fails with a 500 keeps the draft and says so", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	await editCell(page, "es-gas", "p_nom", "27000");
	await page.route("**/api/**/components:batch", (route) =>
		route.fulfill({ status: 500, body: "" }),
	);
	await page
		.getByRole("region", { name: "Draft" })
		.getByRole("button", { name: "Save version…" })
		.click();
	const dialog = page.getByRole("dialog", { name: "Save a new version" });

	// Act
	await dialog.getByRole("button", { name: "Save version" }).click();

	// Assert
	await expect(dialog.getByRole("alert")).toContainText(
		"Could not save the version. Try again.",
	);
	await expect(dialog).toContainText("Nothing was saved. Your draft is kept.");
	await page.unroute("**/api/**/components:batch");

	// Act
	await dialog.getByRole("button", { name: "Save version" }).click();

	// Assert
	await expect(dialog).toBeHidden();
	await expect(page.getByText("Saved v4.")).toBeVisible();
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("27,000");
});
