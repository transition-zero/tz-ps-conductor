import { expect, test } from "@playwright/test";

test("an earlier version opens read-only from the badge and restores as a new version", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `restore-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: project } });
	await request.post(`/api/projects/${project}/networks`, {
		data: { name: "zonal", framework: "PyPSA" },
	});
	await request.patch(`/api/projects/${project}/networks/zonal`, {
		data: { description: "Second version" },
	});
	const base = `/projects/${project}/networks/zonal`;
	const bar = page.getByRole("banner");
	await page.goto(base);

	// Act
	await bar.getByRole("button", { name: /^V2 · .+, open versions$/ }).click();
	await page.getByRole("menuitem", { name: /^v1/ }).click();
	await expect(
		bar.getByRole("button", { name: /^V1\b.*, read-only, open versions$/ }),
	).toBeVisible();
	await page.getByRole("button", { name: "Restore this version…" }).click();
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Restore", exact: true })
		.click();

	// Assert
	await expect(page.getByText("Saved v3")).toBeVisible();
	await expect(
		page.getByText("zonal is back to how v1 was. v2 stays in History."),
	).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`${base}$`));
	await expect(
		bar.getByRole("button", { name: /^V3 · .+, open versions$/ }),
	).toBeVisible();
});
