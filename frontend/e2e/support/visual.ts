import { expect, type Page, test } from "@playwright/test";

// Baselines are renders from the pinned Playwright image, so only the runs that use it
// set E2E_VISUAL: the CI job, and `make e2e-visual`, which drives that image's browser
// over a websocket. Any other host, Linux included, renders differently.
export const visualEnabled = process.env.E2E_VISUAL === "1";

const SERVER_TIMESTAMPS = [
	"time",
	'[col-id="created_at"]',
	'[col-id="updated_at"]',
	'[col-id="created"]',
	'[col-id="updated"]',
];

// A save with no message is described by the id of its request, which differs per run.
const REQUEST_DESCRIPTION = /^request urn:uuid:/;

export type Theme = "light" | "dark";

async function settle(page: Page) {
	await page.evaluate(() => document.fonts.ready);
	await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, {
		timeout: 15_000,
	});
}

export async function applyTheme(page: Page, theme: Theme) {
	await page.emulateMedia({ colorScheme: theme });
	await expect(page.locator("html")).toHaveClass(
		theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
	);
}

/** Screenshots the page in light then dark, as `<name>-light.png` and `<name>-dark.png`, off Linux asserting nothing. */
export async function expectScreen(page: Page, name: string) {
	if (!visualEnabled) {
		test.info().annotations.push({
			type: "visual skipped",
			description: `${name}: baselines are Linux renders; run make e2e-visual`,
		});
		return;
	}
	for (const theme of ["light", "dark"] as const) {
		await applyTheme(page, theme);
		await settle(page);
		await expect(page).toHaveScreenshot(`${name}-${theme}.png`, {
			mask: [
				...SERVER_TIMESTAMPS.map((selector) => page.locator(selector)),
				page.getByText(REQUEST_DESCRIPTION),
				// A date the app renders from a server timestamp, such as a version's in the History.
				page.locator("time"),
			],
		});
	}
}
