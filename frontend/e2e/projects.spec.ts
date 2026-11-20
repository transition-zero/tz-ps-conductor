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

const projectUrl = (project: string) =>
	`/projects/${encodeURIComponent(project)}`;

function countCreates(page: Page) {
	const creates: string[] = [];
	page.on("request", (sent) => {
		if (
			sent.method() === "POST" &&
			new URL(sent.url()).pathname === "/api/projects"
		) {
			creates.push(sent.url());
		}
	});
	return creates;
}

async function openNewProject(page: Page) {
	await page.goto("/projects");
	await page
		.getByRole("banner")
		.getByRole("button", { name: "New project" })
		.click();
	const dialog = page.getByRole("dialog", { name: "New project" });
	await expect(dialog.getByLabel("Name")).toHaveValue(/^New project \d+$/);
	return dialog;
}

test.describe("a warehouse of three projects", () => {
	test.use({ isolatedServer: true });

	test("Projects home lists the projects, _unassigned among them @visual", async ({
		page,
		request,
	}) => {
		// Arrange
		await createProject(request, {
			name: "Iberia 2030",
			description: "Spain and Portugal at 2030.",
		});
		await createProject(request, {
			name: "Coal phase-out",
			description: "Retire coal by 2035.",
		});
		await createProject(request, { name: "Scratch" });
		await createNetwork(request, "_unassigned", {
			name: "Loose",
			framework: "PyPSA",
			timesteps: hourlyTimesteps("2030-01-01T00:00", 24),
		});

		// Act
		await page.goto("/projects");

		// Assert
		const main = page.getByRole("main");
		await expect(main.getByText("4 projects").first()).toBeVisible();
		for (const project of [
			"_unassigned",
			"Coal phase-out",
			"Iberia 2030",
			"Scratch",
		]) {
			await expect(main.locator(`[row-id="${project}"]`)).toBeVisible();
		}
		const name = (project: string) =>
			main.locator(`[row-id="${project}"] [col-id="name"]`);
		await expect(name("_unassigned")).toHaveText("_unassigned");
		await expect(
			main.locator('[row-id="Coal phase-out"] [col-id="description"]'),
		).toHaveText("Retire coal by 2035.");
		await expect(
			main.locator('[row-id="Scratch"] [col-id="description"]'),
		).toHaveText("No description");
		await expectScreen(page, "projects-home");
	});
});

test.describe("New project", () => {
	test("a name taken since the dialog opened shows the 409 at the field", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const name = uniqueName(testInfo, "Taken");
		const dialog = await openNewProject(page);
		await createProject(request, { name });
		const field = dialog.getByLabel("Name");
		await field.fill(name);

		// Act
		await field.press("Enter");

		// Assert
		await expect(
			dialog.getByText(`project '${name}' already exists`),
		).toBeVisible();
		await expect(field).toHaveAttribute("aria-invalid", "true");
		await expect(dialog).toBeVisible();
	});

	const refusals: [string, string][] = [
		["North/South", "A name cannot contain /, ? or #"],
		["What?", "A name cannot contain /, ? or #"],
		["..", "A name cannot be . or .."],
		["   ", "Enter a name"],
		["_unassigned", "This name is reserved"],
	];
	for (const [name, message] of refusals) {
		test(`the client refuses "${name}" without asking the server`, async ({
			page,
		}) => {
			// Arrange
			const creates = countCreates(page);
			const dialog = await openNewProject(page);
			const field = dialog.getByLabel("Name");

			// Act
			await field.fill(name);
			await field.press("Enter");

			// Assert
			await expect(dialog.getByText(message)).toBeVisible();
			await expect(field).toHaveAttribute("aria-invalid", "true");
			await expect(dialog).toBeVisible();
			expect(creates).toHaveLength(0);
		});
	}

	test("a description's box holds three lines, scrolls from the fourth, and the dialog scrolls inside a short window", async ({
		page,
	}) => {
		// Arrange
		await page.setViewportSize({ width: 1280, height: 250 });
		const dialog = await openNewProject(page);
		const description = dialog.getByLabel("Description");
		const scrolls = () =>
			description.evaluate((box) => box.scrollHeight > box.clientHeight);

		// Act
		await description.fill("One\nTwo\nThree");

		// Assert
		expect(await scrolls()).toBe(false);

		// Act
		await description.fill("One\nTwo\nThree\nFour");

		// Assert
		expect(await scrolls()).toBe(true);
		const create = dialog.getByRole("button", { name: "Create project" });
		await expect(create).not.toBeInViewport();
		await dialog.getByLabel("Name").hover();
		await page.mouse.wheel(0, 1000);
		await expect(create).toBeInViewport({ ratio: 1 });
	});

	test("a name that needs escaping round-trips", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const name = uniqueName(testInfo, "50%25 RES + Việt Nam");
		const dialog = await openNewProject(page);
		const field = dialog.getByLabel("Name");
		await field.fill(name);

		// Act
		await field.press("Enter");

		// Assert
		await expect(page.getByText(`Created ${name}.`)).toBeVisible();
		await expect(page).toHaveURL(projectUrl(name));
		await page.reload();
		await expect(
			page.getByRole("main").getByRole("heading", { name, level: 1 }),
		).toBeVisible();
		await expect(
			page
				.getByRole("navigation", { name: "Projects" })
				.getByRole("link", { name, exact: true }),
		).toHaveAttribute("aria-current", "page");
		const listing = await (await request.get("/api/projects?limit=200")).json();
		expect(
			listing.items.map((project: { name: string }) => project.name),
		).toContain(name);
	});
});

test.describe("the project page", () => {
	test("renames the project from its actions, and describes it in place", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const before = uniqueName(testInfo, "Draft");
		const after = uniqueName(testInfo, "Final");
		await createProject(request, { name: before });
		await page.goto(projectUrl(before));
		const main = page.getByRole("main");
		const header = page.getByRole("banner");
		const rail = page.getByRole("navigation", { name: "Projects" });

		// Act
		await header.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Rename project…" }).click();
		const dialog = page.getByRole("dialog", { name: "Rename project" });
		await expect(dialog.getByLabel("Name")).toHaveValue(before);
		await dialog.getByLabel("Name").fill(after);
		await dialog.getByLabel("Name").press("Enter");

		// Assert
		await expect(dialog).toBeHidden();
		await expect(
			page.getByText(`Renamed ${before} to ${after}.`),
		).toBeVisible();
		await expect(page).toHaveURL(projectUrl(after));
		await expect(main.getByRole("heading", { name: after })).toBeVisible();
		await expect(
			rail.getByRole("link", { name: after, exact: true }),
		).toHaveAttribute("aria-current", "page");
		await expect(
			rail.getByRole("link", { name: before, exact: true }),
		).toHaveCount(0);

		// Act
		await header
			.getByRole("button", { name: "Edit description: No description" })
			.click();
		await header
			.getByRole("textbox", { name: "Description" })
			.fill("Kept after a reload.");
		await header.getByRole("textbox", { name: "Description" }).press("Enter");

		// Assert
		const description = header.getByRole("button", {
			name: "Edit description: Kept after a reload.",
		});
		await expect(description).toBeEnabled();
		await page.reload();
		await expect(description).toBeVisible();
	});

	test("a refused rename stays in its dialog, and a refused description reverts", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Held");
		const taken = uniqueName(testInfo, "Taken");
		await createProject(request, { name: project, description: "Before." });
		await page.goto(projectUrl(project));
		const main = page.getByRole("main");
		const header = page.getByRole("banner");
		await expect(main.getByRole("heading", { name: project })).toBeVisible();
		await createProject(request, { name: taken });

		// Act
		await header.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Rename project…" }).click();
		const dialog = page.getByRole("dialog", { name: "Rename project" });
		await dialog.getByLabel("Name").fill(taken);
		await dialog.getByLabel("Name").press("Enter");

		// Assert
		const field = dialog.getByLabel("Name");
		await expect(field).toHaveAttribute("aria-invalid", "true");
		await expect(field).toHaveAccessibleDescription(
			new RegExp(`project '${taken}' already exists`),
		);
		await expect(dialog).toBeVisible();
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toBeHidden();
		await expect(page).toHaveURL(projectUrl(project));
		await expect(main.getByRole("heading", { name: project })).toBeVisible();

		// Arrange
		const moved = uniqueName(testInfo, "Moved");
		const renamed = await request.patch(
			`/api/projects/${encodeURIComponent(project)}`,
			{
				data: { name: moved },
			},
		);
		expect(renamed.ok()).toBe(true);

		// Act
		await header
			.getByRole("button", { name: "Edit description: Before." })
			.click();
		await header.getByRole("textbox", { name: "Description" }).fill("After.");
		await header.getByRole("textbox", { name: "Description" }).press("Enter");

		// Assert
		await expect(page.getByText(`no project '${project}'`)).toBeVisible();
		await expect(
			header.getByRole("button", { name: "Edit description: Before." }),
		).toBeEnabled();
	});

	test.describe("of a seeded network", () => {
		test.use({ isolatedServer: true });

		test("lists the networks with their versions and statuses @visual", async ({
			page,
			request,
		}) => {
			// Arrange
			const { project } = await iberia(request, {
				project: "Iberia",
				network: "Iberia 2030",
			});
			await createNetwork(request, project, {
				name: "Empty day",
				framework: "PyPSA",
				timesteps: hourlyTimesteps("2030-06-01T00:00", 24),
			});

			// Act
			await page.goto(projectUrl(project));

			// Assert
			const main = page.getByRole("main");
			const cell = (network: string, column: string) =>
				main.locator(`[row-id="${network}"] [col-id="${column}"]`);
			await expect(cell("Iberia 2030", "version")).toHaveText(
				"v3 update series",
			);
			await expect(cell("Empty day", "version")).toHaveText(
				"v1 create network",
			);
			await expect(cell("Iberia 2030", "status")).toHaveText("not run");
			await expect(cell("Empty day", "status")).toHaveText("not run");
			await expect(cell("Iberia 2030", "framework")).toHaveText("PyPSA");
			await expectScreen(page, "project-networks");
		});
	});
});

test.describe("Delete project", () => {
	test("is held until the name is typed while the project holds networks", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Busy");
		await createProject(request, { name: project });
		await createNetwork(request, project, {
			name: "Kept",
			framework: "PyPSA",
			timesteps: hourlyTimesteps("2030-01-01T00:00", 2),
		});
		await page.goto(projectUrl(project));

		// Act
		await page.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Delete project" }).click();

		// Assert
		const dialog = page.getByRole("alertdialog", {
			name: `Delete ${project}?`,
		});
		await expect(
			dialog.getByText(`This deletes ${project} and its 1 network`),
		).toBeVisible();
		const confirm = dialog.getByRole("button", { name: "Delete" });
		await expect(confirm).toBeDisabled();
		await dialog
			.getByLabel(`Type ${project} to confirm`)
			.fill(project.toLowerCase());
		await expect(confirm).toBeDisabled();
		await dialog.getByLabel(`Type ${project} to confirm`).fill(project);
		await expect(confirm).toBeEnabled();
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toBeHidden();
		const stored = await request.get(
			`/api/projects/${encodeURIComponent(project)}`,
		);
		expect(stored.status()).toBe(200);
	});

	test("a project with networks deletes with them once the name is typed", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Busy");
		await createProject(request, { name: project });
		await createNetwork(request, project, {
			name: "Gone",
			framework: "PyPSA",
			timesteps: hourlyTimesteps("2030-01-01T00:00", 2),
		});
		await page.goto(projectUrl(project));

		// Act
		await page.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Delete project" }).click();
		const dialog = page.getByRole("alertdialog", {
			name: `Delete ${project}?`,
		});
		await dialog.getByLabel(`Type ${project} to confirm`).fill(project);
		await dialog.getByRole("button", { name: "Delete" }).click();

		// Assert
		await expect(page.getByText(`Deleted ${project}.`)).toBeVisible();
		await expect(page).toHaveURL(/\/projects$/);
		const main = page.getByRole("main");
		await expect(
			main.getByRole("heading", { name: "Projects", level: 1 }),
		).toBeVisible();
		await expect(main.locator(`[row-id="${project}"]`)).toHaveCount(0);
		await expect(
			page
				.getByRole("navigation", { name: "Projects" })
				.getByRole("link", { name: project, exact: true }),
		).toHaveCount(0);
		const stored = await request.get(
			`/api/projects/${encodeURIComponent(project)}`,
		);
		expect(stored.status()).toBe(404);
	});

	test("an empty project deletes from its page, with no stale row", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Empty");
		await createProject(request, { name: project });
		await page.goto("/projects");
		const main = page.getByRole("main");
		await expect(main.locator(`[row-id="${project}"]`)).toHaveCount(1);
		await main.locator(`[row-id="${project}"]`).getByRole("link").click();
		await expect(page).toHaveURL(projectUrl(project));

		// Act
		await page.getByRole("button", { name: "Project actions" }).click();
		await page.getByRole("menuitem", { name: "Delete project" }).click();
		const dialog = page.getByRole("alertdialog", {
			name: `Delete ${project}?`,
		});
		await expect(
			dialog.getByText(`${project} holds no networks.`),
		).toBeVisible();
		await dialog.getByRole("button", { name: "Delete" }).click();

		// Assert
		await expect(page.getByText(`Deleted ${project}.`)).toBeVisible();
		await expect(page).toHaveURL(/\/projects$/);
		await expect(
			main.getByRole("heading", { name: "Projects", level: 1 }),
		).toBeVisible();
		await expect(main.locator(`[row-id="${project}"]`)).toHaveCount(0);
		await expect(
			page
				.getByRole("navigation", { name: "Projects" })
				.getByRole("link", { name: project, exact: true }),
		).toHaveCount(0);
	});

	test("an empty project deletes from the tree, with no stale row", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Empty");
		await createProject(request, { name: project });
		await page.goto("/projects");
		const main = page.getByRole("main");
		const rail = page.getByRole("navigation", { name: "Projects" });
		await expect(main.locator(`[row-id="${project}"]`)).toHaveCount(1);
		await rail.getByRole("link", { name: project, exact: true }).hover();

		// Act
		await rail.getByRole("button", { name: `${project} actions` }).click();
		await page.getByRole("menuitem", { name: "Delete project" }).click();
		const dialog = page.getByRole("alertdialog", {
			name: `Delete ${project}?`,
		});
		await expect(
			dialog.getByText(`${project} holds no networks.`),
		).toBeVisible();
		await dialog.getByRole("button", { name: "Delete" }).click();

		// Assert
		await expect(page.getByText(`Deleted ${project}.`)).toBeVisible();
		await expect(main.locator(`[row-id="${project}"]`)).toHaveCount(0);
		await expect(
			rail.getByRole("link", { name: project, exact: true }),
		).toHaveCount(0);
		await expect(page).toHaveURL(/\/projects$/);
	});
});

test("New project creates once on a double Enter, toasts and selects it in the tree", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const name = uniqueName(testInfo, "Sandbox");
	const creates = countCreates(page);
	const dialog = await openNewProject(page);
	const field = dialog.getByLabel("Name");
	await field.fill(name);

	// Act
	await field.press("Enter");
	await field.press("Enter").catch(() => {});

	// Assert
	await expect(page.getByText(`Created ${name}.`)).toBeVisible();
	await expect(dialog).toBeHidden();
	await expect(page).toHaveURL(projectUrl(name));
	const rail = page.getByRole("navigation", { name: "Projects" });
	await expect(rail.getByRole("link", { name, exact: true })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(creates).toHaveLength(1);
	const listing = await (await request.get("/api/projects?limit=200")).json();
	expect(
		listing.items.filter((project: { name: string }) => project.name === name),
	).toHaveLength(1);
});
