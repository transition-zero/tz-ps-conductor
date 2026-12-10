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
	page.getByRole("button", { name: /^Columns(:|$)/ });

const panel = (page: Page) => page.getByRole("dialog", { name: "Columns" });

async function open(page: Page, path: string) {
	await page.goto(`${path}/components/generators`);
	await expect(
		grid(page).getByRole("gridcell", { name: "gas-north", exact: true }),
	).toBeVisible();
}

async function openColumns(page: Page) {
	if (!(await panel(page).isVisible())) await trigger(page).click();
	await expect(panel(page)).toBeVisible();
	return panel(page);
}

async function closeColumns(page: Page) {
	if (await panel(page).isVisible()) await page.keyboard.press("Escape");
	await expect(panel(page)).toBeHidden();
}

async function menu(page: Page) {
	await (await openColumns(page))
		.getByRole("button", { name: /^View/ })
		.click();
	const views = page.getByRole("menu");
	await expect(views).toBeVisible();
	return views;
}

async function pick(page: Page, view: RegExp) {
	const views = await menu(page);
	await views.getByRole("menuitemcheckbox", { name: view }).click();
	await expect(views).toBeHidden();
	await expect(panel(page)).toBeVisible();
	await closeColumns(page);
}

async function fromRow(page: Page, item: string) {
	const views = await menu(page);
	const action = views.getByRole("menuitem", { name: item });
	await action.locator("..").hover();
	await action.click();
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
	await expect(panel(page)).toBeVisible();
	await closeColumns(page);
}

async function showActive(page: Page) {
	await (await openColumns(page))
		.getByRole("checkbox", { name: "Show Active", exact: true })
		.check();
	await closeColumns(page);
	await expect(trigger(page)).toHaveAccessibleName("Columns: Custom");
}

async function saveAs(page: Page, name: string) {
	await (await openColumns(page))
		.getByRole("button", { name: "Save current columns as a view…" })
		.click();
	const dialog = page.getByRole("dialog", { name: "Save view", exact: true });
	await dialog.getByRole("textbox", { name: "Name" }).fill(name);
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await expect(
		page.getByRole("dialog", { name: `Saved view ${name}` }),
	).toBeVisible();
}

test("the View menu shows each built-in view's columns, and holds Results back until a solve, and offers no Statistics", async ({
	page,
	request,
}) => {
	test.setTimeout(240_000);
	// Arrange
	const { base, page: network } = await generators(request);
	await open(page, network);
	await expect(trigger(page)).toHaveAccessibleName("Columns: Default");
	const initial = await columns(page);
	const solveFirst = "Solve the network to see results.";

	// Act
	const unsolved = await menu(page);

	// Assert
	const results = unsolved.getByRole("menuitemcheckbox", { name: "Results" });
	await expect(results).toBeDisabled();
	await expect(results).toHaveAccessibleDescription(solveFirst);
	await expect(
		unsolved.getByRole("menuitemcheckbox", { name: /^Statistics/ }),
	).toHaveCount(0);
	await page.keyboard.press("Escape");

	// Act
	await pick(page, /^Unit Commitment, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Unit Commitment");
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
	await expect(trigger(page)).toHaveAccessibleName("Columns: Modified");
	await expectChecked(page, /^Modified, /);
	await expect
		.poll(() => columns(page))
		.toEqual(["bus", "carrier", "marginal_cost", "name", "p_nom", "p_nom_max"]);

	// Act
	await pick(page, /^Default, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Default");
	await expect.poll(() => columns(page)).toEqual(initial);

	// Act
	await pick(page, /^Essential, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Essential");
	await expect.poll(() => columns(page)).toEqual(initial);

	// Act
	await solve(request, base);
	await open(page, network);

	// Assert
	const solved = await menu(page);
	await expect(
		solved.getByRole("menuitemcheckbox", { name: /^Results, / }),
	).toBeEnabled();
	await expect(
		solved.getByRole("menuitemcheckbox", { name: /^Statistics/ }),
	).toHaveCount(0);
	await page.keyboard.press("Escape");

	// Act
	await pick(page, /^Results, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Results");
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
	await expect(trigger(page)).toHaveAccessibleName("Columns: Dispatch");
	await expect.poll(() => columns(page)).toEqual(dispatch);
	expect(dispatch).toContain("p_nom_opt");
	expect(dispatch).toContain("active");

	// Act
	const chooser = await openColumns(page);

	// Assert
	await expect(
		chooser.getByRole("checkbox", { name: "Show Name (required)" }),
	).toBeVisible();
	await expect(chooser.getByText("Statistics", { exact: true })).toHaveCount(0);
	await expect(chooser.getByText("Your measures", { exact: true })).toHaveCount(
		0,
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
	await expect(trigger(page)).toHaveAccessibleName("Columns: Peakers");
	const peakers = await columns(page);
	expect(peakers).toContain("active");

	// Act
	await open(page, network);
	await pick(page, /^Essential, /);
	await pick(page, /^Peakers, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Peakers");
	await expect.poll(() => columns(page)).toEqual(peakers);
	await expect(
		(await menu(page)).getByRole("menuitemcheckbox", {
			name: "Peakers, 7 columns",
		}),
	).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("Escape");

	// Act
	await fromRow(page, "Rename Peakers");
	const renaming = page.getByRole("dialog", { name: "Rename view" });
	await renaming.getByRole("textbox", { name: "Name" }).fill("Gas units");
	await renaming.getByRole("button", { name: "Rename", exact: true }).click();

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Gas units");
	await expect.poll(() => columns(page)).toEqual(peakers);

	// Act
	await open(page, network);
	const renamed = await menu(page);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Gas units");
	await expect(
		renamed.getByRole("menuitemcheckbox", { name: "Gas units, 7 columns" }),
	).toBeVisible();
	await expect(
		renamed.getByRole("menuitemcheckbox", { name: /^Peakers/ }),
	).toBeHidden();
	await page.keyboard.press("Escape");

	// Act
	await fromRow(page, "Delete Gas units");
	await closeColumns(page);
	const deleted = page.getByRole("dialog", { name: "Deleted view Gas units" });
	await expect(deleted).toBeVisible();
	await expect(trigger(page)).toHaveAccessibleName("Columns: Custom");
	await deleted.getByRole("button", { name: "Undo" }).click();
	await pick(page, /^Essential, /);
	await pick(page, /^Gas units, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Gas units");
	await expect.poll(() => columns(page)).toEqual(peakers);

	// Act
	await fromRow(page, "Delete Gas units");
	await closeColumns(page);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Custom");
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
		grid(page).getByRole("gridcell", { name: "gas-north", exact: true }),
	).toBeVisible();

	// Act
	await pick(page, /^Modified, /);
	await expect(trigger(page)).toHaveAccessibleName("Columns: Modified");
	const modified = await columns(page);
	await open(page, network);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("Columns: Modified");
	await expect.poll(() => columns(page)).toEqual(modified);
});
