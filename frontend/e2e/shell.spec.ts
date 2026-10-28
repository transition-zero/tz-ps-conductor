import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { iberia, uniqueName } from "./support/seed";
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
			rail.getByRole("button", { name: "New project" }),
		).toBeVisible();
		await expect(rail.getByRole("link", { name: "<No Project>" })).toHaveCount(
			0,
		);
		await expect(
			page.getByRole("button", { name: /^Switch to (dark|light) theme$/ }),
		).toBeVisible();
		await expectScreen(page, "projects-home-empty");
	});
});

test("the shell renders before the listing resolves", async ({ page }) => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	await page.route(
		(url) => url.pathname === "/api/projects",
		async (route) => {
			await held;
			await route.continue();
		},
	);

	// Act
	await page.goto("/projects");

	// Assert
	await expect(
		page.getByRole("button", { name: "Hide sidebar" }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: /^Switch to (dark|light) theme$/ }),
	).toBeVisible();
	await expect(
		page.getByRole("status", { name: "Loading projects" }),
	).toBeVisible();
	await expect(
		page.getByRole("main").getByRole("status", { name: "Loading" }),
	).toBeVisible();
	release();
	await expect(
		page.getByRole("main").getByRole("heading", { name: "Projects", level: 1 }),
	).toBeVisible();
	await expect(
		page
			.getByRole("navigation", { name: "Projects" })
			.getByRole("button", { name: "New project" }),
	).toBeVisible();
});

async function railWidth(page: Page) {
	const box = await page.locator("aside").boundingBox();
	return Math.round(box?.width ?? 0);
}

test("a collapsed rail stays collapsed on reload, and expanding restores its last width", async ({
	page,
}) => {
	// Arrange
	await page.goto("/projects");
	const handle = page.getByRole("separator");
	const grip = await handle.boundingBox();
	if (grip === null) {
		throw new Error("The rail handle has no box.");
	}
	const x = grip.x + grip.width / 2;
	const y = grip.y + grip.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + 30, y, { steps: 5 });
	await page.mouse.move(x + 60, y, { steps: 5 });
	await page.mouse.up();
	await expect.poll(() => railWidth(page)).toBe(300);
	await page.getByRole("button", { name: "Hide sidebar" }).click();
	await expect.poll(() => railWidth(page)).toBe(56);

	// Act
	await page.reload();

	// Assert
	const show = page.getByRole("button", { name: "Show sidebar" });
	await expect(show).toHaveAttribute("aria-expanded", "false");
	await expect(page.getByRole("navigation", { name: "Projects" })).toBeHidden();
	expect(await railWidth(page)).toBe(56);
	await show.click();
	await expect.poll(() => railWidth(page)).toBe(300);
	await expect(
		page.getByRole("navigation", { name: "Projects" }),
	).toBeVisible();
});

test("an unknown path shows Page not found in the shell, with a way back", async ({
	page,
}) => {
	// Arrange
	await page.goto("/nowhere/at-all");
	const main = page.getByRole("main");
	await expect(main.getByText("Page not found")).toBeVisible();
	await expect(
		page.getByRole("navigation", { name: "Projects" }),
	).toBeVisible();

	// Act
	await main.getByRole("link", { name: "Go to Projects" }).click();

	// Assert
	await expect(page).toHaveURL(/\/projects$/);
	await expect(
		main.getByRole("heading", { name: "Projects", level: 1 }),
	).toBeVisible();
});

test("the section switcher moves between Projects and Frameworks", async ({
	page,
}) => {
	// Arrange
	await page.goto("/projects");
	const trail = page.getByRole("navigation", { name: "breadcrumb" });

	// Act
	await trail.getByRole("button", { name: "Projects" }).click();
	await page.getByRole("option", { name: "Frameworks" }).click();

	// Assert
	await expect(page).toHaveURL(/\/frameworks$/);
	await expect(
		page
			.getByRole("main")
			.getByRole("heading", { name: "Frameworks", level: 1 }),
	).toBeVisible();
	await expect(
		page.getByRole("navigation", { name: "Frameworks" }),
	).toBeVisible();
	await expect(page.getByRole("navigation", { name: "Projects" })).toBeHidden();

	// Act
	await trail.getByRole("button", { name: "Frameworks" }).click();
	await expect(
		page.getByRole("option", { name: "Frameworks (current)" }),
	).toBeVisible();
	await page.getByRole("option", { name: "Projects", exact: true }).click();

	// Assert
	await expect(page).toHaveURL(/\/projects$/);
	await expect(
		page.getByRole("main").getByRole("heading", { name: "Projects", level: 1 }),
	).toBeVisible();
	await expect(
		page.getByRole("navigation", { name: "Projects" }),
	).toBeVisible();
});

test.describe("the explorer tree", () => {
	test("lists a project's networks, then a network's saved types with the empty ones folded", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Tree"),
			network: uniqueName(testInfo, "Iberia"),
		});
		await page.goto("/projects");
		const rail = page.getByRole("navigation", { name: "Projects" });
		await expect(rail.getByRole("link", { name: project })).toBeVisible();

		// Act
		await rail.getByRole("button", { name: `Expand ${project}` }).click();

		// Assert
		await expect(rail.getByText("1 network", { exact: true })).toBeAttached();
		await expect(rail.getByRole("link", { name: network })).toBeVisible();

		// Act
		await rail.getByRole("button", { name: `Expand ${network}` }).click();

		// Assert
		const types = rail.getByRole("list", { name: `${network} types` });
		const saved = [
			["Bus", "3 components"],
			["Carrier", "8 components"],
			["Generator", "12 components"],
			["Line", "1 component"],
			["Link", "1 component"],
			["Load", "3 components"],
		];
		await expect(types.getByRole("link")).toHaveText(
			saved.map(([type, count]) => `${type}${count}`),
		);
		await expect(
			types.getByRole("link").filter({ hasText: /^StorageUnit/ }),
		).toHaveCount(0);

		// Act
		await types.getByRole("button", { name: "+ 9 empty types" }).click();

		// Assert
		await expect(types.getByRole("link")).toHaveCount(15);
		await expect(
			types.getByRole("link").filter({ hasText: /^StorageUnit/ }),
		).toHaveText("StorageUnit0 components");
	});

	test("the selection follows the route", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Follow"),
			network: uniqueName(testInfo, "Iberia"),
		});
		const rail = page.getByRole("navigation", { name: "Projects" });
		const projectLink = rail.getByRole("link", { name: project, exact: true });
		const networkLink = rail.getByRole("link", { name: network, exact: true });
		const generators = rail
			.getByRole("link")
			.filter({ hasText: /^Generator\d/ });

		// Act
		await page.goto(
			`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}/components/generators`,
		);

		// Assert
		await expect(generators).toHaveAttribute("aria-current", "page");
		await expect(networkLink).not.toHaveAttribute("aria-current", "page");
		await expect(projectLink).not.toHaveAttribute("aria-current", "page");

		// Act
		await page
			.getByRole("navigation", { name: "breadcrumb" })
			.getByRole("link", { name: network })
			.click();

		// Assert
		await expect(page).toHaveURL(
			`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}`,
		);
		await expect(networkLink).toHaveAttribute("aria-current", "page");
		await expect(generators).not.toHaveAttribute("aria-current", "page");

		// Act
		await page
			.getByRole("navigation", { name: "breadcrumb" })
			.getByRole("link", { name: project })
			.click();

		// Assert
		await expect(projectLink).toHaveAttribute("aria-current", "page");
		await expect(networkLink).not.toHaveAttribute("aria-current", "page");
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
