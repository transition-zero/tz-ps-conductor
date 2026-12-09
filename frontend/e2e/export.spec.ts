import { expect, test } from "@playwright/test";

test("the network menu downloads zonal.nc from the export file route when the PyPSA NetCDF export finishes", async ({
	page,
	request,
}) => {
	test.setTimeout(60_000);

	// Arrange
	const project = `export-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await expect(
		await request.post("/api/projects", { data: { name: project } }),
	).toBeOK();
	await expect(
		await request.post(`/api/projects/${project}/networks`, {
			data: { name: "zonal", framework: "PyPSA", timesteps: ["t0"] },
		}),
	).toBeOK();
	await page.goto(`/projects/${project}/networks/zonal`);
	await page.getByRole("button", { name: "Network menu" }).click();

	// Act
	const download = page.waitForEvent("download");
	await page.getByRole("menuitem", { name: /^Export as PyPSA NetCDF/ }).click();

	// Assert
	const file = await download;
	expect(file.suggestedFilename()).toBe("zonal.nc");
	expect(file.url()).toMatch(/\/api\/exports\/[^/]+\/file$/);
	expect(await file.failure()).toBeNull();
});
