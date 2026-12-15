import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

test("creates a workflow, adds an input and saves it, then finds it saved", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `workflows-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await expect(
		await request.post("/api/projects", { data: { name: project } }),
	).toBeOK();
	await page.goto(`/projects/${project}`);

	// Act
	await page.getByRole("button", { name: "New workflow" }).click();
	const dialog = page.getByRole("dialog", { name: "New workflow" });
	await dialog.getByLabel("Name").fill("raise-gas");
	await dialog.getByRole("button", { name: "Create" }).click();
	const inputs = page.getByRole("group", { name: "Inputs" });
	await inputs.getByRole("button", { name: "Add input" }).click();
	await page.getByRole("menuitem", { name: "Number", exact: true }).click();
	await expect(page.getByText("Unsaved · 1 change")).toBeVisible();
	await page.getByRole("button", { name: "Save version" }).click();

	// Assert
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await expect(page).not.toHaveURL(/draft=/);
	await page.reload();
	await expect(
		inputs.getByRole("button", { name: "Input value" }),
	).toBeVisible();
	await expect(page.getByText(/Unsaved/)).toHaveCount(0);
});
