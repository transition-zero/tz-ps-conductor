import { expect, test } from "@playwright/test";

test("View all opens every network, 50 a page, a search, a sort and page 2 narrow them, and three ticked are deleted", async ({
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

	await page.getByRole("link", { name: "Go to previous page" }).click();
	await expect(page.getByText("1–50 of 51")).toBeVisible();
	const doomed = ["01", "02", "03"].map((n) => `${prefix}-${n}`);
	for (const name of doomed) {
		await table
			.getByRole("row", { name: new RegExp(`${name}\\b`) })
			.getByRole("checkbox")
			.check();
	}
	await expect(page.getByRole("toolbar", { name: "Selected" })).toContainText(
		"3 selected",
	);
	await page.getByRole("button", { name: "Delete…" }).click();
	const deleted = Promise.all(
		doomed.map((name) =>
			page.waitForResponse(
				(response) =>
					response.request().method() === "DELETE" &&
					response.url().endsWith(`/networks/${name}`),
			),
		),
	);
	await page
		.getByRole("dialog", { name: "Delete 3 networks" })
		.getByRole("button", { name: "Delete" })
		.click();
	for (const response of await deleted) expect(response.status()).toBe(204);
	await expect(table.getByRole("row")).toHaveCount(49);
	await expect(first).toContainText(`${prefix}-04`);
	await page.reload();
	await expect(table.getByRole("row")).toHaveCount(49);
});

test("a width the user drags survives a sort", async ({ page, request }) => {
	// Arrange
	const project = `widths-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: project } });
	const created = await request.post(`/api/projects/${project}/networks`, {
		data: { name: `${project}-one`, framework: "PyPSA", timesteps: ["t0"] },
	});
	expect(created.status()).toBe(201);
	await page.goto("/networks");
	const grid = page.getByRole("grid", { name: "Networks" });
	await grid.getByRole("row").nth(1).waitFor();
	const header = (column: string) =>
		grid.locator(`.ag-header-cell[col-id="${column}"]`);
	const widthOf = (column: string) =>
		header(column).evaluate((cell) => Number.parseFloat(cell.style.width));
	const widen = async (column: string, by: number) => {
		const before = await widthOf(column);
		const grip = header(column).locator(".ag-header-cell-resize");
		const box = await grip.boundingBox();
		if (box === null) throw new Error(`${column} has no drag edge`);
		const y = box.y + box.height / 2;
		await page.mouse.move(box.x + box.width / 2, y);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2 + by, y, { steps: 8 });
		await page.mouse.up();
		await expect.poll(() => widthOf(column)).toBeGreaterThan(before + by / 2);
	};
	await widen("name", 60);
	await widen("project", 60);
	const dragged = {
		name: await widthOf("name"),
		project: await widthOf("project"),
	};

	// Act
	const sorted = page.waitForResponse(
		(response) =>
			/\/networks\?.*sort=project/.test(response.url()) &&
			response.request().resourceType() === "fetch",
	);
	await grid
		.getByRole("columnheader", { name: /^Project/ })
		.locator(".ag-header-cell-label")
		.click();
	await sorted;

	// Assert. The grid rebuilds its columns from the new sort, so a width it
	// reapplied there is already visible once the header reports the sort.
	await expect(page).toHaveURL(/sort=project/);
	await expect(header("project")).toHaveAttribute("aria-sort", "ascending");
	expect(await widthOf("name")).toBe(dragged.name);
	expect(await widthOf("project")).toBe(dragged.project);
});
