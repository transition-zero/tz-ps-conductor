import { expect, test } from "./support/fixtures";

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
	await expect(rail.getByRole("link", { name: "<No Project>" })).toBeVisible();
	await expect(rail.getByText("Projects could not be loaded.")).toBeHidden();
});
