import { expect, test } from "./support/fixtures";
import { expectScreen } from "./support/visual";

test.describe("an empty warehouse", () => {
	test.use({ isolatedServer: true });

	test("/ redirects to Projects and renders the shell @visual", async ({
		page,
	}) => {
		// Act
		await page.goto("/");

		// Assert
		await expect(page).toHaveURL(/\/projects$/);
		const main = page.getByRole("main");
		await expect(
			main.getByRole("heading", { name: "Projects", level: 1 }),
		).toBeVisible();
		await expect(
			main.getByText("A project holds the networks you build and run."),
		).toBeVisible();
		const rail = page.getByRole("navigation", { name: "Projects" });
		await expect(
			rail.getByRole("link", { name: "<No Project>" }),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: /^Switch to (dark|light) theme$/ }),
		).toBeVisible();
		await expectScreen(page, "projects-home-empty");
	});
});

test("the theme survives a reload with no light frame", async ({ page }) => {
	// Arrange
	await page.emulateMedia({ colorScheme: "light" });
	await page.goto("/projects");
	await page.getByRole("button", { name: "Switch to dark theme" }).click();
	await expect(page.locator("html")).toHaveClass(/\bdark\b/);
	await page.addInitScript(() => {
		const frames: Record<string, boolean> = {};
		Object.assign(window, { themeFrames: frames });
		const dark = () => document.documentElement.classList.contains("dark");
		const observer = new MutationObserver(() => {
			if (document.body && !("body" in frames)) {
				frames.body = dark();
			}
			if (document.getElementById("app")?.firstChild) {
				frames.app = dark();
				observer.disconnect();
			}
		});
		observer.observe(document, { childList: true, subtree: true });
	});

	// Act
	await page.reload();

	// Assert
	await expect(
		page.getByRole("button", { name: "Switch to light theme" }),
	).toBeVisible();
	const frames = await page.evaluate(
		() => (window as unknown as { themeFrames: object }).themeFrames,
	);
	expect(frames).toEqual({ body: true, app: true });
});
