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

test("custom constraints added, duplicated and edited in the shared form, saved and solved, read their binding and dual beside their expressions", async ({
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
	await main
		.getByRole("button", { name: "More ways to add custom constraints" })
		.click();
	await page.getByRole("menuitem", { name: "Add in a panel…" }).click();
	const added = page.getByRole("form", { name: "Add custom constraints" });
	await added.getByLabel("Name", { exact: true }).fill("wind_cap");
	await added
		.getByRole("textbox", { name: "expression" })
		.fill('sum(Generator[carrier="wind"].p) <= 150');
	await expect(added.getByText("Checks out")).toBeVisible();
	await added.getByRole("button", { name: "Add to draft" }).click();
	await saveVersion(page);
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
});
