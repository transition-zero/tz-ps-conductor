import { expect, test } from "@playwright/test";

test("View all opens every network, 50 a page, and a search, a sort and page 2 narrow them", async ({
	page,
	request,
}) => {
	// Arrange
	const prefix = `listed-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: prefix } });
	for (let i = 1; i <= 51; i++) {
		const created = await request.post(`/api/projects/${prefix}/networks`, {
			data: {
				name: `${prefix}-${String(i).padStart(2, "0")}`,
				framework: "PyPSA",
				timesteps: ["t0"],
			},
		});
		expect(created.status()).toBe(201);
	}
	await page.goto("/");

	// Act
	await page
		.getByRole("region", { name: "Networks" })
		.getByRole("link", { name: "View all" })
		.click();

	// Assert
	await expect(page).toHaveURL("/networks");
	const table = page.getByRole("grid", { name: "Networks" });
	const first = table.locator('[role="row"][aria-rowindex="2"]');
	await expect(table.getByRole("row")).toHaveCount(51);
	await expect(page.getByText(/^1–50 of \d+$/)).toBeVisible();

	await page
		.getByRole("searchbox", { name: "Search networks" })
		.fill(prefix.toUpperCase());
	await expect(page).toHaveURL(`/networks?search=${prefix.toUpperCase()}`);
	await expect(page.getByText("1–50 of 51")).toBeVisible();

	await table.getByRole("columnheader", { name: /^Name/ }).click();
	await expect(page).toHaveURL(
		`/networks?search=${prefix.toUpperCase()}&sort=name`,
	);
	await expect(first).toContainText(`${prefix}-01`);

	await page.getByRole("link", { name: "Go to next page" }).click();
	await expect(page).toHaveURL(
		`/networks?search=${prefix.toUpperCase()}&sort=name&page=2`,
	);
	await expect(page.getByText("51–51 of 51")).toBeVisible();
	await expect(table.getByRole("row")).toHaveCount(2);
	await expect(first).toContainText(`${prefix}-51`);
});
