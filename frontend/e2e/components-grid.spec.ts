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
	const add = page.getByRole("button", { name: "Add a bus" });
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
	const add = page.getByRole("button", { name: "Add a carrier" });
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

test("renaming a row just added, then Tab, edits its next cell, which takes what is typed", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 1);
	await page.goto(`${base}/components/carriers`);
	await expect(
		page.getByRole("gridcell", { name: "carrier 01" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Add a carrier" }).click();
	await expect(page.locator(":focus")).toContainText("New carrier 1");
	await page.keyboard.press("Enter");
	const input = page.getByRole("textbox", { name: "Name" });
	await expect(input).toBeFocused();
	await page.keyboard.type("zeta");

	// Act
	await page.keyboard.press("Tab");
	await page.keyboard.type("Zeta power");

	// Assert
	const next = page.getByRole("textbox", { name: "Display name of zeta" });
	await expect(next).toBeFocused();
	await expect(next).toHaveValue("Zeta power");

	// Act
	await page.keyboard.press("Enter");

	// Assert
	const row = await page
		.locator('[col-id="name"]')
		.getByTitle("zeta", { exact: true })
		.locator("xpath=ancestor::*[@row-id][1]")
		.getAttribute("row-id");
	await expect(
		page
			.getByRole("gridcell", { name: "Zeta power", exact: true })
			.locator("xpath=ancestor::*[@row-id][1]"),
	).toHaveAttribute("row-id", row ?? "");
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
	const name = grid.getByRole("gridcell", {
		name: "generator 01",
		exact: true,
	});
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

const chipsOf = (page: Page) =>
	page.getByRole("list", { name: "Column filters", exact: true });
const moreOf = (page: Page) =>
	page.getByRole("button", { name: /^\+\d+ more column filters?$/ });

const FIVE_FILTERS = {
	name: { not: ["generator 01"] },
	bus: { not: ["south"] },
	carrier: { not: ["coal"] },
	p_nom: { min: 0, max: 600 },
	p_max_pu: { notKind: ["series"], min: 0, max: 1 },
};

for (const [width, list] of [
	[1440, "open"],
	[1440, "closed"],
	[1024, "open"],
	[1024, "closed"],
	[768, "absent"],
	[390, "absent"],
] as const) {
	test(`at ${width}px wide with the components list ${list}, beside Changed and Only, every column filter and Clear all take a click`, async ({
		page,
		request,
	}) => {
		// Arrange
		const base = await networkWith(request, 0, 4);
		await page.setViewportSize({ width, height: 900 });
		await page.goto(
			`${base}/components/generators?changed=true&only=generator%2002&filter=${encodeURIComponent(JSON.stringify(FIVE_FILTERS))}`,
		);
		const hide = page.getByRole("button", { name: "Hide components list" });
		await expect(hide).toBeVisible({ visible: list !== "absent" });
		if (list === "closed") await hide.click();
		const more = moreOf(page);
		await expect(more).toBeInViewport({ ratio: 1 });
		for (const chip of await chipsOf(page).getByRole("button").all())
			await chip.click({ trial: true });
		await more.click();
		const all = page.getByRole("list", { name: "All column filters" });
		await expect(all.getByRole("listitem")).toHaveCount(5);

		// Act
		await all
			.getByRole("button", { name: "Remove the carrier filter" })
			.click();

		// Assert
		await expect(all.getByRole("listitem")).toHaveCount(4);
		await expect(
			all.getByRole("button", { name: "Remove the p_nom filter" }),
		).toBeFocused();

		// Act
		await page.keyboard.press("Enter");
		await expect(all.getByRole("listitem")).toHaveCount(3);
		await page.keyboard.press("Enter");

		// Assert
		await expect(all.getByRole("listitem")).toHaveCount(2);

		// Act
		await page.getByRole("button", { name: "Clear all", exact: true }).click();

		// Assert
		await expect(all).toBeHidden();
		await expect(page.locator("[data-slot=column-filters]")).toHaveCount(0);
		expect(new URL(page.url()).searchParams.has("filter")).toBe(false);
	});
}

test("as the toolbar narrows, the chips shrink to their column names, then fold into +N, and focus stays with them", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4, (index) => ({
		carrier: ["coal", "wind", "solar", "gas"][index],
	}));
	const { name, bus, carrier } = FIVE_FILTERS;
	await page.setViewportSize({ width: 1800, height: 900 });
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify({ name, bus, carrier }))}`,
	);
	const chips = chipsOf(page).getByRole("listitem");
	const value = page.getByText("not coal");
	await expect(chips).toHaveCount(3);
	const full = (await box(value)).width;
	expect(full).toBeGreaterThan(20);
	const last = page.getByRole("button", { name: "Remove the carrier filter" });
	await last.focus();

	// Act
	const seen: string[] = [];
	for (let width = 1800; width >= 840; width -= 30) {
		await page.setViewportSize({ width, height: 900 });
		await page.evaluate(
			() =>
				new Promise((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(resolve)),
				),
		);
		const count = await chips.count();
		const state =
			count < 3
				? `${count} +${3 - count}`
				: (await box(value)).width < 5
					? "names"
					: "full";
		if (seen.at(-1) !== state) seen.push(state);
		expect(
			await page
				.locator("[data-slot=column-filters]")
				.evaluate((room) => room.scrollWidth <= room.clientWidth),
		).toBe(true);
	}

	// Assert
	expect(seen.slice(0, 3)).toEqual(["full", "names", "2 +1"]);
	await expect(moreOf(page)).toBeFocused();

	// Act
	await page.setViewportSize({ width: 1800, height: 900 });

	// Assert
	await expect(chips).toHaveCount(3);
	await expect(last).toBeFocused();
});

const filterNameBy = async (page: Page, unticked: RegExp) => {
	await page
		.getByRole("button", { name: "Filter name", exact: true })
		.press("Enter");
	const popover = page.getByRole("dialog", { name: "Filter name" });
	await popover.getByRole("checkbox", { name: unticked }).click();
	return popover;
};

for (const way of ["Clear all in it", "Back"] as const) {
	test(`after ${way} takes the filters off with the +N list open, a new filter leaves the list closed`, async ({
		page,
		request,
	}) => {
		// Arrange
		const base = await networkWith(request, 0, 4);
		await page.setViewportSize({ width: 390, height: 900 });
		await page.goto(`${base}/components/generators`);
		await expect(
			page.getByRole("gridcell", { name: "generator 01", exact: true }),
		).toBeVisible();
		// Every filter in one step, so one Back takes them all off.
		await page.evaluate(
			(filter) =>
				history.pushState(
					history.state,
					"",
					`${location.pathname}?filter=${encodeURIComponent(filter)}`,
				),
			JSON.stringify(FIVE_FILTERS),
		);
		await moreOf(page).click();
		const all = page.getByRole("list", { name: "All column filters" });
		await expect(all).toBeVisible();

		// Act
		if (way === "Back") await page.goBack();
		else
			await page
				.getByRole("button", { name: "Clear all", exact: true })
				.click();
		const chips = page.locator("[data-slot=column-filters]");
		await expect(chips).toHaveCount(0);
		const popover = await filterNameBy(page, /^generator 02/);

		// Assert
		await expect(chips).toBeVisible();
		await expect(all).toBeHidden();
		await expect(popover).toBeVisible();
	});
}

test("narrowing the toolbar until the chips beside an open +N list no longer fit closes it, with focus on +N", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify(FIVE_FILTERS))}`,
	);
	const beside = chipsOf(page).getByRole("listitem");
	await expect(beside).toHaveCount(2);
	await moreOf(page).click();
	const all = page.getByRole("list", { name: "All column filters" });
	await expect(all).toBeVisible();

	// Act
	await page.setViewportSize({ width: 1420, height: 900 });

	// Assert
	await expect(all).toBeVisible();

	// Act
	await page.setViewportSize({ width: 1330, height: 900 });

	// Assert
	await expect(all).toBeHidden();
	await expect(beside).toHaveCount(1);
	await expect(moreOf(page)).toBeFocused();
	await expect(moreOf(page)).toBeInViewport({ ratio: 1 });
	expect(
		await page
			.locator("[data-slot=column-filters]")
			.evaluate((room) => room.scrollWidth <= room.clientWidth),
	).toBe(true);

	// Act
	await page.keyboard.press("Enter");

	// Assert
	await expect(all.getByRole("listitem")).toHaveCount(5);
});

test("the empty grid's Clear filters is reached with Tab, and Enter on it shows the rows and focuses one", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify({ bus: { not: ["north"] } }))}`,
	);
	const clear = page.getByRole("button", { name: "Clear filters" });
	await expect(clear).toBeInViewport({ ratio: 1 });
	await clear.click({ trial: true });
	await page.getByRole("button", { name: "Add a generator" }).focus();

	// Act
	await page.keyboard.press("Shift+Tab");

	// Assert
	await expect(clear).toBeFocused();

	// Act
	await page.keyboard.press("Enter");

	// Assert
	await expect(
		page.getByRole("gridcell", { name: "generator 01", exact: true }),
	).toBeFocused();
});

const filterInPlace = (page: Page, filter: object) =>
	page.evaluate(
		(text) =>
			history.pushState(
				history.state,
				"",
				`${location.pathname}?filter=${encodeURIComponent(text)}`,
			),
		JSON.stringify(filter),
	);

test("a row above an open editor that goes and comes back leaves its text, selection and place, and Tab goes on from it", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	const hidden = { name: { not: ["generator 01"] } };
	const shown = { name: { not: ["generator 04"] } };
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify(shown))}`,
	);
	const first = page.getByRole("gridcell", {
		name: "generator 01",
		exact: true,
	});
	const row = page.locator('.ag-row[row-id="generator 03"]');
	await row.locator('[col-id="p_nom"]').dblclick();
	const input = page.getByRole("textbox", { name: / of generator 03$/ });
	await input.fill("12345");
	await input.evaluate((element: HTMLInputElement) => {
		element.setSelectionRange(1, 3, "backward");
		element.addEventListener("blur", () => {
			element.dataset.blurred = "";
		});
	});
	const state = () =>
		input.evaluate((element: HTMLInputElement) => [
			element.value,
			element.selectionStart,
			element.selectionEnd,
			element.selectionDirection,
			element === document.activeElement,
			element.dataset.blurred,
		]);
	const kept = ["12345", 1, 3, "backward", true, undefined];
	const overCell = () =>
		expect
			.poll(async () => {
				const cell = await box(row.locator('[col-id="p_nom"]'));
				return Math.abs((await box(input)).y - cell.y);
			})
			.toBeLessThan(4);

	for (const [filter, count] of [
		[hidden, 0],
		[shown, 1],
		[hidden, 0],
	] as const) {
		// Act
		await filterInPlace(page, filter);

		// Assert
		await expect(first).toHaveCount(count);
		await overCell();
		expect(await state()).toEqual(kept);
	}

	// Act
	await page.keyboard.type("9");
	await page.keyboard.press("Tab");

	// Assert
	await expect(row.locator('[col-id="p_nom"]')).toContainText("1,945");
	await expect(page.locator(":focus")).toHaveAccessibleName(
		/ of generator 03$/,
	);
});

test("an open editor stays as it was when the first filter goes on and Back takes it off, and Tab goes on from it", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	await page.goto(`${base}/components/generators`);
	const first = page.getByRole("gridcell", {
		name: "generator 01",
		exact: true,
	});
	const row = page.locator('.ag-row[row-id="generator 03"]');
	await row.locator('[col-id="p_nom"]').dblclick();
	const input = page.getByRole("textbox", { name: / of generator 03$/ });
	await input.fill("12345");
	await input.evaluate((element: HTMLInputElement) => {
		element.setSelectionRange(1, 3, "backward");
		element.addEventListener("blur", () => {
			element.dataset.blurred = "";
		});
	});
	const state = () =>
		input.evaluate((element: HTMLInputElement) => [
			element.value,
			element.selectionStart,
			element.selectionEnd,
			element.selectionDirection,
			element === document.activeElement,
			element.dataset.blurred,
		]);
	const kept = ["12345", 1, 3, "backward", true, undefined];
	const overCell = () =>
		expect
			.poll(async () => {
				const cell = await box(row.locator('[col-id="p_nom"]'));
				return Math.abs((await box(input)).y - cell.y);
			})
			.toBeLessThan(4);

	// Act
	await filterInPlace(page, { name: { not: ["generator 01"] } });

	// Assert
	await expect(first).toHaveCount(0);
	await overCell();
	expect(await state()).toEqual(kept);

	// Act
	await page.goBack();

	// Assert
	await expect(first).toHaveCount(1);
	await overCell();
	expect(await state()).toEqual(kept);

	// Act
	await page.keyboard.type("9");
	await page.keyboard.press("Tab");

	// Assert
	await expect(row.locator('[col-id="p_nom"]')).toContainText("1,945");
	await expect(page.locator(":focus")).toHaveAccessibleName(
		/ of generator 03$/,
	);
});

test("a row above an open reference list that goes leaves its search and list, and Tab goes on from it", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify({ name: { not: ["generator 04"] } }))}`,
	);
	const row = page.locator('.ag-row[row-id="generator 03"]');
	await row.locator('[col-id="bus"]').dblclick();
	const input = page.getByRole("combobox", { name: "Bus of generator 03" });
	await input.fill("nor");
	await input.evaluate((element: HTMLInputElement) =>
		element.setSelectionRange(1, 2),
	);
	const option = page.getByRole("option", { name: "north" });
	await expect(option).toBeVisible();

	// Act
	await filterInPlace(page, { name: { not: ["generator 01"] } });

	// Assert
	await expect(page.locator('.ag-row[row-id="generator 04"]')).toBeVisible();
	await expect(page.locator('.ag-row[row-id="generator 01"]')).toHaveCount(0);
	await expect(option).toBeVisible();
	await expect(input).toBeFocused();
	await expect(input).toHaveValue("nor");
	expect(
		await input.evaluate((element: HTMLInputElement) => [
			element.selectionStart,
			element.selectionEnd,
		]),
	).toEqual([1, 2]);

	// Act
	await page.keyboard.press("Tab");

	// Assert
	await expect(page.locator(":focus")).toHaveAccessibleName(
		/ of generator 03$/,
	);
	await expect(input).toHaveCount(0);
});

test("a row above an open true/false editor that goes leaves it focused, and Space flips it for its own row", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify({ name: { not: ["generator 04"] } }))}`,
	);
	const cellOf = (name: string) =>
		page.locator(`.ag-row[row-id="${name}"] [col-id="p_nom_extendable"]`);
	await cellOf("generator 03").dblclick();
	// A cell draws its own box under the editor's.
	const control = page
		.getByRole("checkbox", { name: / of generator 03$/ })
		.and(page.locator(':not([role="gridcell"] [role="checkbox"])'));
	await expect(control).toBeFocused();

	// Act
	await filterInPlace(page, { name: { not: ["generator 01"] } });
	await expect(cellOf("generator 04")).toBeVisible();
	await expect(cellOf("generator 01")).toHaveCount(0);
	await page.keyboard.press("Space");

	// Assert
	await expect(control).toBeChecked();
	await expect(control).toBeFocused();

	// Act
	await page.keyboard.press("Tab");
	await page.keyboard.press("Tab");

	// Assert
	await expect(control).toHaveCount(0);
	await expect(page.locator(":focus")).toHaveAccessibleName(
		/ of generator 03$/,
	);
});

test("an editor whose row rows returned above push out of view hides, and a key brings its cell back", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 60);
	const name = (index: number) => `generator ${String(index).padStart(2, "0")}`;
	const firstHalf = Array.from({ length: 30 }, (_, index) => name(index + 1));
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify({ name: { not: firstHalf } }))}`,
	);
	const cell = page.locator(`.ag-row[row-id="${name(33)}"] [col-id="p_nom"]`);
	await cell.dblclick();
	const editor = page.locator(".ag-popup-editor");
	const input = page.getByRole("textbox", { name: / of generator 33$/ });
	await input.fill("77");
	await expect(editor).toHaveCSS("opacity", "1");

	// Act
	await filterInPlace(page, { name: { not: [name(60)] } });

	// Assert
	await expect(page.locator(`.ag-row[row-id="${name(1)}"]`)).toBeVisible();
	await expect(editor).toHaveCSS("opacity", "0");
	await expect(input).toBeFocused();

	// Act
	await page.keyboard.press("End");

	// Assert
	await expect(editor).toHaveCSS("opacity", "1");
	await expect(cell).toBeInViewport();
	await expect(input).toHaveValue("77");
});

test("with the +N list open, a click in the row filter keeps focus there as it is typed in", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify(FIVE_FILTERS))}`,
	);
	await moreOf(page).click();
	const all = page.getByRole("list", { name: "All column filters" });
	await expect(all).toBeVisible();
	const search = page.getByRole("searchbox", { name: "Filter rows" });

	// Act
	await search.click();
	await page.keyboard.type("gen");

	// Assert
	await expect(all).toBeHidden();
	await expect(search).toBeFocused();
	await expect(search).toHaveValue("gen");
});

test("after a press elsewhere closed the +N list, a chip focused later that folds away hands focus to +N", async ({
	page,
	request,
}) => {
	// Arrange
	const base = await networkWith(request, 0, 4);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(
		`${base}/components/generators?filter=${encodeURIComponent(JSON.stringify(FIVE_FILTERS))}`,
	);
	await moreOf(page).click();
	const all = page.getByRole("list", { name: "All column filters" });
	await expect(all).toBeVisible();
	const search = page.getByRole("searchbox", { name: "Filter rows" });
	await search.click();
	await expect(all).toBeHidden();
	await expect(search).toBeFocused();
	const chip = chipsOf(page).getByRole("button").last();
	await chip.focus();
	await expect(chip).toBeFocused();

	// Act
	await page.setViewportSize({ width: 1260, height: 900 });

	// Assert
	await expect(chipsOf(page)).toHaveCount(0);
	await expect(moreOf(page)).toBeFocused();
});
