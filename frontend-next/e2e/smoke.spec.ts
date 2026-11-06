import { expect, test } from "@playwright/test";

for (const [scheme, other] of [
	["light", "dark"],
	["dark", "light"],
] as const) {
	test.describe(`in ${scheme}`, () => {
		test.use({ colorScheme: scheme });

		test(`the index offers the ${other} theme`, async ({ page }) => {
			// Act
			await page.goto("/");

			// Assert
			await expect(
				page.getByRole("button", { name: `Switch to ${other} theme` }),
			).toBeVisible();
		});
	});
}
