import {
	type APIRequestContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

async function networkWith(request: APIRequestContext, carriers: number) {
	const project = `grid-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: project } });
	await request.post(`/api/projects/${project}/networks`, {
		data: { name: "zonal", framework: "PyPSA" },
	});
	const base = `/projects/${project}/networks/zonal`;
	await request.post(`/api${base}/components:batch`, {
		data: {
			operations: [
				{ op: "create", type: "buses", name: "north", body: { v_nom: 380 } },
				...Array.from({ length: carriers }, (_, index) => ({
					op: "create",
					type: "carriers",
					name: `carrier ${String(index + 1).padStart(2, "0")}`,
					body: {},
				})),
			],
			title: "Rows",
		},
	});
	return base;
}

async function box(locator: Locator) {
	const found = await locator.boundingBox();
	if (found === null) throw new Error("not laid out");
	return found;
}

async function tick(page: Page, name: string) {
	await page
		.getByRole("row")
		.filter({ hasText: name })
		.getByRole("checkbox")
		.first()
		.check();
	await expect(
		page.getByRole("button", { name: "Clear selection" }),
	).toBeVisible();
}

test("on a short table the add row sits right under the last row, with or without the selection bar", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0);
	await page.goto(`${base}/components/buses`);
	const add = page.getByRole("button", { name: "Add a row" });
	const row = page
		.getByRole("grid", { name: "Buses" })
		.getByRole("row")
		.filter({ hasText: "north" })
		.first();
	await expect(row).toBeVisible();
	const last = await box(row);
	const under = last.y + last.height;
	const unticked = await box(add);

	// Act
	await tick(page, "north");

	// Assert
	expect(Math.abs(unticked.y - under)).toBeLessThanOrEqual(1);
	expect(Math.abs((await box(add)).y - under)).toBeLessThanOrEqual(1);
});

test("on a long table the add row stays at the foot, clear of the selection bar, and Enter on it scrolls to and focuses the new row", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 60);
	await page.goto(`${base}/components/carriers`);
	const grid = page.getByRole("grid", { name: "Carriers" });
	const add = page.getByRole("button", { name: "Add a row" });
	await expect(
		grid.getByRole("gridcell", { name: "carrier 01" }),
	).toBeVisible();
	const card = page.locator("[data-grid]");
	const cardBox = await box(card);
	const foot = await box(add);
	expect(foot.y + foot.height).toBeGreaterThan(cardBox.y + cardBox.height - 3);
	expect(foot.y + foot.height).toBeLessThanOrEqual(900);
	await tick(page, "carrier 01");
	const bar = await box(
		page.getByRole("button", { name: "Clear selection" }).locator(".."),
	);
	expect((await box(add)).y + (await box(add)).height).toBeLessThanOrEqual(
		bar.y,
	);

	// Act
	await add.focus();
	await page.keyboard.press("Enter");

	// Assert
	const focused = page.locator(":focus");
	await expect(focused).toHaveAttribute("col-id", "name");
	await expect(focused).toContainText("New carrier 1");
	const cell = await box(focused);
	const body = await box(card.locator(".ag-grid-viewport"));
	expect(cell.y).toBeGreaterThanOrEqual(body.y);
	expect(cell.y + cell.height).toBeLessThanOrEqual(body.y + body.height + 1);
});

test("on a one-row table a number filter opens in full, takes a second condition, and Escape closes it", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0);
	await page.goto(`${base}/components/buses`);
	const grid = page.getByRole("grid", { name: "Buses" });
	await expect(grid.getByRole("gridcell", { name: "north" })).toBeVisible();
	const header = grid.locator('.ag-header-cell[col-id="v_nom"]');
	await header.hover();

	// Act
	await header.locator(".ag-header-cell-filter-button").click();
	const popup = page.locator(".ag-filter");
	const values = popup.getByRole("spinbutton", { name: "Filter Value" });
	await values.first().fill("100");
	await popup.locator(".ag-radio-button-input").nth(1).check();
	await values.nth(1).fill("380");

	// Assert
	const shown = await box(popup);
	expect(shown.y + shown.height).toBeLessThanOrEqual(900);
	await expect(values.nth(1)).toBeInViewport({ ratio: 1 });
	await expect(grid.getByRole("gridcell", { name: "north" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(popup).toBeHidden();
	await expect(page.locator(":focus")).toBeAttached();
	expect(
		await page.evaluate(
			() =>
				document.activeElement?.closest('.ag-header-cell[col-id="v_nom"]') !==
				null,
		),
	).toBe(true);
});
