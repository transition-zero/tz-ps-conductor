import { expect, test } from "@playwright/test";

for (const [scheme, other, label] of [
	["light", "dark", "Dark"],
	["dark", "light", "Light"],
] as const) {
	test.describe(`in ${scheme}`, () => {
		test.use({ colorScheme: scheme });

		test(`the index follows the system, then switches to ${other}`, async ({
			page,
		}) => {
			// Arrange
			await page.goto("/");
			const html = page.locator("html");
			await expect(html).toHaveCSS("color-scheme", scheme);

			// Act
			await page.getByRole("button", { name: "Theme" }).click();
			await page.getByRole("radio", { name: label }).click();

			// Assert
			await expect(html).toHaveCSS("color-scheme", other);
		});
	});
}

test("the preview proxies /api to the backend", async ({ request }) => {
	// Act
	const response = await request.get("/api/capabilities");

	// Assert
	expect(response.ok()).toBe(true);
	expect(response.headers()["content-type"]).toContain("application/json");
});
