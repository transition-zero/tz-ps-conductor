import { expect, test } from "@playwright/test";

const create = (
	type: string,
	name: string,
	body: Record<string, unknown> = {},
) => ({ op: "create", type, name, body });

test("a custom constraint added in the draft, saved and solved, reads its binding and dual under Results", async ({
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
	// Wind is free and gas is not, so a cap on wind's output binds, and each MWh more of
	// it would save gas's marginal cost: a dual of -50, the sign linopy and PyPSA give a
	// binding `<=` row in a minimisation.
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
		.getByText("No custom constraints", { exact: true })
		.locator("..")
		.getByRole("button", { name: "Add constraint" })
		.click();
	const panel = page.getByRole("region", { name: "New custom constraint" });
	await panel.getByLabel("Name").fill("wind_cap");
	await panel
		.getByRole("combobox", { name: "Expression" })
		.fill('sum(Generator[carrier="wind"].p) <= 150');
	await expect(panel.getByText("Checks out")).toBeVisible();
	await panel.getByRole("button", { name: "Apply to draft" }).click();
	await page.getByRole("button", { name: "More ways to save" }).click();
	await page.getByRole("menuitem", { name: /Save version/ }).click();
	const save = page.getByRole("dialog", { name: "Save a new version" });
	await save.getByRole("button", { name: /^Save v/ }).click();
	await expect(save).toBeHidden();
	await page.getByRole("button", { name: "Solve", exact: true }).click();
	const solve = page.getByRole("dialog", { name: "Solve zonal?" });
	await solve.getByRole("button", { name: "Solve", exact: true }).click();
	await expect(solve).toBeHidden();
	await expect(
		main.getByRole("link", { name: "Succeeded", exact: true }),
	).toBeVisible({ timeout: 60_000 });

	// Act
	await page.goto(`${network}/components/custom_constraints`);

	// Assert
	await expect(page.getByRole("switch", { name: "Results" })).toBeChecked();
	const row = page.locator('[row-id="wind_cap"]');
	await expect(row.locator('[col-id="binding"]')).toHaveText("Yes");
	await expect(row.locator('[col-id="dual"]')).toHaveText("-50");
});
