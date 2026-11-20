import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { defineAxis } from "./support/build";
import { expect, test } from "./support/fixtures";
import {
	createNetwork,
	createProject,
	hourlyTimesteps,
	iberia,
	patchSeries,
	uniqueName,
	writeComponents,
} from "./support/seed";
import { expectScreen } from "./support/visual";

const projectUrl = (project: string) =>
	`/projects/${encodeURIComponent(project)}`;
const networkUrl = (project: string, network: string) =>
	`${projectUrl(project)}/networks/${encodeURIComponent(network)}`;

const OLD_PYPSA_FILE = resolve(
	import.meta.dirname,
	"../../backend/tests/fixtures/written_by_an_old_pypsa.nc",
);

function definition(scope: Locator, term: string) {
	return scope
		.locator("dt")
		.filter({ hasText: new RegExp(`^${term}$`) })
		.locator("xpath=following-sibling::dd[1]");
}

function timeAxis(page: Page) {
	return page.getByRole("region", { name: "Time axis" });
}

function inputSeries(page: Page) {
	return timeAxis(page).getByText(/^Input series /);
}

async function pickTimestep(
	page: Page,
	dialog: Locator,
	field: string,
	label: string,
) {
	await dialog.getByRole("combobox", { name: field }).click();
	await expect(
		page.getByRole("combobox", { name: "Find a timestep" }).last(),
	).toBeFocused();
	await page.keyboard.type(label);
	await page.keyboard.press("Enter");
	await expect(dialog.getByRole("combobox", { name: field })).toHaveText(label);
}

async function openNewNetwork(page: Page, project: string) {
	await page.goto(projectUrl(project));
	await page
		.getByRole("banner")
		.getByRole("button", { name: "New network" })
		.click();
	const dialog = page.getByRole("dialog", { name: "New network" });
	await expect(dialog.getByLabel("Name")).toHaveValue(/^New network \d+$/);
	return dialog;
}

async function emptyNetwork(
	request: Parameters<typeof createProject>[0],
	project: string,
	network: string,
	count = 24,
) {
	await createProject(request, { name: project });
	await createNetwork(request, project, {
		name: network,
		framework: "PyPSA",
		timesteps: hourlyTimesteps("2030-01-01T00:00", count),
	});
}

test.describe("a new network", () => {
	test.use({ isolatedServer: true });

	test("with a defined time axis opens its page with the framework, v1 and the axis @visual", async ({
		page,
		request,
	}) => {
		// Arrange
		await createProject(request, { name: "Iberia" });
		const dialog = await openNewNetwork(page, "Iberia");
		await dialog.getByLabel("Name").fill("Winter week");
		await defineAxis(dialog, {
			start: "2030-01-01T00:00",
			step: "Hourly",
			length: "7",
			lengthUnit: "days",
		});
		await expect(dialog.getByRole("status")).toHaveText(
			"168 steps · 2030-01-01 00:00 to 2030-01-07 23:00",
		);

		// Act
		await dialog.getByRole("button", { name: "Create network" }).click();

		// Assert
		await expect(page.getByText("Created Winter week.")).toBeVisible();
		await expect(page).toHaveURL(networkUrl("Iberia", "Winter week"));
		const main = page.getByRole("main");
		await expect(
			main.getByRole("heading", { name: "Winter week", level: 1 }),
		).toBeVisible();
		await expect(page.getByRole("banner").getByText("PyPSA")).toHaveCount(0);
		await expect(
			main.getByRole("link", { name: "v1 create network" }),
		).toBeVisible();
		await expect(timeAxis(page).getByText(/ · 168 timesteps$/)).toBeVisible();
		await expect(
			timeAxis(page).getByText("2030-01-01 00:00", { exact: true }),
		).toBeVisible();
		await expect(
			timeAxis(page).getByText("2030-01-07 23:00", { exact: true }),
		).toBeVisible();
		await expect(timeAxis(page).getByText(/^Hourly · /)).toBeVisible();
		await expectScreen(page, "network-new");
	});
});

test("New network shows a taken name's 409 at the field", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Iberia");
	await createProject(request, { name: project });
	const dialog = await openNewNetwork(page, project);
	await createNetwork(request, project, {
		name: "Taken",
		framework: "PyPSA",
		timesteps: [],
	});
	const field = dialog.getByLabel("Name");
	await field.fill("Taken");

	// Act
	await dialog.getByRole("button", { name: "Create network" }).click();

	// Assert
	await expect(field).toHaveAttribute("aria-invalid", "true");
	await expect(field).toHaveAccessibleDescription(
		`network already exists for project '${project}', name 'Taken'`,
	);
	await expect(dialog).toBeVisible();
});

test("New network scrolls its fields at a short viewport and keeps its buttons in view", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Iberia");
	await createProject(request, { name: project });
	await page.setViewportSize({ width: 1280, height: 400 });

	// Act
	const dialog = await openNewNetwork(page, project);
	const lastField = dialog.getByRole("group", { name: "Time axis" });
	await expect(lastField).not.toBeInViewport({ ratio: 1 });
	await dialog.getByLabel("Name").hover();
	await page.mouse.wheel(0, 1000);

	// Assert
	await expect(lastField).toBeInViewport({ ratio: 1 });
	await expect(dialog.getByRole("button", { name: "Cancel" })).toBeInViewport();
	await expect(
		dialog.getByRole("button", { name: "Create network" }),
	).toBeInViewport();
	await page.mouse.wheel(0, -1000);
	await expect(dialog.getByLabel("Name")).toBeInViewport();
});

test("the description is edited in place and survives a reload", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Iberia");
	await emptyNetwork(request, project, "Day");
	await page.goto(networkUrl(project, "Day"));
	const header = page.getByRole("banner");

	// Act
	await header
		.getByRole("button", { name: "Edit description: No description" })
		.click();
	await header
		.getByRole("textbox", { name: "Description" })
		.fill("A day of hourly dispatch.");
	await header.getByRole("textbox", { name: "Description" }).press("Enter");

	// Assert
	await expect(page.getByText("Changed the description of Day.")).toBeVisible();
	await page.reload();
	await expect(
		header.getByRole("button", {
			name: "Edit description: A day of hourly dispatch.",
		}),
	).toBeVisible();
});

test.describe("Delete network", () => {
	test("from its page lands on the project, with no stale row", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		await emptyNetwork(request, project, "Doomed");
		await page.goto(networkUrl(project, "Doomed"));
		const rail = page.getByRole("navigation", { name: "Projects" });
		await expect(
			rail.getByRole("link", { name: "Doomed", exact: true }),
		).toBeVisible();

		// Act
		await page.getByRole("button", { name: "Network actions" }).click();
		await page.getByRole("menuitem", { name: "Delete network" }).click();
		await page
			.getByRole("alertdialog", { name: "Delete Doomed?" })
			.getByRole("button", { name: "Delete" })
			.click();

		// Assert
		await expect(page.getByText("Deleted Doomed.")).toBeVisible();
		await expect(page).toHaveURL(projectUrl(project));
		await expect(
			page.getByRole("main").locator('[row-id="Doomed"]'),
		).toHaveCount(0);
		await expect(
			rail.getByRole("link", { name: "Doomed", exact: true }),
		).toHaveCount(0);
		const stored = await request.get(
			`/api/projects/${encodeURIComponent(project)}/networks/Doomed`,
		);
		expect(stored.status()).toBe(404);
	});

	test("in a short window, its confirm scrolls between the warning and the buttons", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		await emptyNetwork(request, project, "Doomed");
		await page.goto(networkUrl(project, "Doomed"));
		await page.setViewportSize({ width: 1280, height: 100 });

		// Act
		await page.getByRole("button", { name: "Network actions" }).click();
		await page.getByRole("menuitem", { name: "Delete network" }).click();
		const dialog = page.getByRole("alertdialog", { name: "Delete Doomed?" });

		// Assert
		await expect(dialog.getByRole("button", { name: "Delete" })).toBeInViewport(
			{ ratio: 1 },
		);
		await dialog.getByRole("button", { name: "Delete" }).hover();
		await page.mouse.wheel(0, -1000);
		await expect(
			dialog.getByRole("heading", { name: "Delete Doomed?" }),
		).toBeInViewport({ ratio: 1 });
	});

	test("from the tree, with no stale row", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		await emptyNetwork(request, project, "Doomed");
		await createNetwork(request, project, {
			name: "Kept",
			framework: "PyPSA",
			timesteps: [],
		});
		await page.goto(projectUrl(project));
		const main = page.getByRole("main");
		const rail = page.getByRole("navigation", { name: "Projects" });
		await expect(main.locator('[row-id="Doomed"]')).toHaveCount(1);
		await rail.getByRole("link", { name: "Doomed", exact: true }).hover();

		// Act
		await rail.getByRole("button", { name: "Doomed actions" }).click();
		await page.getByRole("menuitem", { name: "Delete network" }).click();
		await page
			.getByRole("alertdialog", { name: "Delete Doomed?" })
			.getByRole("button", { name: "Delete" })
			.click();

		// Assert
		await expect(page.getByText("Deleted Doomed.")).toBeVisible();
		await expect(main.locator('[row-id="Doomed"]')).toHaveCount(0);
		await expect(main.locator('[row-id="Kept"]')).toHaveCount(1);
		await expect(
			rail.getByRole("link", { name: "Doomed", exact: true }),
		).toHaveCount(0);
		await expect(page).toHaveURL(projectUrl(project));
	});
});

test("the network page moves on with component and series edits", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Iberia");
	await emptyNetwork(request, project, "Day");
	await page.goto(networkUrl(project, "Day"));
	const main = page.getByRole("main");
	await expect(
		main.getByRole("link", { name: "v1 create network" }),
	).toBeVisible();
	await expect(inputSeries(page)).toHaveText("Input series None");

	// Act
	await writeComponents(request, project, "Day", {
		title: "Add Spain",
		operations: [
			{ op: "create", type: "buses", name: "ES", body: { v_nom: 400 } },
			{
				op: "create",
				type: "generators",
				name: "es-wind",
				body: { bus: "ES", p_nom: 100 },
			},
		],
	});
	await patchSeries(request, project, "Day", {
		generators: { p_max_pu: { "es-wind": Array(24).fill(0.5) } },
	});
	await page.reload();

	// Assert
	await expect(
		main.getByRole("link", { name: "v3 update series" }),
	).toBeVisible();
	await expect(inputSeries(page)).toHaveText("Input series 1 held");
	const components = main.getByRole("region", { name: "Components" });
	await expect(components.getByRole("link")).toHaveText([
		/^Bus\s*1\s*No series$/,
		/^Generator\s*1\s*1 series$/,
	]);
});

test.describe("Edit time axis", () => {
	test("replaces the axis of a network with no series", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		await emptyNetwork(request, project, "Day");
		await page.goto(networkUrl(project, "Day"));
		await page.getByRole("button", { name: "Edit time axis" }).click();
		const dialog = page.getByRole("dialog", { name: "Edit time axis" });
		await defineAxis(dialog, {
			start: "2030-06-01",
			step: "Daily",
			length: "7",
			lengthUnit: "days",
		});

		// Act
		await dialog.getByRole("button", { name: /^Replace/ }).click();

		// Assert
		await expect(
			page.getByText("Replaced the time axis of Day."),
		).toBeVisible();
		await expect(timeAxis(page).getByText(/ · 7 timesteps$/)).toBeVisible();
		await expect(
			timeAxis(page).getByText("2030-06-01 00:00", { exact: true }),
		).toBeVisible();
		await expect(
			timeAxis(page).getByText("2030-06-07 00:00", { exact: true }),
		).toBeVisible();
		await expect(page.getByRole("link", { name: /^v2 / })).toBeVisible();
	});

	test("slices the axis of a network whose series use it", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		await page.goto(networkUrl(project, network));
		await page.getByRole("button", { name: "Edit time axis" }).click();
		const dialog = page.getByRole("dialog", { name: "Edit time axis" });
		await expect(
			dialog.getByRole("list", { name: "Series in the way" }),
		).toHaveText(/es-wind · p_max_pu/);
		await pickTimestep(page, dialog, "From", "2030-01-01T06:00");
		await pickTimestep(page, dialog, "To (inclusive)", "2030-01-01T13:00");
		await expect(dialog.getByText(/^Keeps 8 of 24 timesteps/)).toBeVisible();

		// Act
		await dialog.getByRole("button", { name: "Slice to range" }).click();

		// Assert
		await expect(
			page.getByText(`Sliced ${network} to 8 timesteps.`),
		).toBeVisible();
		await expect(timeAxis(page).getByText(/ · 8 timesteps$/)).toBeVisible();
		await expect(
			timeAxis(page).getByText("2030-01-01 06:00", { exact: true }),
		).toBeVisible();
		await expect(inputSeries(page)).toHaveText("Input series 1 held");
		await page.goto(`${networkUrl(project, network)}/versions`);
		await page
			.getByRole("list", { name: "Versions" })
			.getByRole("listitem")
			.filter({ hasText: "update series" })
			.getByRole("button", { name: "Compare" })
			.click();
		const summary = page.getByRole("list", { name: "Summary" });
		await expect(summary).toContainText("Time axis");
		await expect(summary).toContainText(
			"Series: 0 added · 0 removed · 1 changed",
		);
	});
});

test.describe("version history", () => {
	test("lists the versions newest first, and shows one's summary", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		await page.goto(networkUrl(project, network));

		// Act
		await page.getByRole("link", { name: "v3 update series" }).click();

		// Assert
		const main = page.getByRole("main");
		await expect(
			main.getByRole("heading", { name: "Versions", level: 1 }),
		).toBeVisible();
		const versions = main.getByRole("list", { name: "Versions" });
		const names = await versions
			.getByRole("checkbox")
			.evaluateAll((boxes) =>
				boxes.map((box) => box.getAttribute("aria-label")),
			);
		expect(names).toEqual([
			"Select v3 update series",
			"Select v2 Seed the Iberian network",
			"Select v1 create network",
		]);
		await expect(versions.getByRole("listitem")).toHaveCount(3);
		await expect(versions.getByRole("listitem").nth(0)).toContainText(
			"current",
		);
		await expect(versions.getByRole("listitem").nth(2)).toContainText(
			"create network",
		);

		// Act
		await main.getByRole("button", { name: "Show v1 create network" }).click();

		// Assert
		const summary = page.getByRole("complementary", {
			name: "Version summary",
		});
		await expect(
			summary.getByRole("heading", { name: "v1 create network" }),
		).toBeVisible();
		await expect(definition(summary, "Components")).toHaveText("No components");
	});

	test("compares a version with the current one", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		await page.goto(`${networkUrl(project, network)}/versions`);
		const v1 = page
			.getByRole("list", { name: "Versions" })
			.getByRole("listitem")
			.filter({ hasText: "create network" });

		// Act
		await v1.getByRole("button", { name: "Compare" }).click();

		// Assert
		const main = page.getByRole("main");
		await expect(
			main.getByRole("heading", { name: "Compare versions", level: 1 }),
		).toBeVisible();
		await expect(main.getByRole("article", { name: "From" })).toContainText(
			"v1",
		);
		await expect(main.getByRole("article", { name: "To" })).toContainText("v3");
		const summary = main.getByRole("list", { name: "Summary" });
		await expect(summary.getByRole("listitem").first()).toHaveText("+28 added");
		await expect(summary).toContainText("Series: 1 added");

		// Act
		await page
			.getByRole("banner")
			.getByRole("button", { name: "Swap" })
			.click();

		// Assert
		await expect(main.getByRole("article", { name: "From" })).toContainText(
			"v3",
		);
		await expect(summary.getByRole("listitem").nth(1)).toHaveText(
			"−28 removed",
		);
	});

	test("restores an earlier version as a new one", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		await page.goto(`${networkUrl(project, network)}/versions`);
		const v2 = page
			.getByRole("list", { name: "Versions" })
			.getByRole("listitem")
			.filter({ hasText: "Seed the Iberian network" });
		await v2.getByRole("button", { name: "Restore…" }).click();
		const dialog = page.getByRole("dialog", { name: "Restore v2?" });
		await expect(dialog.getByLabel("Title")).toHaveValue(
			"Restore v2: Seed the Iberian network",
		);

		// Act
		await dialog.getByRole("button", { name: "Restore as v4" }).click();

		// Assert
		await expect(page.getByText("Restored v2 as v4.")).toBeVisible();
		await expect(page).toHaveURL(networkUrl(project, network));
		await expect(
			page.getByRole("link", {
				name: "v4 Restore v2: Seed the Iberian network",
			}),
		).toBeVisible();
		await expect(inputSeries(page)).toHaveText("Input series None");
		await expect(
			page
				.getByRole("region", { name: "Components" })
				.getByRole("link", { name: "Generator 12" }),
		).toBeVisible();
	});
});

test.describe("Save as new network", () => {
	test("copies the current version into another project from the menu", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		const target = uniqueName(testInfo, "Copies");
		await createProject(request, { name: target });
		await page.goto(networkUrl(project, network));
		await page.getByRole("button", { name: "Network actions" }).click();
		await page.getByRole("menuitem", { name: "Save as new network…" }).click();
		const dialog = page.getByRole("dialog", { name: "Save as new network" });
		await expect(dialog.getByLabel("Name")).toHaveValue(`${network} 2`);
		await dialog.getByRole("combobox", { name: "Project" }).click();
		await page.getByRole("option", { name: target }).click();
		await dialog.getByLabel("Name").fill("Iberia copy");

		// Act
		await dialog.getByRole("button", { name: "Save" }).click();

		// Assert
		await expect(
			page.getByText(`Created Iberia copy in ${target}.`),
		).toBeVisible();
		await expect(page).toHaveURL(networkUrl(target, "Iberia copy"));
		const main = page.getByRole("main");
		await expect(
			main.getByRole("link", { name: `${project} / ${network} v3` }),
		).toBeVisible();
		await expect(inputSeries(page)).toHaveText("Input series 1 held");
		await expect(
			main
				.getByRole("region", { name: "Components" })
				.getByRole("link", { name: "Generator 12" }),
		).toBeVisible();
	});

	test("copies a listed earlier version", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		await page.goto(`${networkUrl(project, network)}/versions`);
		await page
			.getByRole("list", { name: "Versions" })
			.getByRole("listitem")
			.filter({ hasText: "Seed the Iberian network" })
			.getByRole("button", { name: "Save as…" })
			.click();
		const dialog = page.getByRole("dialog", { name: "Save as new network" });
		await dialog.getByLabel("Name").fill("Before the wind");

		// Act
		await dialog.getByRole("button", { name: "Save" }).click();

		// Assert
		await expect(page).toHaveURL(networkUrl(project, "Before the wind"));
		await expect(
			page.getByRole("link", { name: `${project} / ${network} v2` }),
		).toBeVisible();
		await expect(inputSeries(page)).toHaveText("Input series None");
	});
});

test("Load a network imports a PyPSA file as the network's first version", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Imports");
	await createProject(request, { name: project });
	const dialog = await openNewNetwork(page, project);
	await dialog.getByRole("tab", { name: "Load a network" }).click();
	await dialog.getByLabel("Name").fill("Old writer");
	const chooser = page.waitForEvent("filechooser");
	await dialog
		.getByRole("button", { name: "Network file Choose file" })
		.click();
	await (await chooser).setFiles(OLD_PYPSA_FILE);

	// Act
	await dialog.getByRole("button", { name: "Import network" }).click();

	// Assert
	await expect(page).toHaveURL(networkUrl(project, "Old writer"), {
		timeout: 30_000,
	});
	const main = page.getByRole("main");
	await expect(
		main.getByRole("link", {
			name: "v1 Import written_by_an_old_pypsa.nc",
		}),
	).toBeVisible();
	const report = main.getByRole("status", {
		name: "Imported written_by_an_old_pypsa.nc",
	});
	await expect(report).toContainText("6 timesteps, 0 to 5");
	await expect(report).toContainText("No warnings");
	await expect(report.getByRole("listitem")).toHaveCount(11);
	await expect(timeAxis(page).getByText(/ · 6 timesteps$/)).toBeVisible();
	await report.getByRole("button", { name: "Dismiss" }).click();
	await expect(report).toBeHidden();
	await expect(
		main
			.getByRole("region", { name: "Components" })
			.getByRole("link", { name: "StorageUnit 1" }),
	).toBeVisible();
});

test("Run solves the network, keeps its solver log, and lands its results", async ({
	page,
	request,
}, testInfo) => {
	test.setTimeout(120_000);
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(networkUrl(project, network));
	await page.getByRole("button", { name: "Run…" }).click();
	const confirm = page.getByRole("alertdialog", { name: `Run ${network}?` });
	await expect(confirm.getByRole("combobox", { name: "Solver" })).toContainText(
		"highs",
	);

	// Act
	await confirm.getByRole("button", { name: "Run", exact: true }).click();

	// Assert
	const pill = page.getByRole("link", { name: /^(Queued|Running)/ });
	await expect(pill).toBeVisible();
	await expect(page.getByRole("button", { name: "Running…" })).toBeDisabled();
	await pill.click();
	const main = page.getByRole("main");
	const header = page.getByRole("banner");
	await expect(
		main.getByRole("heading", { name: "Optimize run of v3" }),
	).toBeVisible();
	await expect(
		header.getByRole("link", { name: `${project} / ${network}` }),
	).toBeVisible();
	await expect(main.getByRole("list", { name: "Timeline" })).toContainText(
		"Submitted",
	);
	await expect(header.getByText("Succeeded · objective 0")).toBeVisible({
		timeout: 60_000,
	});
	await main.getByRole("tab", { name: "Log" }).click();
	await expect(main.getByRole("log", { name: "Solver output" })).toContainText(
		"HiGHS",
	);
	await expect(main.getByRole("list", { name: "Timeline" })).toContainText(
		"Finished",
	);
	const output = main.getByRole("region", { name: "Output version" });
	await expect(output).toContainText("Solved from v3 update series");
	await output.getByRole("link", { name: "Components" }).click();
	await expect(
		main.getByRole("button", { name: "Open the p series of ES" }),
	).toHaveText("Series · 24");

	// Act
	await page
		.getByRole("navigation", { name: "breadcrumb" })
		.getByRole("link", { name: network, exact: true })
		.click();

	// Assert
	await expect(
		page.getByRole("link", { name: "v4 Optimize run of v3" }),
	).toBeVisible();
	await expect(
		page.getByRole("link", { name: "Succeeded · objective 0" }),
	).toBeVisible();
});
