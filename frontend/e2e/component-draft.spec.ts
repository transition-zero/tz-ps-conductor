import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { cell, componentsUrl, editCell, revealCell } from "./support/grid";
import { hourlyTimesteps, iberia, uniqueName } from "./support/seed";
import { expectScreen } from "./support/visual";

const DRAFTED = /\bbg-warning-accent\//;

function draftBar(page: Page) {
	return page.getByRole("region", { name: "Draft" });
}

function countBatches(page: Page) {
	const batches: string[] = [];
	page.on("request", (sent) => {
		if (
			sent.method() === "POST" &&
			new URL(sent.url()).pathname.endsWith("/components:batch")
		) {
			batches.push(sent.url());
		}
	});
	return batches;
}

// ag-grid renders only the columns in view; es-wind is the last of the six es- columns.
async function towardsWind(page: Page) {
	await cell(page, "3", "es-gas").click({ position: { x: 8, y: 8 } });
	await expect(async () => {
		await page.keyboard.press("ArrowRight");
		await expect(cell(page, "3", "es-wind")).toBeVisible({ timeout: 200 });
	}).toPass();
}

function countSeriesPatches(page: Page) {
	const patches: string[] = [];
	page.on("request", (sent) => {
		if (
			sent.method() === "PATCH" &&
			new URL(sent.url()).pathname.endsWith("/series")
		) {
			patches.push(sent.url());
		}
	});
	return patches;
}

async function openSave(page: Page) {
	await draftBar(page).getByRole("button", { name: "Save version…" }).click();
	return page.getByRole("dialog", { name: "Save a new version" });
}

test.describe("the draft", () => {
	test.use({ isolatedServer: true });

	test("holds number, bool, reference and reset edits, marks them, and survives a reload @visual", async ({
		page,
		request,
	}) => {
		// Arrange
		await iberia(request, { project: "Iberia", network: "Iberia 2030" });
		await page.goto(componentsUrl("Iberia", "Iberia 2030", "generators"));
		await expect(cell(page, "es-gas", "p_nom")).toHaveText("26,000");

		// Act
		await editCell(page, "es-gas", "p_nom", "27000");
		await page
			.getByRole("checkbox", { name: "P Nom Extendable of es-solar, default" })
			.click();
		await cell(page, "pt-gas", "bus")
			.getByRole("button", { name: "Choose Bus for pt-gas" })
			.click();
		await page.getByRole("option", { name: "ES", exact: true }).click();
		await editCell(page, "es-nuclear", "marginal_cost", "");
		await cell(page, "es-coal", "name").click();
		await page.keyboard.press("ArrowRight");

		// Assert
		await expect(draftBar(page)).toContainText("4 unsaved changes");
		await expect(cell(page, "es-gas", "p_nom")).toHaveText("27,000");
		await expect(
			page.getByRole("checkbox", { name: "P Nom Extendable of es-solar" }),
		).toBeChecked();
		await expect(cell(page, "pt-gas", "bus")).toContainText("ES");
		await expect(
			cell(page, "es-nuclear", "marginal_cost").getByText("0", { exact: true }),
		).toHaveClass(/\btext-muted-foreground\b/);
		for (const [row, column] of [
			["es-gas", "p_nom"],
			["es-solar", "p_nom_extendable"],
			["pt-gas", "bus"],
			["es-nuclear", "marginal_cost"],
		] as const) {
			await expect(cell(page, row, column)).toHaveClass(DRAFTED);
		}
		await expect(cell(page, "es-coal", "p_nom")).not.toHaveClass(DRAFTED);
		const rail = page.getByRole("navigation", { name: "Projects" });
		await expect(
			rail.getByRole("link", { name: "Iberia 2030 , unsaved changes" }),
		).toBeVisible();
		await expect(
			rail.getByRole("link", { name: /^Generator , unsaved changes/ }),
		).toBeVisible();
		await expectScreen(page, "generators-draft");

		// Act
		await page.reload();

		// Assert
		await expect(draftBar(page)).toContainText("4 unsaved changes");
		await expect(cell(page, "es-gas", "p_nom")).toHaveText("27,000");
		await expect(cell(page, "es-gas", "p_nom")).toHaveClass(DRAFTED);
	});

	test("a refused save marks the cell with the server's message, and Go to cell keeps the draft @visual", async ({
		page,
		request,
	}) => {
		// Arrange
		await iberia(request, { project: "Iberia", network: "Iberia 2030" });
		await page.goto(componentsUrl("Iberia", "Iberia 2030", "generators"));
		await editCell(page, "es-gas", "p_nom", "-900");
		await page.route("**/api/**/components:batch", (route) =>
			route.fulfill({
				status: 422,
				contentType: "application/problem+json",
				json: {
					type: "/problems/invalid-component-attributes",
					title: "Unprocessable Content",
					status: 422,
					detail: "operations[0]: the component's attributes are not valid",
					errors: [
						{
							location: "operations[0].p_nom",
							message: "Input should be greater than or equal to 0",
						},
					],
				},
			}),
		);
		const dialog = await openSave(page);

		// Act
		await dialog.getByRole("button", { name: "Save version" }).click();

		// Assert
		const alert = dialog.getByRole("alert");
		await expect(alert).toContainText("operations[0] · Generator es-gas");
		await expect(alert).toContainText(
			"p_nom: Input should be greater than or equal to 0",
		);
		await expectScreen(page, "save-refused");

		// Act
		await dialog.getByRole("button", { name: "Go to cell" }).click();

		// Assert
		await expect(dialog).toBeHidden();
		await expect(cell(page, "es-gas", "p_nom")).toHaveClass(
			/\bag-cell-focus\b/,
		);
		await expect(cell(page, "es-gas", "p_nom")).toContainText(
			"Refused: Input should be greater than or equal to 0",
		);
		await expect(draftBar(page)).toContainText("1 unsaved change");
	});
});

test("Save posts one batch titled as the user says, and the grid shows the saved values", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	const batches = countBatches(page);
	await page.goto(componentsUrl(project, network, "generators"));
	await editCell(page, "es-gas", "p_nom", "27000");
	await editCell(page, "pt-gas", "p_nom", "1500");
	const dialog = await openSave(page);
	const title = dialog.getByRole("textbox", { name: "Title" });
	await expect(title).toHaveValue("Edit 2 generators");
	await expect(dialog.getByRole("region", { name: "Changes" })).toContainText(
		/update\s*Generator es-gas\s*p_nom 26,000 → 27,000/,
	);
	await title.fill("Raise the gas fleet");

	// Act
	await dialog.getByRole("button", { name: "Save version" }).click();

	// Assert
	await expect(page.getByText("Saved v4.")).toBeVisible();
	await expect(dialog).toBeHidden();
	await expect(draftBar(page)).toBeHidden();
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("27,000");
	await expect(cell(page, "es-gas", "p_nom")).not.toHaveClass(DRAFTED);
	await expect(cell(page, "pt-gas", "p_nom")).toHaveText("1,500");
	expect(batches).toHaveLength(1);
	await page
		.getByRole("navigation", { name: "breadcrumb" })
		.getByRole("link", { name: network, exact: true })
		.click();
	await expect(
		page.getByRole("link", { name: "v4 Raise the gas fleet" }),
	).toBeVisible();
});

test("renaming a bus carries its generators' references after the save", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "buses"));
	await editCell(page, "FR", "name", "France");
	const dialog = await openSave(page);
	await expect(dialog.getByRole("region", { name: "Changes" })).toContainText(
		/renamed FR → France · references follow/,
	);

	// Act
	await dialog.getByRole("button", { name: "Save version" }).click();

	// Assert
	await expect(dialog).toBeHidden();
	await expect(
		page.getByRole("main").locator('[row-id="France"]'),
	).toBeVisible();
	await page.goto(componentsUrl(project, network, "generators"));
	await expect(
		cell(page, "fr-nuclear", "bus").getByRole("link", { name: "France" }),
	).toBeVisible();
	await expect(
		cell(page, "fr-gas", "bus").getByRole("link", { name: "France" }),
	).toBeVisible();
});

test("Discard empties the draft and puts the saved values back", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	await editCell(page, "es-gas", "p_nom", "27000");
	await expect(draftBar(page)).toContainText("1 unsaved change");

	// Act
	await draftBar(page).getByRole("button", { name: "Discard" }).click();
	await page
		.getByRole("alertdialog", { name: "Discard the draft?" })
		.getByRole("button", { name: "Discard changes" })
		.click();

	// Assert
	await expect(draftBar(page)).toBeHidden();
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("26,000");
	await page.reload();
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("26,000");
	await expect(draftBar(page)).toBeHidden();
});

// A transaction of the page's own on the drafts store, which holds back the draft's
// writes, as a slow disk does, until the returned release.
async function holdDraftStore(page: Page): Promise<() => Promise<void>> {
	await page.evaluate(
		() =>
			new Promise<void>((resolve, reject) => {
				const holder = window as unknown as { releaseDrafts?: boolean };
				holder.releaseDrafts = false;
				const open = indexedDB.open("conductor");
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const store = open.result
						.transaction("drafts", "readwrite")
						.objectStore("drafts");
					const spin = () => {
						if (!holder.releaseDrafts) {
							store.count().onsuccess = spin;
						}
					};
					spin();
					resolve();
				};
			}),
	);
	return async () => {
		await page.evaluate(() => {
			(window as unknown as { releaseDrafts?: boolean }).releaseDrafts = true;
		});
	};
}

test("Discard waits for the stored draft to empty, so a reload after it shows the saved values", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	await editCell(page, "es-gas", "p_nom", "27000");
	await expect(draftBar(page)).toContainText("1 unsaved change");
	await draftBar(page).getByRole("button", { name: "Discard" }).click();
	const dialog = page.getByRole("alertdialog", { name: "Discard the draft?" });
	const release = await holdDraftStore(page);

	// Act
	await dialog.getByRole("button", { name: "Discard changes" }).click();
	await expect(
		dialog.getByRole("button", { name: "Keep editing" }),
	).toBeDisabled();
	await release();
	// The open dialog hides the bar from role queries, so only its closing shows that
	// the discard is stored.
	await expect(dialog).toBeHidden();
	await expect(draftBar(page)).toBeHidden();
	await page.reload();

	// Assert
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("26,000");
	await expect(draftBar(page)).toBeHidden();
});

test("Edit opens the compact sheet, and Apply to draft writes each changed field", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	await page.getByRole("button", { name: "Edit es-nuclear" }).click();
	const sheet = page.getByRole("dialog", { name: "Edit es-nuclear" });
	const common = sheet.getByRole("region", { name: "Common fields" });
	await expect(
		common.getByRole("textbox", { name: "P Nom", exact: true }),
	).toHaveValue("7100");
	await expect(
		sheet.getByRole("textbox", { name: "P Nom Min", exact: true }),
	).toHaveCount(0);
	await sheet.getByRole("button", { name: "Show all 45 fields" }).click();
	await expect(
		sheet.getByRole("textbox", { name: "P Nom Min", exact: true }),
	).toBeVisible();
	await common
		.getByRole("textbox", { name: "P Nom", exact: true })
		.fill("8000");
	await common
		.getByRole("textbox", { name: "Marginal Cost", exact: true })
		.fill("12");

	// Act
	await sheet.getByRole("button", { name: "Apply to draft" }).click();

	// Assert
	await expect(sheet).toBeHidden();
	await expect(cell(page, "es-nuclear", "p_nom")).toHaveText("8,000");
	await expect(cell(page, "es-nuclear", "p_nom")).toHaveClass(DRAFTED);
	await expect(cell(page, "es-nuclear", "marginal_cost")).toContainText("12");
	await expect(cell(page, "es-nuclear", "marginal_cost")).toHaveClass(DRAFTED);
	await expect(draftBar(page)).toBeVisible();
	await expect(cell(page, "es-gas", "p_nom")).not.toHaveClass(DRAFTED);
});

test("a bool field flips with a click or Space, and resets to its default", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	const box = (name: string) =>
		page.getByRole("checkbox", {
			name: new RegExp(`^P Nom Extendable of ${name}(, default)?$`),
		});

	// Act
	await box("es-solar").click();

	// Assert
	await expect(box("es-solar")).toBeChecked();
	await expect(cell(page, "es-solar", "p_nom_extendable")).toHaveClass(DRAFTED);

	// Act
	await cell(page, "es-wind", "name").click();
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await expect(cell(page, "es-wind", "p_nom_extendable")).toHaveClass(
		/\bag-cell-focus\b/,
	);
	await page.keyboard.press("Space");

	// Assert
	await expect(box("es-wind")).toBeChecked();
	await expect(draftBar(page)).toContainText("2 unsaved changes");

	// Act
	await page
		.getByRole("button", {
			name: "Reset P Nom Extendable of es-solar to default",
		})
		.click();

	// Assert
	await expect(
		page.getByRole("checkbox", {
			name: "P Nom Extendable of es-solar, default",
		}),
	).not.toBeChecked();
	await expect(cell(page, "es-solar", "p_nom_extendable")).toContainText(
		"default",
	);
	await expect(draftBar(page)).toContainText("1 unsaved change");
});

test("a drag selects a rectangle of cells, which Ctrl+C copies", async ({
	page,
	context,
	request,
}, testInfo) => {
	// Arrange
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	await page.goto(componentsUrl(project, network, "generators"));
	await expect(cell(page, "es-wind", "p_nom")).toHaveText("30,000");

	// Act
	await cell(page, "es-wind", "name").hover();
	await page.mouse.down();
	await cell(page, "es-solar", "p_nom").hover();
	await page.mouse.up();
	await page.keyboard.press("ControlOrMeta+c");

	// Assert
	for (const [row, column] of [
		["es-wind", "name"],
		["es-wind", "p_nom"],
		["es-solar", "name"],
		["es-solar", "p_nom"],
	] as const) {
		await expect(cell(page, row, column)).toHaveClass(/\bdata-grid-range\b/);
	}
	await expect(cell(page, "es-gas", "name")).not.toHaveClass(
		/\bdata-grid-range\b/,
	);
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	expect(
		copied
			.split("\n")
			.map((line) => {
				const cells = line.split("\t");
				return [cells[0], cells.at(-1)];
			})
			.sort(),
	).toEqual([
		["es-solar", "25000"],
		["es-wind", "30000"],
	]);
});

test.describe("series", () => {
	test("Upload CSV in the series sheet replaces a series as a new version", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		const csv = testInfo.outputPath("wind.csv");
		await writeFile(
			csv,
			`p_max_pu\n${Array.from({ length: 24 }, (_, hour) => (hour % 2 === 0 ? "0.25" : "0.75")).join("\n")}\n`,
		);
		await page.goto(componentsUrl(project, network, "generators"));
		const chip = await revealCell(page, "es-wind", "p_max_pu");
		await chip
			.getByRole("button", { name: "Open the p_max_pu series of es-wind" })
			.click();
		const sheet = page.getByRole("dialog", { name: "es-wind · p_max_pu" });
		await expect(sheet.getByText("0.550417")).toBeVisible();
		await sheet.getByRole("button", { name: "Load CSV", exact: true }).click();
		const upload = page.getByRole("dialog", {
			name: "Load p_max_pu for es-wind",
		});
		const chooser = page.waitForEvent("filechooser");
		await upload.getByRole("button", { name: "Choose file" }).click();
		await (await chooser).setFiles(csv);
		await expect(
			upload.getByText(
				"No time column, so values were read in timestep order.",
			),
		).toBeVisible();

		// Act
		await upload.getByRole("button", { name: "Load 24 values" }).click();

		// Assert
		await expect(upload).toBeHidden();
		await expect(sheet.getByText("0.5", { exact: true })).toBeVisible();
		await expect(sheet.locator('[row-id="0"] [col-id="es-wind"]')).toHaveText(
			"0.25",
		);
		await page.goto(
			`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}`,
		);
		await expect(
			page.getByRole("link", { name: "v4 Load p_max_pu for es-wind" }),
		).toBeVisible();
	});

	test("Edit in grid holds a series draft, saved as one version", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		await page.goto(
			`${componentsUrl(project, network, "generators")}/series/p_max_pu`,
		);
		await expect(page).toHaveURL(/\/generators\/series\?attribute=p_max_pu/);
		await page.goto(
			`${componentsUrl(project, network, "generators")}/series?attribute=p_max_pu&name=es-`,
		);
		const main = page.getByRole("main");
		await expect(
			main.getByRole("heading", { name: "p_max_pu", level: 1 }),
		).toBeVisible();
		await expect(
			main.getByRole("columnheader", { name: /es-gas.*no series/ }),
		).toBeVisible();

		// Act
		await editCell(page, "3", "es-gas", "0.5");
		await towardsWind(page);
		await editCell(page, "4", "es-wind", "0.1");

		// Assert
		const bar = page.getByRole("region", { name: "Draft" });
		await expect(bar).toContainText("2 series changed");
		await expect(cell(page, "3", "es-gas")).toHaveText("0.5");
		await page.reload();
		await expect(bar).toContainText("2 series changed");

		// Act
		await bar.getByRole("button", { name: "Save version…" }).click();
		await page
			.getByRole("dialog", { name: "Save a new version" })
			.getByRole("button", { name: "Save version" })
			.click();

		// Assert
		await expect(page.getByText(/^Saved v\d+\.$/)).toBeVisible();
		await expect(bar).toBeHidden();
		await expect(
			main.getByRole("columnheader", { name: /es-gas/ }),
		).not.toContainText("no series");
		await expect(cell(page, "3", "es-gas")).toHaveText("0.5");
		await expect(cell(page, "2", "es-gas")).toHaveText("1");
		await towardsWind(page);
		await expect(cell(page, "4", "es-wind")).toHaveText("0.1");
	});

	test("Import a sheet writes every column of a wide CSV as one version", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		const csv = testInfo.outputPath("wide.csv");
		const rows = hourlyTimesteps("2030-01-01T00:00", 24).map(
			(timestep, hour) => `${timestep},${hour < 12 ? 0.4 : 0.6},0.9`,
		);
		await writeFile(
			csv,
			`timestep,es-gas [per unit],pt-gas [per unit]\n${rows.join("\n")}\n`,
		);
		await page.goto(
			`${componentsUrl(project, network, "generators")}/series?attribute=p_max_pu&name=gas`,
		);
		const main = page.getByRole("main");
		await main.getByRole("button", { name: "Import a sheet" }).click();
		const dialog = page.getByRole("dialog", { name: "Import p_max_pu" });
		const chooser = page.waitForEvent("filechooser");
		await dialog.getByRole("button", { name: "Choose file" }).click();
		await (await chooser).setFiles(csv);
		await expect(dialog.getByText("2 of 2 columns matched")).toBeVisible();
		const patches = countSeriesPatches(page);

		// Act
		await dialog.getByRole("button", { name: "Import 2 series" }).click();

		// Assert
		await expect(dialog).toBeHidden();
		await expect(
			main.getByRole("columnheader", { name: /es-gas/ }),
		).not.toContainText("no series");
		await expect(cell(page, "0", "es-gas")).toHaveText("0.4");
		await expect(cell(page, "0", "pt-gas")).toHaveText("0.9");
		await main
			.getByRole("textbox", { name: "Filter timesteps…" })
			.fill(" 23:00");
		await expect(cell(page, "23", "es-gas")).toHaveText("0.6");
		expect(patches).toHaveLength(1);
	});

	test("Copy from another series copies another component's series into this one", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		await page.goto(componentsUrl(project, network, "generators"));
		await cell(page, "es-coal", "name").click();
		await page
			.getByRole("button", { name: "Add series for marginal_cost of es-coal" })
			.click();
		await page
			.getByRole("dialog", { name: "es-coal · marginal_cost" })
			.getByRole("button", { name: "Copy another" })
			.click();
		const dialog = page.getByRole("dialog", {
			name: "Copy from another series",
		});
		await dialog.getByRole("checkbox", { name: "Any attribute" }).check();
		await expect(
			dialog.getByRole("combobox", { name: "Component", exact: true }),
		).toHaveText(/es-wind/);
		await expect(
			dialog.getByRole("combobox", { name: "Attribute" }),
		).toHaveText(/p_max_pu/);

		// Act
		await dialog.getByRole("button", { name: "Save as a new version" }).click();

		// Assert
		await expect(dialog).toBeHidden();
		const sheet = page.getByRole("dialog", { name: "es-coal · marginal_cost" });
		await expect(sheet.getByText("0.550417")).toBeVisible();
		await expect(sheet.locator('[row-id="0"] [col-id="es-coal"]')).toHaveText(
			"0.9",
		);
		await page.keyboard.press("Escape");
		await expect(
			page.getByRole("button", {
				name: "Open the marginal_cost series of es-coal",
			}),
		).toHaveText("Series · 24");
	});

	test("a generator added in the draft takes a profile, keeps it through a rename, and saves as one version with it", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const { project, network } = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2030",
		});
		const csv = testInfo.outputPath("profile.csv");
		await writeFile(
			csv,
			`p_max_pu\n${Array.from({ length: 24 }, (_, hour) => (hour % 2 === 0 ? "0.25" : "0.75")).join("\n")}\n`,
		);
		const batches = countBatches(page);
		const patches = countSeriesPatches(page);
		await page.goto(componentsUrl(project, network, "generators"));
		await page.getByRole("button", { name: "Add generator" }).click();
		const add = page.getByRole("dialog", { name: "Add generator" });
		await add.getByRole("textbox", { name: "Name" }).fill("es-solar-new");
		await add.getByRole("combobox", { name: "Bus", exact: true }).click();
		await page
			.getByRole("combobox", { name: "Find a name for Bus" })
			.fill("ES");
		await page.getByRole("option", { name: "ES", exact: true }).click();
		await add.getByRole("button", { name: "Add to draft" }).click();
		await expect(add).toBeHidden();
		const empty = await revealCell(page, "es-solar-new", "p_max_pu");
		await empty
			.getByRole("button", { name: "Add series for p_max_pu of es-solar-new" })
			.click();
		const sheet = page.getByRole("dialog", { name: "es-solar-new · p_max_pu" });
		await sheet.getByRole("button", { name: "Load CSV", exact: true }).click();
		const load = page.getByRole("dialog", {
			name: "Load p_max_pu for es-solar-new",
		});
		const chooser = page.waitForEvent("filechooser");
		await load.getByRole("button", { name: "Choose file" }).click();
		await (await chooser).setFiles(csv);
		await load.getByRole("button", { name: "Load 24 values" }).click();
		await expect(load).toBeHidden();
		await expect(
			sheet.locator('[row-id="1"] [col-id="es-solar-new"]'),
		).toHaveText("0.75");
		await sheet.getByRole("button", { name: "Done" }).click();
		await editCell(page, "es-solar-new", "name", "es-solar-big");
		await expect(draftBar(page)).toContainText(
			"1 unsaved change · 1 series changed",
		);

		// Act
		const dialog = await openSave(page);
		await dialog.getByRole("button", { name: "Save version" }).click();

		// Assert
		await expect(page.getByText("Saved v4.")).toBeVisible();
		await expect(draftBar(page)).toBeHidden();
		expect(batches).toHaveLength(1);
		expect(patches).toHaveLength(0);
		const held = await revealCell(page, "es-solar-big", "p_max_pu");
		await held
			.getByRole("button", { name: "Open the p_max_pu series of es-solar-big" })
			.click();
		const saved = page.getByRole("dialog", { name: "es-solar-big · p_max_pu" });
		await expect(
			saved.locator('[row-id="1"] [col-id="es-solar-big"]'),
		).toHaveText("0.75");
		await page.goto(
			`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}`,
		);
		await expect(page.getByRole("link", { name: /^v4 / })).toBeVisible();
		await expect(page.getByRole("link", { name: /^v5 / })).toHaveCount(0);
	});
});
