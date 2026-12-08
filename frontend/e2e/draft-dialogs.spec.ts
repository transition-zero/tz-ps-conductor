import { expect, type Locator, test } from "@playwright/test";

const create = (
	type: string,
	name: string,
	body: Record<string, unknown> = {},
) => ({ op: "create", type, name, body });

async function rightEdge(locator: Locator): Promise<number> {
	const box = await locator.boundingBox();
	if (box === null) throw new Error("The element is not visible.");
	return box.x + box.width;
}

test("a change to a component whose name cannot wrap stays inside the Discard dialog", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `dialogs-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	expect(
		(await request.post("/api/projects", { data: { name: project } })).ok(),
	).toBe(true);
	const created = await request.post(`/api/projects/${project}/networks`, {
		data: {
			name: "zonal",
			framework: "PyPSA",
			timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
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
					create("buses", "bus"),
					create("generators", "wind", {
						bus: "bus",
						carrier: "wind",
						p_nom: 200,
					}),
				],
			},
		},
	);
	expect(seeded.ok()).toBe(true);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(
		`/projects/${project}/networks/zonal/components/custom_constraints`,
	);
	const main = page.getByRole("main");
	await main
		.getByRole("button", { name: "More ways to add custom constraints" })
		.click();
	await page.getByRole("menuitem", { name: "Add in a panel…" }).click();
	const panel = page.getByRole("form", { name: "Add custom constraints" });
	await panel
		.getByLabel("Name", { exact: true })
		.fill("Levenmouth_demonstration_turbine_Fife_Energy_Park_wind_output_cap");
	await panel
		.getByRole("textbox", { name: "expression" })
		.fill('sum(Generator[carrier="wind"].p) <= 150');
	await expect(panel.getByText("Checks out")).toBeVisible();
	await panel.getByRole("button", { name: "Add to draft" }).click();

	// Act
	await main.getByRole("button", { name: "Discard", exact: true }).click();

	// Assert
	const dialog = page.getByRole("dialog", { name: "Discard the draft?" });
	await expect(dialog).toBeVisible();
	const edge = await rightEdge(dialog);
	for (const part of [
		dialog.getByRole("list", { name: "Changes to discard" }),
		dialog.getByRole("button", { name: "Discard changes" }),
	]) {
		expect(await rightEdge(part)).toBeLessThanOrEqual(edge);
	}
});
