import {
	type APIRequestContext,
	expect,
	type Page,
	test,
} from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

async function generators(request: APIRequestContext) {
	const project = `views-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const network = "grid";
	const base = `/api/projects/${project}/networks/${network}`;
	const posted = async (path: string, data: object) =>
		expect(await request.post(path, { data })).toBeOK();
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: network,
		framework: "PyPSA",
		timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
	});
	const create = (type: string, name: string, body: object) => ({
		op: "create",
		type,
		name,
		body,
	});
	await posted(`${base}/components:batch`, {
		operations: [
			create("carriers", "gas", { co2_emissions: 0.2 }),
			create("buses", "north", { x: 10, y: 54 }),
			create("generators", "gas-north", {
				bus: "north",
				carrier: "gas",
				p_nom: 300,
				marginal_cost: 50,
			}),
			create("generators", "gas-peaker", {
				bus: "north",
				carrier: "gas",
				p_nom: 100,
				p_nom_max: 500,
				marginal_cost: 90,
			}),
			create("loads", "demand", { bus: "north", p_set: 100 }),
		],
		title: "Seed",
	});
	return { base, page: `/projects/${project}/networks/${network}` };
}

async function solve(request: APIRequestContext, base: string) {
	const started = await request.post(`${base}/runs`);
	expect(started.status()).toBe(202);
	const { id } = await started.json();
	let status = "";
	await expect
		.poll(
			async () => {
				({ status } = await (await request.get(`/api/runs/${id}`)).json());
				return status;
			},
			{ timeout: 120_000 },
		)
		.not.toMatch(/^(queued|running)$/);
	expect(status).toBe("succeeded");
}

const grid = (page: Page) => page.getByRole("grid", { name: "Generators" });

const trigger = (page: Page) =>
	page.getByRole("button", { name: /^View(:|$)/ });

async function open(page: Page, path: string) {
	await page.goto(`${path}/components/generators`);
	await expect(
		grid(page).getByRole("gridcell", { name: "gas-north" }),
	).toBeVisible();
}

async function menu(page: Page) {
	await trigger(page).click();
	const views = page.getByRole("menu", { name: /^View/ });
	await expect(views).toBeVisible();
	return views;
}

async function pick(page: Page, view: RegExp) {
	const views = await menu(page);
	await views.getByRole("menuitemcheckbox", { name: view }).click();
	await expect(views).toBeHidden();
}

async function fromSubmenu(page: Page, submenu: string, item: string) {
	await trigger(page).focus();
	await page.keyboard.press("Enter");
	const views = page.getByRole("menu", { name: /^View/ });
	await expect(views).toBeVisible();
	await views.getByRole("menuitem", { name: submenu }).focus();
	await page.keyboard.press("ArrowRight");
	const listed = page.getByRole("menu", { name: submenu });
	await expect(listed).toBeVisible();
	await listed.getByRole("menuitem", { name: item }).click();
}

async function columns(page: Page) {
	const ids = await grid(page)
		.locator(".ag-header-cell:not(.ag-header-group-cell)[col-id]")
		.evaluateAll((cells) =>
			cells.map((cell) => cell.getAttribute("col-id") ?? ""),
		);
	return ids.filter((id) => !id.includes("ag-Grid-SelectionColumn")).sort();
}

async function shows(page: Page, has: string[], lacks: string[] = []) {
	for (const id of has) await expect.poll(() => columns(page)).toContain(id);
	for (const id of lacks)
		await expect.poll(() => columns(page)).not.toContain(id);
}

async function expectChecked(page: Page, view: RegExp) {
	const views = await menu(page);
	await expect(
		views.getByRole("menuitemcheckbox", { name: view }),
	).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("Escape");
	await expect(views).toBeHidden();
}

async function showActive(page: Page) {
	await page.getByRole("button", { name: "Columns" }).click();
	await page
		.getByRole("checkbox", { name: "Show Active", exact: true })
		.check();
	await page.keyboard.press("Escape");
	await expect(trigger(page)).toHaveAccessibleName("View: Custom");
}

async function saveAs(page: Page, name: string) {
	const views = await menu(page);
	await views.getByRole("menuitem", { name: "Save view…" }).click();
	const dialog = page.getByRole("dialog", { name: "Save view", exact: true });
	await dialog.getByRole("textbox", { name: "Name" }).fill(name);
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await expect(
		page.getByRole("dialog", { name: `Saved view ${name}` }),
	).toBeVisible();
}

test("the View menu shows each built-in view's columns, and holds Results and Statistics back until a solve", async ({
	page,
	request,
}) => {
	test.setTimeout(240_000);
	// Arrange
	const { base, page: network } = await generators(request);
	await open(page, network);
	await expect(trigger(page)).toHaveAccessibleName("View: Default columns");
	const initial = await columns(page);
	const solveFirst = "Solve the network to see results.";

	// Act
	const unsolved = await menu(page);

	// Assert
	for (const view of ["Results", "Statistics"]) {
		const item = unsolved.getByRole("menuitemcheckbox", { name: view });
		await expect(item).toBeDisabled();
		await expect(item).toHaveAccessibleDescription(solveFirst);
	}
	await page.keyboard.press("Escape");

	// Act
	await pick(page, /^Unit Commitment, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Unit Commitment");
	await shows(page, [
		...initial,
		"committable",
		"start_up_cost",
		"shut_down_cost",
		"stand_by_cost",
		"min_up_time",
		"min_down_time",
	]);

	// Act
	await pick(page, /^Modified, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Modified");
	await expectChecked(page, /^Modified, /);
	await expect
		.poll(() => columns(page))
		.toEqual(["bus", "carrier", "marginal_cost", "name", "p_nom", "p_nom_max"]);

	// Act
	await pick(page, /^Default columns, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Default columns");
	await expect.poll(() => columns(page)).toEqual(initial);

	// Act
	await pick(page, /^Essential, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Essential");
	await expect.poll(() => columns(page)).toEqual(initial);

	// Act
	await solve(request, base);
	await open(page, network);

	// Assert
	const solved = await menu(page);
	for (const view of ["Results", "Statistics"])
		await expect(
			solved.getByRole("menuitemcheckbox", { name: new RegExp(`^${view}, `) }),
		).toBeEnabled();
	await page.keyboard.press("Escape");

	// Act
	await pick(page, /^Results, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Results");
	await shows(
		page,
		["name", "bus", "p", "p_nom_opt"],
		["p_nom", "marginal_cost", "efficiency"],
	);

	// Act
	await showActive(page);
	await saveAs(page, "Dispatch");
	const dispatch = await columns(page);
	await open(page, network);
	await pick(page, /^Essential, /);
	await pick(page, /^Dispatch, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Dispatch");
	await expect.poll(() => columns(page)).toEqual(dispatch);
	expect(dispatch).toContain("p_nom_opt");
	expect(dispatch).toContain("active");

	// Act
	await pick(page, /^Statistics, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Statistics");
	await shows(
		page,
		["name", "bus", "measure:optimal_capacity", "measure:supply"],
		["p_nom", "marginal_cost", "p_nom_opt", "p"],
	);
});

test("a saved view keeps a column set through a reload, and can be renamed, deleted and brought back", async ({
	page,
	request,
}) => {
	// Arrange
	const { page: network } = await generators(request);
	await open(page, network);
	await pick(page, /^Modified, /);
	await expectChecked(page, /^Modified, /);
	await showActive(page);
	await saveAs(page, "Peakers");
	await expect(trigger(page)).toHaveAccessibleName("View: Peakers");
	const peakers = await columns(page);
	expect(peakers).toContain("active");

	// Act
	await open(page, network);
	await pick(page, /^Essential, /);
	await pick(page, /^Peakers, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Peakers");
	await expect.poll(() => columns(page)).toEqual(peakers);
	await expect(
		(await menu(page)).getByRole("menuitemcheckbox", {
			name: "Peakers, 7 columns",
		}),
	).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("Escape");

	// Act
	await fromSubmenu(page, "Rename view", "Rename Peakers");
	const renaming = page.getByRole("dialog", { name: "Rename view" });
	await renaming.getByRole("textbox", { name: "Name" }).fill("Gas units");
	await renaming.getByRole("button", { name: "Rename", exact: true }).click();

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Gas units");
	await expect.poll(() => columns(page)).toEqual(peakers);

	// Act
	await open(page, network);
	const renamed = await menu(page);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Gas units");
	await expect(
		renamed.getByRole("menuitemcheckbox", { name: "Gas units, 7 columns" }),
	).toBeVisible();
	await expect(
		renamed.getByRole("menuitemcheckbox", { name: /^Peakers/ }),
	).toBeHidden();
	await page.keyboard.press("Escape");

	// Act
	await fromSubmenu(page, "Delete view", "Delete Gas units");
	const deleted = page.getByRole("dialog", { name: "Deleted view Gas units" });
	await expect(deleted).toBeVisible();
	await expect(trigger(page)).toHaveAccessibleName("View: Custom");
	await deleted.getByRole("button", { name: "Undo" }).click();
	await pick(page, /^Essential, /);
	await pick(page, /^Gas units, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Gas units");
	await expect.poll(() => columns(page)).toEqual(peakers);

	// Act
	await fromSubmenu(page, "Delete view", "Delete Gas units");

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Custom");
	const gone = await menu(page);
	await expect(
		gone.getByRole("menuitemcheckbox", { name: /^Gas units/ }),
	).toBeHidden();
});

test("a view picked in the Map's table is the view the Components grid names", async ({
	page,
	request,
}) => {
	// Arrange
	const { page: network } = await generators(request);
	await page.goto(`${network}/map`);
	await page.getByRole("button", { name: "Split" }).click();
	const table = page.getByRole("region", { name: "Component table" });
	await table.getByRole("button", { name: /^Generators/ }).click();
	await expect(
		grid(page).getByRole("gridcell", { name: "gas-north" }),
	).toBeVisible();

	// Act
	await pick(page, /^Modified, /);
	await expect(trigger(page)).toHaveAccessibleName("View: Modified");
	const modified = await columns(page);
	await open(page, network);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Modified");
	await expect.poll(() => columns(page)).toEqual(modified);
});
