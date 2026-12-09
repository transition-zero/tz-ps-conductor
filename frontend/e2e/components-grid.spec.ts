import {
	type APIRequestContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

async function networkWith(
	request: APIRequestContext,
	carriers: number,
	generators = 0,
	bodyOf: (index: number) => object = () => ({}),
) {
	const project = `grid-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const posted = async (path: string, data: object) =>
		expect(await request.post(path, { data })).toBeOK();
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: "zonal",
		framework: "PyPSA",
	});
	const base = `/projects/${project}/networks/zonal`;
	await posted(`/api${base}/components:batch`, {
		operations: [
			{ op: "create", type: "buses", name: "north", body: { v_nom: 380 } },
			...Array.from({ length: carriers }, (_, index) => ({
				op: "create",
				type: "carriers",
				name: `carrier ${String(index + 1).padStart(2, "0")}`,
				body: {},
			})),
			...Array.from({ length: generators }, (_, index) => ({
				op: "create",
				type: "generators",
				name: `generator ${String(index + 1).padStart(2, "0")}`,
				body: { bus: "north", ...bodyOf(index) },
			})),
		],
		title: "Rows",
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
	// The grid sizes itself to its rows once they have rendered.
	const gap = async () => {
		const last = await box(row);
		return Math.abs((await box(add)).y - (last.y + last.height));
	};
	await expect.poll(gap).toBeLessThanOrEqual(1);

	// Act
	await tick(page, "north");

	// Assert
	await expect.poll(gap).toBeLessThanOrEqual(1);
});

test("on a long table the add row stays at the foot under the selection bar, the last row scrolls clear of the bar, and Enter on the add row scrolls to and focuses the new row", async ({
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
	const footEnd = async () => {
		const foot = await box(add);
		return foot.y + foot.height;
	};
	await expect(async () => {
		const cardBox = await box(card);
		const end = await footEnd();
		expect(end).toBeGreaterThan(cardBox.y + cardBox.height - 3);
		expect(end).toBeLessThanOrEqual(900);
	}).toPass();
	await tick(page, "carrier 01");
	const bar = page
		.getByRole("button", { name: "Clear selection" })
		.locator("..");
	await expect(async () => {
		const cardBox = await box(card);
		const foot = await box(add);
		expect(foot.y + foot.height).toBeGreaterThan(
			cardBox.y + cardBox.height - 3,
		);
		const barBox = await box(bar);
		expect(barBox.y + barBox.height).toBeLessThanOrEqual(foot.y);
	}).toPass();
	await card.locator(".ag-grid-viewport").evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	await expect(async () => {
		const last = await box(grid.getByRole("gridcell", { name: "carrier 60" }));
		expect(last.y + last.height).toBeLessThanOrEqual((await box(bar)).y);
	}).toPass();

	// Act
	await add.focus();
	await page.keyboard.press("Enter");

	// Assert
	const focused = page.locator(":focus");
	await expect(focused).toHaveAttribute("col-id", "name");
	await expect(focused).toContainText("New carrier 1");
	await expect(async () => {
		const cell = await box(focused);
		const body = await box(card.locator(".ag-grid-viewport"));
		expect(cell.y).toBeGreaterThanOrEqual(body.y);
		expect(cell.y + cell.height).toBeLessThanOrEqual(body.y + body.height + 1);
	}).toPass();
});

test("on a table whose rows fit but end under the selection bar, the last row scrolls clear of the bar", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 18);
	await page.goto(`${base}/components/carriers`);
	const grid = page.getByRole("grid", { name: "Carriers" });
	const viewport = page.locator("[data-grid] .ag-grid-viewport");
	await expect(
		grid.getByRole("gridcell", { name: "carrier 01" }),
	).toBeVisible();
	expect(
		await viewport.evaluate(
			(element) => element.scrollHeight > element.clientHeight,
		),
	).toBe(false);
	await tick(page, "carrier 01");
	const bar = page
		.getByRole("button", { name: "Clear selection" })
		.locator("..");
	const last = grid.getByRole("gridcell", { name: "carrier 18" });
	expect((await box(last)).y + (await box(last)).height).toBeGreaterThan(
		(await box(bar)).y,
	);

	// Act
	await viewport.evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});

	// Assert
	await expect(async () => {
		const row = await box(last);
		expect(row.y + row.height).toBeLessThanOrEqual((await box(bar)).y);
	}).toPass();
});

test("on a one-row table a number filter opens in full, and Escape closes it and returns to its header", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0);
	await page.goto(`${base}/components/buses`);
	const grid = page.getByRole("grid", { name: "Buses" });
	await expect(grid.getByRole("gridcell", { name: "north" })).toBeVisible();
	await grid.locator('.ag-header-cell[col-id="v_nom"]').hover();
	const icon = page.getByRole("button", { name: "Filter v_nom" });

	// Act
	await icon.click();

	// Assert
	const popover = page.getByRole("dialog", { name: "Filter v_nom" });
	await expect(popover).toBeInViewport({ ratio: 1 });
	await expect(
		popover.getByRole("button", { name: "Clear filter" }),
	).toBeInViewport({ ratio: 1 });

	// Act
	await page.keyboard.press("Escape");

	// Assert
	await expect(popover).toBeHidden();
	await expect(icon).toBeFocused();
});

test("a number filter dragged by its handle, then a text filter, survive a reload, and the drag is one step of Back", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 10, (index) => ({
		p_nom: index * 100,
		carrier: index % 2 === 0 ? "wind" : "coal",
	}));
	await page.goto(`${base}/components/generators`);
	const grid = page.getByRole("grid", { name: "Generators" });
	const rows = grid.locator('.ag-cell[col-id="name"]');
	await expect(rows).toHaveCount(10);
	await grid.locator('.ag-header-cell[col-id="p_nom"]').hover();
	await page.getByRole("button", { name: "Filter p_nom", exact: true }).click();
	const popover = page.getByRole("dialog", { name: "Filter p_nom" });
	const thumb = popover.locator("[data-slot=slider-thumb]").first();
	const track = await box(popover.locator("[data-slot=slider-track]"));
	const from = await box(thumb);

	// Act
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(track.x + track.width * 0.5, from.y + 8, { steps: 12 });

	// Assert
	await expect(popover.getByText("5 of 10 rows")).toBeVisible();
	expect(new URL(page.url()).search).toBe("");

	// Act
	await page.mouse.up();

	// Assert
	await expect(rows).toHaveCount(5);

	// Act
	await page.goBack();

	// Assert
	await expect(rows).toHaveCount(10);
	expect(new URL(page.url()).search).toBe("");

	// Act
	await page.goForward();
	await expect(rows).toHaveCount(5);
	await page.keyboard.press("Escape");
	await expect(popover).toBeHidden();
	await grid.locator('.ag-header-cell[col-id="carrier"]').hover();
	await page.getByRole("button", { name: "Filter carrier" }).click();
	await page
		.getByRole("dialog", { name: "Filter carrier" })
		.getByRole("checkbox", { name: /^wind/ })
		.click();
	await expect(rows).toHaveText([
		"generator 06",
		"generator 08",
		"generator 10",
	]);
	await page.reload();

	// Assert
	await expect(rows).toHaveText([
		"generator 06",
		"generator 08",
		"generator 10",
	]);
	await expect(
		page.getByRole("list", { name: "Column filters" }).getByRole("listitem"),
	).toHaveCount(2);
});

test("a bound typed in a box, then a press on the slider's track, sets both ends", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 10, (index) => ({
		p_nom: index * 100,
	}));
	await page.goto(`${base}/components/generators`);
	const grid = page.getByRole("grid", { name: "Generators" });
	const rows = grid.locator('.ag-cell[col-id="name"]');
	await expect(rows).toHaveCount(10);
	await grid.locator('.ag-header-cell[col-id="p_nom"]').hover();
	await page.getByRole("button", { name: "Filter p_nom", exact: true }).click();
	const popover = page.getByRole("dialog", { name: "Filter p_nom" });
	const track = await box(popover.locator("[data-slot=slider-track]"));
	const minimum = popover.getByRole("textbox", { name: /^Minimum/ });
	const maximum = popover.getByRole("textbox", { name: /^Maximum/ });
	await minimum.fill("250");

	// Act
	await page.mouse.move(track.x + track.width * 0.75, track.y + 1);
	await page.mouse.down();
	await expect(maximum).not.toHaveValue("");
	await page.mouse.up();

	// Assert
	await expect(minimum).toHaveValue("250");
	await expect(maximum).not.toHaveValue("");
	await expect
		.poll(() =>
			JSON.parse(new URL(page.url()).searchParams.get("filter") ?? "null"),
		)
		.toEqual({ p_nom: { min: 250, max: expect.any(Number) } });
});

test("an editor whose cell scrolls out of the grid hides rather than draw over the header, and a key brings its cell back", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 60);
	await page.goto(`${base}/components/carriers`);
	const grid = page.getByRole("grid", { name: "Carriers" });
	const cell = grid.getByRole("gridcell", { name: "carrier 03" });
	await cell.dblclick();
	const editor = page.locator(".ag-popup-editor");
	const input = editor.getByRole("textbox");
	await expect(input).toBeFocused();
	await input.fill("carrier 03 x");
	const card = page.locator("[data-grid]");
	const header = card.locator(".ag-header");

	// Act
	await card.locator(".ag-grid-viewport").hover();
	await page.mouse.wheel(0, 200);

	// Assert
	await expect(async () => {
		const row = await box(cell);
		const top = await box(header);
		expect(row.y + row.height).toBeLessThanOrEqual(top.y + top.height);
	}).toPass();
	await expect(editor).toHaveCSS("opacity", "0");
	await expect(input).toBeFocused();
	await input.press("ArrowLeft");
	await expect(editor).toHaveCSS("opacity", "1");
	await expect(cell).toBeInViewport();
	await expect(input).toHaveValue("carrier 03 x");
	await input.press("Escape");
	await expect(editor).toBeHidden();
});

test("a click elsewhere that a hidden editor refuses brings its cell back with the reason", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 60);
	await page.goto(`${base}/components/carriers`);
	const grid = page.getByRole("grid", { name: "Carriers" });
	await grid.getByRole("gridcell", { name: "carrier 03" }).dblclick();
	const editor = page.locator(".ag-popup-editor");
	const input = editor.getByRole("textbox");
	await input.fill("carrier 05");
	const card = page.locator("[data-grid]");
	await card.locator(".ag-grid-viewport").hover();
	await page.mouse.wheel(0, 200);
	await expect(editor).toHaveCSS("opacity", "0");

	// Act
	await grid.getByRole("gridcell", { name: "carrier 12" }).click();

	// Assert
	await expect(editor).toHaveCSS("opacity", "1");
	await expect(editor.getByRole("alert")).toBeVisible();
	await expect(input).toHaveValue("carrier 05");
	await expect(input).toBeFocused();
});

test("an editor whose cell scrolls sideways under the pinned columns hides, and a key brings its cell back", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 1);
	await page.goto(`${base}/components/generators`);
	const grid = page.getByRole("grid", { name: "Generators" });
	const name = grid.getByRole("gridcell", { name: "generator 01" });
	const cell = grid.locator('.ag-row .ag-cell[col-id="p_nom"]');
	await cell.dblclick();
	const editor = page.locator(".ag-popup-editor");
	const input = editor.getByRole("textbox");
	await expect(input).toBeFocused();
	await input.fill("400");

	// Act
	await page.locator("[data-grid] .ag-grid-viewport").hover();
	await page.mouse.wheel(600, 0);

	// Assert
	await expect(async () => {
		expect((await box(cell)).x + (await box(cell)).width).toBeLessThanOrEqual(
			(await box(name)).x + (await box(name)).width,
		);
	}).toPass();
	await expect(editor).toHaveCSS("opacity", "0");
	await expect(input).toBeFocused();
	await input.press("ArrowLeft");
	await expect(editor).toHaveCSS("opacity", "1");
	await expect(input).toHaveValue("400");
});

test("an editor hidden past the grid's edge shows again once a wider window brings its cell into view", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 1);
	await page.goto(`${base}/components/generators`);
	const grid = page.getByRole("grid", { name: "Generators" });
	const viewport = page.locator("[data-grid] .ag-grid-viewport");
	const cell = grid.locator('.ag-row .ag-cell[col-id="capital_cost"]');
	await cell.dblclick();
	const editor = page.locator(".ag-popup-editor");
	await expect(editor.getByRole("textbox")).toBeFocused();
	const narrow = Math.floor(
		1440 -
			((await box(viewport)).x + (await box(viewport)).width) +
			(await box(cell)).x -
			40,
	);
	await page.setViewportSize({ width: narrow, height: 900 });
	await expect(async () => {
		const view = await box(viewport);
		expect((await box(cell)).x).toBeGreaterThanOrEqual(view.x + view.width);
	}).toPass();
	await expect(editor).toHaveCSS("opacity", "0");

	// Act
	await page.setViewportSize({ width: 1440, height: 900 });

	// Assert
	await expect(editor).toHaveCSS("opacity", "1");
});

test("a reference's list hides with its editor and keeps what was typed", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 60);
	await page.goto(`${base}/components/generators`);
	const grid = page.getByRole("grid", { name: "Generators" });
	const row = grid.getByRole("row").filter({ hasText: "generator 03" });
	await row.locator('.ag-cell[col-id="bus"]').dblclick();
	const input = page.getByRole("combobox", { name: "Bus of generator 03" });
	await input.fill("nor");
	const list = page.getByRole("listbox");
	await expect(list.getByRole("option", { name: "north" })).toBeVisible();
	const editor = page.locator(".ag-popup-editor");

	// Act
	await page.locator("[data-grid] .ag-grid-viewport").hover();
	await page.mouse.wheel(0, 200);

	// Assert
	await expect(editor).toHaveCSS("opacity", "0");
	await expect(list).toBeHidden();
	await expect(input).toBeFocused();
	await input.press("ArrowLeft");
	await expect(list.getByRole("option", { name: "north" })).toBeVisible();
	await expect(input).toHaveValue("nor");
});

for (const [width, list] of [
	[1440, "open"],
	[1440, "closed"],
	[1024, "open"],
	[1024, "closed"],
	[768, "absent"],
	[390, "absent"],
] as const) {
	test(`at ${width}px wide with the components list ${list}, beside Changed and Only, a column filter's ✕ and Clear all take a click`, async ({
		page,
		request,
	}) => {
		// Arrange
		const base = await networkWith(request, 0, 4);
		const filter = {
			name: { not: ["generator 01"] },
			bus: { not: ["south"] },
			carrier: { not: ["coal"] },
		};
		await page.setViewportSize({ width, height: 900 });
		await page.goto(
			`${base}/components/generators?changed=true&only=generator%2002&filter=${encodeURIComponent(JSON.stringify(filter))}`,
		);
		const hide = page.getByRole("button", { name: "Hide components list" });
		const chips = page
			.getByRole("list", { name: "Column filters" })
			.getByRole("listitem");
		await expect(chips).toHaveCount(3);
		await expect(hide).toBeVisible({ visible: list !== "absent" });
		if (list === "closed") await hide.click();

		// Act
		await page
			.getByRole("button", { name: "Remove the carrier filter" })
			.click();

		// Assert
		await expect(chips).toHaveCount(2);

		// Act
		await page.getByRole("button", { name: "Clear all", exact: true }).click();

		// Assert
		await expect(chips).toHaveCount(0);
	});
}
