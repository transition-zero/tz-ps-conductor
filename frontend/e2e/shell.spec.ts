import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import {
	createNetwork,
	createProject,
	hourlyTimesteps,
	iberia,
	uniqueName,
} from "./support/seed";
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
	await expect.poll(() => railWidth(page)).toBe(0);

	// Act
	await page.reload();

	// Assert
	const show = page.getByRole("button", { name: "Show sidebar" });
	await expect(show).toHaveAttribute("aria-expanded", "false");
	await expect(page.getByRole("navigation", { name: "Projects" })).toBeHidden();
	expect(await railWidth(page)).toBe(0);
	await expect(page.getByRole("separator")).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	await show.click();
	await expect.poll(() => railWidth(page)).toBe(300);
	await expect(
		page.getByRole("navigation", { name: "Projects" }),
	).toBeVisible();
	await expect(page.getByRole("separator")).not.toHaveAttribute(
		"aria-disabled",
	);
});

for (const path of ["/nowhere/at-all", "/frameworks/pypsa"]) {
	test(`${path} shows Page not found in the shell, with a way back`, async ({
		page,
	}) => {
		// Arrange
		await page.goto(path);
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
}

test("the root crumb is a link to Projects, and nothing leads to Frameworks", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Crumbs");
	await createProject(request, { name: project });
	await page.goto("/projects");
	const trail = page.getByRole("navigation", { name: "breadcrumb" });
	await expect(trail.getByText("Projects")).toHaveAttribute(
		"aria-current",
		"page",
	);
	await expect(trail.getByRole("button")).toHaveCount(0);
	await expect(page.getByText("Frameworks")).toHaveCount(0);

	// Act
	await page
		.getByRole("navigation", { name: "Projects" })
		.getByRole("link", { name: project })
		.click();
	await trail.getByRole("link", { name: "Projects" }).click();

	// Assert
	await expect(page).toHaveURL(/\/projects$/);
	await expect(
		page.getByRole("main").getByRole("heading", { name: "Projects", level: 1 }),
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
		const item = rail
			.getByRole("listitem")
			.filter({ has: page.getByRole("link", { name: project, exact: true }) })
			.first();
		await expect(item.getByText("1 network", { exact: true })).toBeAttached();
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

test("a long network name stays on one line in the rail, inside it, with the whole name as its tooltip", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Iberia");
	const name = "minimum-capacity-factor-with-ramp-limits-and-storage-cycling";
	await createProject(request, { name: project });
	await createNetwork(request, project, {
		name,
		framework: "PyPSA",
		timesteps: hourlyTimesteps("2030-01-01T00:00", 24),
	});

	// Act
	await page.goto(
		`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(name)}`,
	);
	const rail = page.getByRole("navigation", { name: "Projects" });
	const link = rail.getByRole("link", { name });
	const label = link.getByText(name, { exact: true });
	await expect(label).toBeVisible();

	// Assert
	await expect(link).toHaveAttribute("title", name);
	const shape = await label.evaluate((element) => {
		const rail = element.closest("nav") as HTMLElement;
		const bounds = rail.getBoundingClientRect();
		const box = element.getBoundingClientRect();
		const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
		return {
			oneLine: box.height < lineHeight * 1.5,
			cutShort: element.scrollWidth > element.clientWidth,
			inside: box.left >= bounds.left && box.right <= bounds.right,
		};
	});
	expect(shape).toEqual({ oneLine: true, cutShort: true, inside: true });
});

test.describe("below the md breakpoint", () => {
	test.use({ viewport: { width: 700, height: 800 } });

	test("a rail row's name takes the tap, and its ... still opens the menu", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Narrow");
		const network = "narrow-base";
		await createProject(request, { name: project });
		await createNetwork(request, project, {
			name: network,
			framework: "PyPSA",
			timesteps: hourlyTimesteps("2030-01-01T00:00", 24),
		});
		await page.goto("/projects");
		const rail = page.getByRole("navigation", { name: "Projects" });

		// Act
		await rail.getByRole("link", { name: project, exact: true }).click();

		// Assert
		await expect(page).toHaveURL(`/projects/${encodeURIComponent(project)}`);
		await expect(page.getByRole("menu")).toBeHidden();

		// Act
		await rail.getByRole("link", { name: network, exact: true }).click();

		// Assert
		await expect(page).toHaveURL(
			`/projects/${encodeURIComponent(project)}/networks/${network}`,
		);
		await expect(page.getByRole("menu")).toBeHidden();

		// Act
		await rail.getByRole("button", { name: `${network} actions` }).click();

		// Assert
		await expect(page.getByRole("menu")).toBeVisible();
	});
});

test("a deep link scrolls its network's row into view in a long rail", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const prefix = uniqueName(testInfo, "Above");
	await Promise.all(
		Array.from({ length: 40 }, (_, index) =>
			createProject(request, {
				name: `${prefix} ${String(index).padStart(2, "0")}`,
			}),
		),
	);
	const project = `zz ${uniqueName(testInfo, "Last")}`;
	await createProject(request, { name: project });
	await createNetwork(request, project, {
		name: "Iberia 2030",
		framework: "PyPSA",
		timesteps: hourlyTimesteps("2030-01-01T00:00", 24),
	});

	// Act
	await page.goto(
		`/projects/${encodeURIComponent(project)}/networks/Iberia%202030`,
	);

	// Assert
	const rail = page.getByRole("navigation", { name: "Projects" });
	await expect(
		rail.getByRole("link", { name: "Iberia 2030" }),
	).toBeInViewport();
});
