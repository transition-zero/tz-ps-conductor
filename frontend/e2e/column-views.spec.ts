import {
	type APIRequestContext,
	expect,
	type Locator,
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
			create("buses", "north", {}),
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
	await expect
		.poll(
			async () => (await (await request.get(`/api/runs/${id}`)).json()).status,
			{ timeout: 120_000 },
		)
		.toBe("succeeded");
}

const grid = (page: Page) => page.getByRole("grid", { name: "Generators" });

const trigger = (page: Page) => page.getByRole("button", { name: /^View/ });

// A header's name carries its description's button after it.
const column = (page: Page, name: string) =>
	grid(page).getByRole("columnheader", {
		name: new RegExp(`^${name}( About .*)?$`),
	});

async function open(page: Page, path: string) {
	await page.goto(`${path}/components/generators`);
	await expect(
		grid(page).getByRole("gridcell", { name: "gas-north" }),
	).toBeVisible();
}

async function menu(page: Page) {
	await trigger(page).click();
	return page.getByRole("menu", { name: /^View/ });
}

async function pick(page: Page, view: RegExp) {
	const views = await menu(page);
	await views.getByRole("menuitemcheckbox", { name: view }).click();
	await expect(views).toBeHidden();
}

async function fromSubmenu(page: Page, submenu: string, item: string) {
	const views = await menu(page);
	await views.getByRole("menuitem", { name: submenu }).click();
	await page
		.getByRole("menu", { name: submenu })
		.getByRole("menuitem", { name: item })
		.click();
}

async function leafColumns(page: Page) {
	const names = await grid(page)
		.locator(".ag-header-cell:not(.ag-header-group-cell)")
		.allInnerTexts();
	return names.filter((name) => name !== "");
}

async function checked(item: Locator) {
	await expect(item).toHaveAttribute("aria-checked", "true");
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
	await expect(column(page, "committable")).toBeVisible();
	await expect(column(page, "start_up_cost")).toBeVisible();
	await expect(column(page, "efficiency")).toBeVisible();

	// Act
	await pick(page, /^Modified, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Modified");
	await expect(column(page, "committable")).toBeHidden();
	await expect(column(page, "efficiency")).toBeHidden();
	await expect
		.poll(() => leafColumns(page))
		.toEqual(["name", "bus", "carrier", "p_nom", "marginal_cost"]);

	// Act
	await pick(page, /^Essential, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Essential");
	await expect(column(page, "efficiency")).toBeVisible();
	await expect(column(page, "capital_cost")).toBeVisible();
	await expect(column(page, "committable")).toBeHidden();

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
	await expect(column(page, "bus")).toBeVisible();
	await expect(column(page, "p_nom_opt")).toBeVisible();
	await expect(column(page, "efficiency")).toBeHidden();

	// Act
	await pick(page, /^Statistics, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Statistics");
	await expect(column(page, "Optimal capacity")).toBeVisible();
	await expect(column(page, "Supply")).toBeVisible();
	await expect(column(page, "p_nom_opt")).toBeHidden();
});

test("a saved view keeps a column set through a reload, and can be renamed, deleted and brought back", async ({
	page,
	request,
}) => {
	// Arrange
	const { page: network } = await generators(request);
	await open(page, network);
	await pick(page, /^Modified, /);
	await page.getByRole("button", { name: "Columns" }).click();
	await page.getByRole("checkbox", { name: "Show Active" }).check();
	await page.keyboard.press("Escape");
	await expect(trigger(page)).toHaveAccessibleName("View: Custom");
	const views = await menu(page);

	// Act
	await views.getByRole("menuitem", { name: "Save view…" }).click();
	const dialog = page.getByRole("dialog", { name: "Save view", exact: true });
	await dialog.getByRole("textbox", { name: "Name" }).fill("Peakers");
	await dialog.getByRole("button", { name: "Save", exact: true }).click();

	// Assert
	await expect(
		page.getByRole("dialog", { name: "Saved view Peakers" }),
	).toBeVisible();
	await expect(trigger(page)).toHaveAccessibleName("View: Peakers");
	await expect(column(page, "active")).toBeVisible();

	// Act
	await open(page, network);
	await pick(page, /^Essential, /);
	await pick(page, /^Peakers, /);

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Peakers");
	await expect(column(page, "active")).toBeVisible();
	await expect(column(page, "efficiency")).toBeHidden();
	await checked(
		(await menu(page)).getByRole("menuitemcheckbox", {
			name: "Peakers, 6 columns",
		}),
	);
	await page.keyboard.press("Escape");

	// Act
	await fromSubmenu(page, "Rename view", "Rename Peakers");
	const renaming = page.getByRole("dialog", { name: "Rename view" });
	await renaming.getByRole("textbox", { name: "Name" }).fill("Gas units");
	await renaming.getByRole("button", { name: "Rename", exact: true }).click();

	// Assert
	await expect(trigger(page)).toHaveAccessibleName("View: Gas units");
	await expect(column(page, "active")).toBeVisible();

	// Act
	await fromSubmenu(page, "Delete view", "Delete Gas units");

	// Assert
	await expect(
		page.getByRole("dialog", { name: "Deleted view Gas units" }),
	).toBeVisible();
	await expect(trigger(page)).toHaveAccessibleName("View: Custom");
	await expect(
		(await menu(page)).getByRole("menuitemcheckbox", { name: /^Gas units/ }),
	).toBeHidden();
	await page.keyboard.press("Escape");

	// Act
	await page.getByRole("button", { name: "Undo" }).click();

	// Assert
	await expect(
		(await menu(page)).getByRole("menuitemcheckbox", {
			name: "Gas units, 6 columns",
		}),
	).toBeVisible();
});
