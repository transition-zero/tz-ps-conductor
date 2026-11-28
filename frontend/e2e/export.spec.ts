import { expect, test } from "@playwright/test";

test("the network menu exports the network as PyPSA NetCDF and saves the file", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `export-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: project } });
	await request.post(`/api/projects/${project}/networks`, {
		data: { name: "zonal", framework: "PyPSA" },
	});
	await page.goto(`/projects/${project}/networks/zonal`);
	await page.getByRole("button", { name: "Network menu" }).click();

	// Act
	const download = page.waitForEvent("download");
	await page.getByRole("menuitem", { name: /^Export as PyPSA NetCDF/ }).click();

	// Assert
	expect((await download).suggestedFilename()).toBe("zonal.nc");
	await expect(page.getByText("Exported zonal.nc")).toBeVisible();
});
