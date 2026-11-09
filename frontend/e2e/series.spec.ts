import type { APIRequestContext, Locator, Page } from "@playwright/test";
import type {
	NetworkSeriesIndex,
	NetworkSeriesItem,
	NetworkVersionPage,
} from "@tz-ps-composer/sdk/generated/model";
import { expect, test } from "./support/fixtures";
import { componentsUrl, revealCell } from "./support/grid";
import {
	createNetwork,
	hourlyTimesteps,
	iberia,
	patchSeries,
	uniqueName,
	writeComponents,
} from "./support/seed";

const WIND_PROFILE_FIRST = 0.9;

function networkPath(project: string, network: string) {
	return `/api/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}`;
}

async function versionCount(
	request: APIRequestContext,
	project: string,
	network: string,
) {
	const response = await request.get(
		`${networkPath(project, network)}/versions`,
	);
	return ((await response.json()) as NetworkVersionPage).items.length;
}

async function heldSeries(
	request: APIRequestContext,
	project: string,
	network: string,
	component: string,
) {
	const response = await request.get(
		`${networkPath(project, network)}/series/generators/p_max_pu/${component}`,
	);
	if (response.status() === 404) {
		return undefined;
	}
	expect(response.ok()).toBe(true);
	return ((await response.json()) as NetworkSeriesItem).values;
}

async function seriesIndex(
	request: APIRequestContext,
	project: string,
	network: string,
) {
	const response = await request.get(
		`${networkPath(project, network)}/series:index`,
	);
	return ((await response.json()) as NetworkSeriesIndex).series;
}

async function openSheet(
	page: Page,
	project: string,
	network: string,
	component: string,
) {
	await page.goto(componentsUrl(project, network, "generators"));
	const chip = await revealCell(page, component, "p_max_pu");
	await chip
		.getByRole("button", { name: `Open the p_max_pu series of ${component}` })
		.click();
	return page.getByRole("dialog", { name: `${component} · p_max_pu` });
}

function sheetCell(sheet: Locator, row: number, component: string) {
	return sheet.locator(`[row-id="${row}"] [col-id="${component}"]`);
}

async function editSheetCell(
	sheet: Locator,
	row: number,
	component: string,
	text: string,
) {
	await sheetCell(sheet, row, component).dblclick({
		position: { x: 8, y: 8 },
	});
	const editor = sheet.getByRole("textbox");
	await editor.fill(text);
	await editor.press("Enter");
	await expect(editor).toBeHidden();
}

async function seedTwoWinds(
	request: APIRequestContext,
	project: string,
	network: string,
) {
	await iberia(request, { project, network });
	await patchSeries(request, project, network, {
		generators: { p_max_pu: { "pt-wind": Array(24).fill(0.3) } },
	});
}

test.describe("the series sheet", () => {
	test("asks about unsaved edits before another write, and keeps, saves or discards them", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		const network = "Iberia 2030";
		await seedTwoWinds(request, project, network);
		const before = await versionCount(request, project, network);
		const sheet = await openSheet(page, project, network, "pt-wind");
		await editSheetCell(sheet, 0, "pt-wind", "0.7");
		await expect(sheetCell(sheet, 0, "pt-wind")).toHaveText("0.7");
		const guard = page.getByRole("alertdialog", {
			name: "Unsaved edits to pt-wind",
		});

		// Act
		await sheet
			.getByRole("button", { name: "Copy from another series" })
			.click();

		// Assert
		await expect(guard).toContainText(
			"1 cell of p_max_pu is in the series draft",
		);

		// Act
		await guard.getByRole("button", { name: "Cancel" }).click();

		// Assert
		await expect(guard).toBeHidden();
		await expect(
			page.getByRole("dialog", { name: "Copy from another series" }),
		).toBeHidden();
		await expect(sheetCell(sheet, 0, "pt-wind")).toHaveText("0.7");
		expect(await versionCount(request, project, network)).toBe(before);

		// Act
		await sheet
			.getByRole("button", { name: "Copy from another series" })
			.click();
		await guard.getByRole("button", { name: "Discard edits" }).click();

		// Assert
		const copy = page.getByRole("dialog", { name: "Copy from another series" });
		await expect(copy).toBeVisible();
		await copy.getByRole("button", { name: "Cancel" }).click();
		await expect(sheetCell(sheet, 0, "pt-wind")).toHaveText("0.3");
		await expect(
			page.getByRole("region", { name: "Series draft" }),
		).toBeHidden();
		expect(await versionCount(request, project, network)).toBe(before);
		expect((await heldSeries(request, project, network, "pt-wind"))?.[0]).toBe(
			0.3,
		);

		// Act
		await editSheetCell(sheet, 0, "pt-wind", "0.7");
		await sheet
			.getByRole("button", { name: "Copy from another series" })
			.click();
		await guard.getByRole("button", { name: "Save draft…" }).click();
		const save = page.getByRole("dialog", { name: "Save the series draft" });
		await save.getByRole("button", { name: "Save as a new version" }).click();

		// Assert
		await expect(save).toBeHidden();
		await expect(copy).toBeVisible();
		await copy.getByRole("button", { name: "Cancel" }).click();
		await expect(sheetCell(sheet, 0, "pt-wind")).toHaveText("0.7");
		const held = await heldSeries(request, project, network, "pt-wind");
		expect(held?.[0]).toBe(0.7);
		expect(held?.[1]).toBe(0.3);
		expect(await versionCount(request, project, network)).toBe(before + 1);
	});

	test("Copy from another series writes the source's values into this series as one version", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		const network = "Iberia 2030";
		await seedTwoWinds(request, project, network);
		const before = await versionCount(request, project, network);
		const source = await heldSeries(request, project, network, "es-wind");
		const sheet = await openSheet(page, project, network, "pt-wind");
		await sheet
			.getByRole("button", { name: "Copy from another series" })
			.click();
		const dialog = page.getByRole("dialog", {
			name: "Copy from another series",
		});
		await expect(
			dialog.getByRole("combobox", { name: "Component", exact: true }),
		).toHaveText(/es-wind/);

		// Act
		await dialog.getByRole("button", { name: "Save as a new version" }).click();

		// Assert
		await expect(dialog).toBeHidden();
		await expect(sheetCell(sheet, 0, "pt-wind")).toHaveText(
			String(WIND_PROFILE_FIRST),
		);
		expect(await heldSeries(request, project, network, "pt-wind")).toEqual(
			source,
		);
		expect(await versionCount(request, project, network)).toBe(before + 1);
	});

	test("Copy from another series fits a series from a network on a shorter axis", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		const network = "Iberia 2030";
		await seedTwoWinds(request, project, network);
		const other = "Iberia half day";
		await createNetwork(request, project, {
			name: other,
			framework: "PyPSA",
			timesteps: hourlyTimesteps("2030-01-01T00:00", 12),
		});
		await writeComponents(request, project, other, {
			operations: [
				{ op: "create", type: "carriers", name: "wind", body: {} },
				{ op: "create", type: "buses", name: "ES", body: { carrier: "wind" } },
				{
					op: "create",
					type: "generators",
					name: "half-wind",
					body: { bus: "ES", carrier: "wind" },
				},
			],
			title: "Seed the half-day network",
		});
		const source = Array.from({ length: 12 }, (_, index) => (index + 1) / 20);
		await patchSeries(request, project, other, {
			generators: { p_max_pu: { "half-wind": source } },
		});
		const before = await versionCount(request, project, network);
		const sheet = await openSheet(page, project, network, "pt-wind");
		await sheet
			.getByRole("button", { name: "Copy from another series" })
			.click();
		const dialog = page.getByRole("dialog", {
			name: "Copy from another series",
		});

		// Act
		await dialog.getByRole("combobox", { name: "Network" }).click();
		await expect(
			page.getByRole("option", { name: /Iberia half day/ }),
		).toContainText("12 timesteps, not 24");
		await page.getByRole("option", { name: /Iberia half day/ }).click();

		// Assert
		await expect(
			dialog.getByRole("combobox", { name: "Component", exact: true }),
		).toHaveText(/half-wind/);
		await expect(
			dialog.getByText("Fit to the network's timesteps"),
		).toBeVisible();
		await expect(
			dialog.getByText("the last 12 timesteps hold its last value").first(),
		).toBeVisible();

		// Act
		await dialog.getByRole("button", { name: "Save as a new version" }).click();

		// Assert
		await expect(dialog).toBeHidden();
		const held = await heldSeries(request, project, network, "pt-wind");
		expect(held).toEqual([...source, ...Array(12).fill(source[11])]);
		expect(await versionCount(request, project, network)).toBe(before + 1);
	});

	test("Remove series drops the series as one version", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const project = uniqueName(testInfo, "Iberia");
		const network = "Iberia 2030";
		await iberia(request, { project, network });
		const before = await versionCount(request, project, network);
		const sheet = await openSheet(page, project, network, "es-wind");
		await sheet.getByRole("button", { name: "Remove series" }).click();
		const confirm = page.getByRole("alertdialog", {
			name: "Remove the p_max_pu series of es-wind?",
		});

		// Act
		await confirm.getByRole("button", { name: "Remove series" }).click();

		// Assert
		await expect(
			page.getByText("Removed the p_max_pu series of es-wind."),
		).toBeVisible();
		await expect(sheet).toBeHidden();
		await expect(
			page.getByRole("button", { name: "Add series for p_max_pu of es-wind" }),
		).toBeVisible();
		expect(await heldSeries(request, project, network, "es-wind")).toBe(
			undefined,
		);
		const index = await seriesIndex(request, project, network);
		expect(index.generators?.p_max_pu?.["es-wind"]).toBeUndefined();
		expect(await versionCount(request, project, network)).toBe(before + 1);

		// Act
		await page
			.getByRole("button", { name: "Add series for p_max_pu of es-wind" })
			.click();

		// Assert
		await expect(
			page
				.getByRole("dialog", { name: "es-wind · p_max_pu" })
				.getByText("No series held."),
		).toBeVisible();
	});
});
