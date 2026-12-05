import { expect, type Page, test } from "@playwright/test";

const create = (
	type: string,
	name: string,
	body: Record<string, unknown> = {},
) => ({ op: "create", type, name, body });

async function saveVersion(page: Page) {
	await page.getByRole("button", { name: "Save version" }).click();
	const save = page.getByRole("dialog", { name: "Save a new version" });
	await save.getByRole("button", { name: /^Save v/ }).click();
	await expect(save).toBeHidden();
}

async function openRowMenu(page: Page, row: string, item: string) {
	await page
		.locator(`[row-id="${row}"] [col-id="name"]`)
		.click({ button: "right" });
	await page.getByRole("menuitem", { name: item }).click();
}

async function moreWaysToAdd(page: Page, item: string) {
	await page
		.getByRole("main")
		.getByRole("button", { name: "More ways to add custom constraints" })
		.click();
	await page.getByRole("menuitem", { name: item }).click();
}

test("custom constraints added, edited in the grid and the form, duplicated and imported, saved and solved, read their summaries beside their expressions and a per-timestep one's cells in the side panel", async ({
	page,
	request,
}) => {
	// Setup, a solve and a reload outlast the default 30 s.
	test.setTimeout(120_000);

	// Arrange
	const project = `constraints-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	expect(
		(await request.post("/api/projects", { data: { name: project } })).ok(),
	).toBe(true);
	const created = await request.post(`/api/projects/${project}/networks`, {
		data: {
			name: "zonal",
			framework: "PyPSA",
			timesteps: ["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"],
		},
	});
	expect(created.ok()).toBe(true);
	const seeded = await request.post(
		`/api/projects/${project}/networks/zonal/components:batch`,
		{
			data: {
				title: "Seed",
				operations: [
					create("carriers", "wind"),
					create("carriers", "gas"),
					create("buses", "bus"),
					create("loads", "demand", { bus: "bus", p_set: 100 }),
					create("generators", "wind", {
						bus: "bus",
						carrier: "wind",
						p_nom: 200,
						marginal_cost: 0,
					}),
					create("generators", "gas", {
						bus: "bus",
						carrier: "gas",
						p_nom: 200,
						marginal_cost: 50,
					}),
				],
			},
		},
	);
	expect(seeded.ok()).toBe(true);
	const network = `/projects/${project}/networks/zonal`;
	await page.goto(`${network}/components/custom_constraints`);
	const main = page.getByRole("main");
	await moreWaysToAdd(page, "Add in a panel…");
	const added = page.getByRole("form", { name: "Add custom constraints" });
	await added.getByLabel("Name", { exact: true }).fill("wind_cap");
	await added
		.getByRole("textbox", { name: "expression" })
		.fill('sum(Generator[carrier="wind"].p) <= 100');
	await expect(added.getByText("Checks out")).toBeVisible();
	await added.getByRole("button", { name: "Add to draft" }).click();
	await saveVersion(page);
	const capped = page.locator('[row-id="wind_cap"] [col-id="expression"]');
	await capped.dblclick();
	const editor = page.locator(".ag-popup-editor").getByRole("textbox");
	await editor.fill('sum(Generator[carrier="wind"].p) <= 150');
	await editor.press("Enter");
	await expect(editor).toBeHidden();
	await expect(capped).toContainText('sum(Generator[carrier="wind"].p) <= 150');
	await openRowMenu(page, "wind_cap", "Duplicate…");
	const copy = page.getByRole("form", { name: "Duplicate wind_cap" });
	await expect(copy.getByLabel("Name", { exact: true })).toHaveValue(
		"wind_cap 2",
	);
	await copy
		.getByRole("textbox", { name: "expression" })
		.fill('sum(Generator[carrier="wind"].p) <= 180');
	await expect(copy.getByText("Checks out")).toBeVisible();
	await copy.getByRole("button", { name: "Add to draft" }).click();
	await openRowMenu(page, "wind_cap", "Edit…");
	const edit = page.getByRole("form", { name: "Edit wind_cap" });
	await edit
		.getByLabel("description", { exact: true })
		.fill("Wind's output cap");
	await expect(edit.getByText("Checks out")).toBeVisible();
	await edit.getByRole("button", { name: "Apply to draft" }).click();
	await moreWaysToAdd(page, "Import CSV…");
	const importing = page.getByRole("dialog", {
		name: "Import custom constraints",
	});
	const chooser = page.waitForEvent("filechooser");
	await importing.getByRole("button", { name: "Choose file" }).click();
	await (await chooser).setFiles({
		name: "constraints.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(
			[
				"name,expression,description",
				'hourly_supply,"sum(Generator.p, over=components) <= 150",Supply each hour',
			].join("\n"),
		),
	});
	await expect(importing.getByRole("status")).toHaveText("1 added");
	await importing
		.getByRole("button", { name: "Import 1 custom constraint" })
		.click();
	await expect(importing).toBeHidden();
	await expect(
		page.locator('[col-id="name"]').filter({ hasText: "hourly_supply" }),
	).toBeVisible();
	await saveVersion(page);
	await page.getByRole("button", { name: "Solve", exact: true }).click();
	const solve = page.getByRole("dialog", { name: "Solve zonal?" });
	await solve.getByRole("button", { name: "Solve", exact: true }).click();
	await expect(solve).toBeHidden();
	await expect(main.getByRole("button", { name: /^Succeeded · / })).toBeVisible(
		{ timeout: 60_000 },
	);

	// Act
	await page.goto(`${network}/components/custom_constraints`);

	// Assert
	const row = page.locator('[row-id="wind_cap"]');
	await expect(row.locator('[col-id="expression"]')).toHaveText(
		'sum(Generator[carrier="wind"].p) <= 150',
	);
	await expect(row.locator('[col-id="description"]')).toHaveText(
		"Wind's output cap",
	);
	await expect(row.locator('[col-id="result:binding"]')).toHaveText("Yes");
	await expect(row.locator('[col-id="result:dual"]')).toHaveText("-50");
	const copied = page.locator('[row-id="wind_cap 2"]');
	await expect(copied.locator('[col-id="expression"]')).toHaveText(
		'sum(Generator[carrier="wind"].p) <= 180',
	);
	await expect(copied.locator('[col-id="result:binding"]')).toHaveText("No");
	const hourly = page.locator('[row-id="hourly_supply"]');
	await expect(hourly.locator('[col-id="description"]')).toHaveText(
		"Supply each hour",
	);
	const value = hourly
		.locator('[col-id="result:value"]')
		.getByRole("button", { name: "3 cells" });
	await expect(value).toBeVisible();
	await expect(hourly.locator('[col-id="result:slack"]')).toHaveText("min 50");
	await expect(hourly.locator('[col-id="result:binding"]')).toHaveText(
		"0 of 3",
	);

	// Act
	await value.click();

	// Assert
	const cells = page
		.getByRole("region", { name: "hourly_supply" })
		.getByRole("grid", { name: "Cells of hourly_supply" });
	await expect(cells.locator(".ag-row")).toHaveCount(3);
	for (const [at, hour] of [
		"2030-01-01T00:00",
		"2030-01-01T01:00",
		"2030-01-01T02:00",
	].entries()) {
		const cell = cells.locator(`[row-id="${at}"]`);
		await expect(cell.locator('[col-id="cell"]')).toHaveText(hour);
		await expect(cell.locator('[col-id="value"]')).toHaveText("100");
		await expect(cell.locator('[col-id="slack"]')).toHaveText("50");
		await expect(cell.locator('[col-id="binding"]')).toHaveText("No");
	}
});
