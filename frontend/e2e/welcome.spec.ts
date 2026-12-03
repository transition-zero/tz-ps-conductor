import { expect, test } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

test("a first visit shows the welcome once, and Go to Home closes it for good", async ({
	page,
}) => {
	// Arrange
	await page.goto("/projects");
	const welcome = page.getByRole("dialog", { name: "Welcome to Conductor" });

	// Act
	await welcome.getByRole("button", { name: "Go to Home" }).click();
	await page.reload();

	// Assert
	await expect(page).toHaveURL(/\/$/);
	await expect(
		page.getByRole("heading", { name: "Home", level: 1 }),
	).toBeVisible();
	await expect(welcome).toBeHidden();
});
