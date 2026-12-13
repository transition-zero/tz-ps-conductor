import { expect, type Page, test } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

test("creates a workflow, adds an input and saves it, then finds it saved", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `workflows-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await expect(
		await request.post("/api/projects", { data: { name: project } }),
	).toBeOK();
	await page.goto(`/projects/${project}`);

	// Act
	await page.getByRole("button", { name: "New workflow" }).click();
	const dialog = page.getByRole("dialog", { name: "New workflow" });
	await dialog.getByLabel("Name").fill("raise-gas");
	await dialog.getByRole("button", { name: "Create" }).click();
	const inputs = page.getByRole("group", { name: "Inputs" });
	await inputs.getByRole("button", { name: "Add input" }).click();
	await page.getByRole("menuitem", { name: "Number", exact: true }).click();
	await expect(page.getByText("Unsaved · 1 change")).toBeVisible();
	await page.getByRole("button", { name: "Save version" }).click();

	// Assert
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await expect(page).not.toHaveURL(/draft=/);
	await page.reload();
	await expect(
		inputs.getByRole("button", { name: "Input value" }),
	).toBeVisible();
	await expect(page.getByText(/Unsaved/)).toHaveCount(0);
});

test("builds a workflow from the step picker and reorders it by dragging", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `workflows-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await expect(
		await request.post("/api/projects", { data: { name: project } }),
	).toBeOK();
	await expect(
		await request.post(`/api/projects/${project}/networks`, {
			data: {
				name: "zonal",
				framework: "PyPSA",
				timesteps: ["2030-01-01T00:00"],
			},
		}),
	).toBeOK();
	await page.goto(`/projects/${project}`);
	const tree = page.getByRole("tree", { name: "Workflow steps" });
	const add = async (gap: string, step: string) => {
		await page.getByRole("button", { name: gap }).click();
		await page.getByRole("option", { name: step, exact: true }).click();
	};

	// Act
	await page.getByRole("button", { name: "New workflow" }).click();
	const dialog = page.getByRole("dialog", { name: "New workflow" });
	await dialog.getByLabel("Name").fill("build");
	await dialog.getByRole("button", { name: "Create" }).click();
	await page.getByRole("button", { name: "Add input" }).click();
	await page.getByRole("menuitem", { name: "Network", exact: true }).click();
	await page.getByRole("menuitem", { name: `${project} / zonal` }).click();
	await add("Add the first step", "Load");
	await add("Add a step at the end", "Calculate");
	await tree.getByRole("button", { name: "Expression" }).click();
	await page.getByRole("textbox", { name: "Expression" }).fill("1");
	await page.keyboard.press("Escape");
	await add("Add a step at the end", "Solve");
	const solve = tree.getByRole("treeitem", { name: "Solve step solve" });
	const box = await solve.boundingBox();
	const gap = page.getByRole("button", { name: "Add a step after load" });
	const target = await gap.boundingBox();
	if (box === null || target === null) throw new Error("not laid out");
	await page.mouse.move(box.x + 20, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + 30, box.y + box.height / 2, { steps: 4 });
	await page.mouse.move(target.x + 40, target.y + target.height / 2, {
		steps: 12,
	});
	await page.mouse.up();

	// Assert
	const order = () =>
		tree
			.getByRole("treeitem")
			.evaluateAll((items) =>
				items.map((item) => item.getAttribute("aria-label")),
			);
	const reordered = [
		"Load step load",
		"Solve step solve",
		"Calculate step calculate",
	];
	await expect.poll(order).toEqual(reordered);
	await tree
		.getByRole("treeitem", { name: "Calculate step calculate" })
		.click({ position: { x: 14, y: 14 } });
	await page.getByRole("tab", { name: "Step" }).click();
	await page
		.getByRole("tabpanel", { name: "Step" })
		.getByRole("button", { name: "Choose what net reads" })
		.click();
	await page.getByRole("option", { name: /^solve\.network/ }).click();
	await page.getByRole("button", { name: "Save version" }).click();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await page.reload();
	await expect.poll(order).toEqual(reordered);
	await expect(page.getByText(/Unsaved/)).toHaveCount(0);
});

test.describe("dragging in a stored loop", () => {
	const nodes = (page: Page) =>
		page
			.getByRole("tree", { name: "Workflow steps" })
			.getByRole("treeitem")
			.evaluateAll((items) =>
				items.map((item) => item.getAttribute("aria-label")),
			);

	async function drag(
		page: Page,
		from: { x: number; y: number },
		to: { x: number; y: number },
	) {
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(from.x + 10, from.y, { steps: 4 });
		await page.mouse.move(to.x, to.y, { steps: 12 });
		await page.mouse.up();
	}

	test.beforeEach(async ({ page, request }) => {
		const project = `loops-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
		await expect(
			await request.post("/api/projects", { data: { name: project } }),
		).toBeOK();
		await expect(
			await request.post(`/api/projects/${project}/networks`, {
				data: {
					name: "zonal",
					framework: "PyPSA",
					timesteps: ["2030-01-01T00:00"],
				},
			}),
		).toBeOK();
		const base = { $var: "base" };
		const solved = (field: string) => ({
			$output: "solve",
			attributes: [field],
		});
		await expect(
			await request.post(`/api/projects/${project}/workflows`, {
				data: {
					title: "First version",
					workflow: {
						name: "raise-gas",
						variables: [
							{
								name: "base",
								type: "NetworkRef",
								framework: "pypsa",
								default: { project, name: "zonal" },
							},
						],
						steps: [
							{ kind: "step", id: "load", step: "workflow.load", input: base },
							{
								kind: "loop_until",
								id: "raise-loop",
								max_passes: 3,
								on_limit: "stop",
								body: [
									{
										kind: "step",
										id: "solve",
										step: "workflow.solve",
										keywords: { on_infeasible: "continue" },
									},
									{
										kind: "finished_when",
										condition: solved("is_feasible"),
										value: solved("network"),
									},
									{
										kind: "step",
										id: "raise",
										step: "workflow.change",
										input: { $loop_input: {} },
										keywords: {
											component_type: "Generator",
											name: "gas",
											p_nom: { $add: 20 },
										},
									},
								],
							},
							{
								kind: "step",
								id: "save",
								step: "workflow.save",
								keywords: { as_new_version_of: base },
							},
						],
					},
				},
			}),
		).toBeOK();
		await page.goto(`/projects/${project}/workflows/raise-gas`);
	});

	test("drops a step first in a loop's body", async ({ page }) => {
		// Arrange
		const tree = page.getByRole("tree", { name: "Workflow steps" });
		const last = await tree
			.getByRole("treeitem", { name: "Save step save" })
			.boundingBox();
		const solve = await tree
			.getByRole("treeitem", { name: "Solve step solve" })
			.boundingBox();
		if (last === null || solve === null) throw new Error("not laid out");

		// Act
		await drag(
			page,
			{ x: last.x + 20, y: last.y + last.height / 2 },
			{ x: solve.x + 40, y: solve.y - 8 },
		);

		// Assert
		await expect
			.poll(() => nodes(page))
			.toEqual([
				"Load step load",
				"Loop until raise-loop",
				"Save step save",
				"Solve step solve",
				"Change step raise",
			]);
		await expect(page.getByText("save was moved.")).toBeAttached();
	});

	test("reaches a frame's menu with Tab from its fold button", async ({
		page,
	}) => {
		// Arrange
		const fold = page.getByRole("button", { name: "Fold raise-loop" });
		await fold.focus();

		const menu = page.getByRole("button", { name: "More for raise-loop" });

		// Act
		for (
			let presses = 0;
			presses < 12 &&
			!(await menu.evaluate((el) => el === document.activeElement));
			presses++
		)
			await page.keyboard.press("Tab");

		// Assert
		await expect(menu).toBeFocused();
	});

	test("does not drop a loop into its own body", async ({ page }) => {
		// Arrange
		const tree = page.getByRole("tree", { name: "Workflow steps" });
		const loop = await tree
			.getByRole("treeitem", { name: "Loop until raise-loop" })
			.boundingBox();
		const before = await nodes(page);
		const end = await page
			.getByRole("button", { name: "Add a step at the end of raise-loop" })
			.boundingBox();
		if (loop === null || end === null) throw new Error("not laid out");

		// Act
		await drag(
			page,
			{ x: loop.x + 80, y: loop.y + 18 },
			{ x: end.x + 20, y: end.y + end.height / 2 },
		);

		// Assert
		await expect(page.getByText(/Unsaved/)).toHaveCount(0);
		expect(await nodes(page)).toEqual(before);
		await expect(page.getByText("raise-loop was put back.")).toBeAttached();
	});

	test("does not drag a step out of a loop whose stop test reads it", async ({
		page,
	}) => {
		// Arrange
		const tree = page.getByRole("tree", { name: "Workflow steps" });
		const solve = await tree
			.getByRole("treeitem", { name: "Solve step solve" })
			.boundingBox();
		const loop = await tree
			.getByRole("treeitem", { name: "Loop until raise-loop" })
			.boundingBox();
		const before = await nodes(page);
		if (solve === null || loop === null) throw new Error("not laid out");

		// Act
		await drag(
			page,
			{ x: solve.x + 20, y: solve.y + solve.height / 2 },
			{ x: loop.x + 40, y: loop.y - 8 },
		);

		// Assert
		await expect(
			page.getByText(
				"solve cannot move there: the stop test of raise-loop reads it.",
			),
		).toBeVisible();
		await expect(page.getByText(/Unsaved/)).toHaveCount(0);
		expect(await nodes(page)).toEqual(before);
		await expect(page.getByText("solve was put back.")).toBeAttached();
	});

	test("drags a step no stop test reads out of its loop", async ({ page }) => {
		// Arrange
		const tree = page.getByRole("tree", { name: "Workflow steps" });
		const raise = await tree
			.getByRole("treeitem", { name: "Change step raise" })
			.boundingBox();
		const loop = await tree
			.getByRole("treeitem", { name: "Loop until raise-loop" })
			.boundingBox();
		if (raise === null || loop === null) throw new Error("not laid out");

		// Act
		await drag(
			page,
			{ x: raise.x + 20, y: raise.y + raise.height / 2 },
			{ x: loop.x + 40, y: loop.y - 8 },
		);

		// Assert
		await expect
			.poll(() => nodes(page))
			.toEqual([
				"Load step load",
				"Change step raise",
				"Loop until raise-loop",
				"Solve step solve",
				"Save step save",
			]);
		await expect(page.getByText("raise was moved.")).toBeAttached();
	});

	test("does not drag a step pressed on its value", async ({ page }) => {
		// Arrange
		const tree = page.getByRole("tree", { name: "Workflow steps" });
		const value = await tree
			.getByRole("treeitem", { name: "Save step save" })
			.getByRole("button")
			.first()
			.boundingBox();
		const solve = await tree
			.getByRole("treeitem", { name: "Solve step solve" })
			.boundingBox();
		if (value === null || solve === null) throw new Error("not laid out");

		// Act
		await drag(
			page,
			{ x: value.x + value.width / 2, y: value.y + value.height / 2 },
			{ x: solve.x + 40, y: solve.y - 8 },
		);

		// Assert
		await expect(page.getByText(/Unsaved/)).toHaveCount(0);
	});
});

test("builds a loop that solves until feasible, and saves it", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `looped-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await expect(
		await request.post("/api/projects", { data: { name: project } }),
	).toBeOK();
	await expect(
		await request.post(`/api/projects/${project}/networks`, {
			data: {
				name: "zonal",
				framework: "PyPSA",
				timesteps: ["2030-01-01T00:00"],
			},
		}),
	).toBeOK();
	await page.goto(`/projects/${project}`);
	const tree = page.getByRole("tree", { name: "Workflow steps" });
	const add = async (gap: string, entry: string) => {
		await page.getByRole("button", { name: gap }).click();
		await page.getByRole("option", { name: entry, exact: true }).click();
		await expect(page.getByRole("dialog")).toHaveCount(0);
	};

	// Act
	await page.getByRole("button", { name: "New workflow" }).click();
	const dialog = page.getByRole("dialog", { name: "New workflow" });
	await dialog.getByLabel("Name").fill("looped");
	await dialog.getByRole("button", { name: "Create" }).click();
	await page.getByRole("button", { name: "Add input" }).click();
	await page.getByRole("menuitem", { name: "Network", exact: true }).click();
	await page.getByRole("menuitem", { name: `${project} / zonal` }).click();
	await add("Add the first step", "Load");
	await add("Add a step at the end", "Loop until…");
	await add("Add a step at the end of loop", "Solve");
	await add("Add a step at the end of loop", "Remove constraint");
	await tree
		.getByRole("treeitem", { name: /^Remove constraint step/ })
		.getByRole("button", { name: "Name", exact: true })
		.click();
	await page.getByRole("textbox", { name: "Name", exact: true }).fill("cap");
	await page.keyboard.press("Enter");
	const loop = tree.getByRole("treeitem", { name: "Loop until loop" });
	await loop
		.getByRole("button", { name: "Most passes of loop", exact: true })
		.click();
	await page
		.getByRole("textbox", { name: "Most passes of loop", exact: true })
		.fill("5");
	await page.keyboard.press("Enter");
	await page.getByRole("button", { name: "Save version" }).click();

	// Assert
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await page.reload();
	await expect(
		loop.getByRole("button", { name: "Test of loop: solve.is_feasible" }),
	).toBeVisible();
	await expect(
		loop.getByRole("button", { name: "Most passes of loop", exact: true }),
	).toHaveText("5");
	await expect(
		loop.getByRole("button", { name: "What loop gives: solve.network" }),
	).toBeVisible();
	await expect(page.getByText(/Unsaved/)).toHaveCount(0);
});

test("views an old version and restores it", async ({ page, request }) => {
	// Arrange
	const project = `history-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await expect(
		await request.post("/api/projects", { data: { name: project } }),
	).toBeOK();
	const formWith = (input: string) => ({
		name: "history-demo",
		variables: [{ name: input, type: "float", default: 1 }],
		steps: [],
	});
	const created = await request.post(`/api/projects/${project}/workflows`, {
		data: { title: "history-demo", workflow: formWith("a") },
	});
	await expect(created).toBeOK();
	const v1 = (await created.json()) as { version: { version_id: string } };
	await expect(
		await request.put(`/api/projects/${project}/workflows/history-demo`, {
			data: { title: "history-demo", workflow: formWith("b") },
			headers: { "If-Match": `"${v1.version.version_id}"` },
		}),
	).toBeOK();
	await page.goto(`/projects/${project}/workflows/history-demo`);
	const inputs = page.getByRole("group", { name: "Inputs" });
	await expect(inputs.getByText("b", { exact: true })).toBeVisible();

	// Act
	await page.getByRole("button", { name: "V2, open versions" }).click();
	await page.getByRole("menuitem", { name: /^v1/ }).click();
	const banner = page.getByRole("status", { name: "Viewing version 1" });
	await expect(banner).toBeVisible();
	await expect(inputs.getByText("a", { exact: true })).toBeVisible();
	await expect(inputs.getByRole("button")).toHaveCount(0);
	await banner.getByRole("button", { name: "Restore this version…" }).click();
	await page
		.getByRole("dialog", { name: "Restore version 1?" })
		.getByRole("button", { name: "Restore" })
		.click();

	// Assert
	await expect(banner).toHaveCount(0);
	const badge = page.getByRole("button", { name: "V3, open versions" });
	await expect(badge).toBeVisible();
	await expect(inputs.getByText("a", { exact: true })).toBeVisible();
	await expect(inputs.getByRole("button").first()).toBeVisible();
	await badge.click();
	await expect(page.getByRole("menuitem", { name: /^v2/ })).toBeVisible();
	await expect(page.getByRole("menuitem", { name: /^v3/ })).toContainText(
		"from v1",
	);
});

// An e2e network holds no components, so a Solve fails for want of costs; Load then
// Save as a new network both succeed on it.
test("runs a workflow and sees each step end", async ({ page, request }) => {
	// Arrange
	const project = `runs-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await expect(
		await request.post("/api/projects", { data: { name: project } }),
	).toBeOK();
	await expect(
		await request.post(`/api/projects/${project}/networks`, {
			data: {
				name: "zonal",
				framework: "PyPSA",
				timesteps: ["2030-01-01T00:00"],
			},
		}),
	).toBeOK();
	await expect(
		await request.post(`/api/projects/${project}/workflows`, {
			data: {
				title: "run-demo",
				workflow: {
					name: "run-demo",
					variables: [
						{
							name: "base",
							type: "NetworkRef",
							framework: "pypsa",
							default: { project, name: "zonal" },
						},
					],
					steps: [
						{
							kind: "step",
							id: "load",
							step: "workflow.load",
							input: { $var: "base" },
						},
						{
							kind: "step",
							id: "save",
							step: "workflow.save",
							keywords: { as_new_network: { project, name: "zonal-out" } },
						},
					],
				},
			},
		}),
	).toBeOK();
	await page.goto(`/projects/${project}/workflows/run-demo`);
	const bar = page.getByRole("button", { name: "Run", exact: true });

	// Act
	await bar.click();

	// Assert
	await expect(
		page.getByRole("treeitem", { name: /^Load step load, Succeeded/ }),
	).toBeVisible({ timeout: 30_000 });
	await expect(
		page.getByRole("treeitem", { name: /^Save step save, Succeeded/ }),
	).toBeVisible({ timeout: 30_000 });
	await expect(bar).toBeVisible();
	await expect(page.getByText("run-demo: Succeeded")).toBeVisible();
	await page.goto(`/projects/${project}`);
	await expect(page.getByText(/^Succeeded/)).toBeVisible();
});

test("runs a workflow and reads what Solve gave", async ({ page, request }) => {
	// Arrange
	const project = `outputs-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const posted = async (path: string, data: object) =>
		expect(await request.post(path, { data })).toBeOK();
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: "grid",
		framework: "PyPSA",
		timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
	});
	const create = (type: string, name: string, body: object) => ({
		op: "create",
		type,
		name,
		body,
	});
	await posted(`/api/projects/${project}/networks/grid/components:batch`, {
		operations: [
			create("carriers", "gas", { co2_emissions: 0.2 }),
			create("buses", "north", { x: 10, y: 54 }),
			create("generators", "gas-north", {
				bus: "north",
				carrier: "gas",
				p_nom: 300,
				marginal_cost: 50,
			}),
			create("loads", "demand", { bus: "north", p_set: 100 }),
		],
		title: "Seed",
	});
	await posted(`/api/projects/${project}/workflows`, {
		title: "solve-demo",
		workflow: {
			name: "solve-demo",
			variables: [
				{
					name: "base",
					type: "NetworkRef",
					framework: "pypsa",
					default: { project, name: "grid" },
				},
			],
			steps: [
				{
					kind: "step",
					id: "load",
					step: "workflow.load",
					input: { $var: "base" },
				},
				{ kind: "step", id: "solve", step: "workflow.solve" },
			],
		},
	});
	await page.goto(`/projects/${project}/workflows/solve-demo`);
	await page.getByRole("button", { name: "Run", exact: true }).click();
	const solve = page.getByRole("treeitem", {
		name: /^Solve step solve, Succeeded/,
	});
	await expect(solve).toBeVisible({ timeout: 60_000 });

	// Act
	await solve.click();
	await page.getByRole("tab", { name: "Output" }).click();
	const output = page.getByRole("tabpanel", { name: "Output" });
	const tables = output.getByRole("grid", { name: "Tables" });
	await tables
		.getByRole("gridcell", { name: /^Generator/ })
		.first()
		.click();

	// Assert
	const card = page.getByRole("region", { name: "Output of solve" });
	await expect(card.getByText("is feasible")).toBeVisible();
	await expect(card.getByText("Yes")).toBeVisible();
	await expect(output.getByText(/^\d+ rows?$|^First /)).toBeVisible();
});

test("views an earlier run and runs from its step", async ({
	page,
	request,
}) => {
	test.setTimeout(240_000);
	// Arrange
	const project = `rerun-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const posted = async (path: string, data: object, headers = {}) => {
		const answer = await request.post(path, { data, headers });
		await expect(answer).toBeOK();
		return answer.json();
	};
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: "grid",
		framework: "PyPSA",
		timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
	});
	const create = (type: string, name: string, body: object) => ({
		op: "create",
		type,
		name,
		body,
	});
	await posted(`/api/projects/${project}/networks/grid/components:batch`, {
		operations: [
			create("carriers", "gas", { co2_emissions: 0.2 }),
			create("buses", "north", { x: 10, y: 54 }),
			create("generators", "gas-north", {
				bus: "north",
				carrier: "gas",
				p_nom: 300,
				marginal_cost: 50,
			}),
			create("loads", "demand", { bus: "north", p_set: 100 }),
		],
		title: "Seed",
	});
	const stored = await posted(`/api/projects/${project}/workflows`, {
		title: "rerun-demo",
		workflow: {
			name: "rerun-demo",
			variables: [
				{
					name: "base",
					type: "NetworkRef",
					framework: "pypsa",
					default: { project, name: "grid" },
				},
			],
			steps: [
				{
					kind: "step",
					id: "load",
					step: "workflow.load",
					input: { $var: "base" },
				},
				{ kind: "step", id: "solve", step: "workflow.solve" },
			],
		},
	});
	const runOnce = async () => {
		const run = await posted(
			`/api/projects/${project}/workflows/rerun-demo/runs`,
			{},
			{ "If-Match": `"${stored.version.version_id}"` },
		);
		await expect
			.poll(
				async () =>
					(await (await request.get(`/api/workflow-runs/${run.id}`)).json())
						.status,
				{ timeout: 60_000 },
			)
			.toBe("succeeded");
		return run.id as string;
	};
	const older = await runOnce();
	await runOnce();
	await page.goto(`/projects/${project}/workflows/rerun-demo?tab=runs`);
	const runs = page.getByRole("list", { name: "Earlier runs" });

	// Act
	await runs
		.getByRole("link", { name: new RegExp(`^${older.slice(0, 8)}`) })
		.click();
	await expect(
		page.getByRole("status", { name: `Viewing run ${older.slice(0, 8)}` }),
	).toBeVisible();
	const solve = page.getByRole("treeitem", {
		name: /^Solve step solve, Succeeded/,
	});
	await solve.hover();
	await solve.getByRole("button", { name: "Run from here" }).click();

	// Assert
	await expect(page.getByRole("status", { name: /^Viewing run/ })).toHaveCount(
		0,
	);
	await expect(
		page.getByRole("treeitem", {
			name: `Load step load, Reused from run ${older.slice(0, 8)}`,
		}),
	).toBeVisible({ timeout: 60_000 });
	await expect(
		page.getByRole("treeitem", { name: /^Solve step solve, Succeeded/ }),
	).toBeVisible({ timeout: 60_000 });
	await page.getByRole("tab", { name: "Runs" }).click();
	await expect(runs.getByRole("link")).toHaveCount(3);
});

test("renames a workflow and makes a copy", async ({ page, request }) => {
	test.setTimeout(240_000);
	// Arrange
	const project = `rename-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const posted = async (path: string, data: object, headers = {}) => {
		const answer = await request.post(path, { data, headers });
		await expect(answer).toBeOK();
		return answer.json();
	};
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: "grid",
		framework: "PyPSA",
		timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
	});
	const create = (type: string, name: string, body: object) => ({
		op: "create",
		type,
		name,
		body,
	});
	await posted(`/api/projects/${project}/networks/grid/components:batch`, {
		operations: [
			create("carriers", "gas", { co2_emissions: 0.2 }),
			create("buses", "north", { x: 10, y: 54 }),
			create("generators", "gas-north", {
				bus: "north",
				carrier: "gas",
				p_nom: 300,
				marginal_cost: 50,
			}),
			create("loads", "demand", { bus: "north", p_set: 100 }),
		],
		title: "Seed",
	});
	const stored = await posted(`/api/projects/${project}/workflows`, {
		title: "run-demo",
		workflow: {
			name: "run-demo",
			variables: [
				{
					name: "base",
					type: "NetworkRef",
					framework: "pypsa",
					default: { project, name: "grid" },
				},
			],
			steps: [
				{
					kind: "step",
					id: "load",
					step: "workflow.load",
					input: { $var: "base" },
				},
				{ kind: "step", id: "solve", step: "workflow.solve" },
			],
		},
	});
	const run = await posted(
		`/api/projects/${project}/workflows/run-demo/runs`,
		{},
		{ "If-Match": `"${stored.version.version_id}"` },
	);
	await expect
		.poll(
			async () =>
				(await (await request.get(`/api/workflow-runs/${run.id}`)).json())
					.status,
			{ timeout: 60_000 },
		)
		.toBe("succeeded");
	await page.goto(`/projects/${project}/workflows/run-demo`);
	const inputs = page.getByRole("group", { name: "Inputs" });
	await inputs.getByRole("button", { name: "Add input" }).click();
	await page.getByRole("menuitem", { name: "Number", exact: true }).click();
	await expect(page.getByText("Unsaved · 1 change")).toBeVisible();

	// Act
	await page.getByRole("button", { name: "Workflow menu" }).click();
	await page.getByRole("menuitem", { name: "Rename…" }).click();
	const rename = page.getByRole("dialog", { name: "Rename workflow" });
	await rename.getByLabel("Name").fill("run-demo-2");
	await rename.getByRole("button", { name: "Rename" }).click();

	// Assert
	await expect(page).toHaveURL(
		new RegExp(`/projects/${project}/workflows/run-demo-2(\\?|$)`),
	);
	await expect(page.getByText("Unsaved · 1 change")).toBeVisible();
	await page.getByRole("tab", { name: "Runs" }).click();
	await expect(
		page
			.getByRole("list", { name: "Earlier runs" })
			.getByRole("link", { name: new RegExp(`^${run.id.slice(0, 8)}`) }),
	).toBeVisible();
	await page.getByRole("button", { name: "Save version" }).click();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();

	// Act
	await page.getByRole("button", { name: "Workflow menu" }).click();
	await page.getByRole("menuitem", { name: "Make a copy…" }).click();
	const copy = page.getByRole("dialog", { name: "Make a copy of run-demo-2" });
	await expect(copy.getByLabel("Name")).toHaveValue("run-demo-2-copy");
	await copy.getByRole("button", { name: "Make a copy" }).click();

	// Assert
	await expect(page).toHaveURL(
		new RegExp(`/projects/${project}/workflows/run-demo-2-copy(\\?|$)`),
	);
	await expect(
		page.getByRole("button", { name: "V1, open versions" }),
	).toBeVisible();
	await expect(page.getByText(/Unsaved/)).toHaveCount(0);
	await page.goto(`/projects/${project}`);
	const grid = page.getByRole("grid", { name: "Workflows" });
	await expect(grid.getByText("run-demo-2", { exact: true })).toBeVisible();
	await expect(
		grid.getByText("run-demo-2-copy", { exact: true }),
	).toBeVisible();
	await expect(grid.getByText("run-demo", { exact: true })).toHaveCount(0);
});

test("builds a function, calls it twice and runs from inside a call", async ({
	page,
	request,
}) => {
	test.setTimeout(240_000);
	// Arrange
	const project = `functions-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const posted = async (path: string, data: object) =>
		expect(await request.post(path, { data })).toBeOK();
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: "grid",
		framework: "PyPSA",
		timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
	});
	const create = (type: string, name: string, body: object) => ({
		op: "create",
		type,
		name,
		body,
	});
	await posted(`/api/projects/${project}/networks/grid/components:batch`, {
		operations: [
			create("carriers", "gas", { co2_emissions: 0.2 }),
			create("buses", "north", { x: 10, y: 54 }),
			create("generators", "gas", {
				bus: "north",
				carrier: "gas",
				p_nom: 300,
				marginal_cost: 50,
			}),
			create("loads", "demand", { bus: "north", p_set: 100 }),
		],
		title: "Seed",
	});
	await posted(`/api/projects/${project}/workflows`, {
		title: "run-demo",
		workflow: {
			name: "run-demo",
			variables: [
				{
					name: "base",
					type: "NetworkRef",
					framework: "pypsa",
					default: { project, name: "grid" },
				},
			],
			steps: [
				{
					kind: "step",
					id: "load",
					step: "workflow.load",
					input: { $var: "base" },
				},
			],
		},
	});
	await page.goto(`/projects/${project}/workflows/run-demo`);
	const tree = page.getByRole("tree", { name: "Workflow steps" });
	const add = async (gap: string, entry: string, within = tree) => {
		await within.getByRole("button", { name: gap, exact: true }).click();
		await page.getByRole("option", { name: entry, exact: true }).click();
		await expect(page.getByRole("dialog")).toHaveCount(0);
	};

	// Act
	await add("Add a step at the end", "New function");
	const opened = tree.getByRole("treeitem", { name: /^function function/ });
	await add("Add a step at the end", "Change", opened);
	const change = opened.getByRole("treeitem", { name: /^Change step change/ });
	const enter = async (label: string, text: string) => {
		await change.getByRole("button", { name: label, exact: true }).click();
		await page.getByRole("textbox", { name: label, exact: true }).fill(text);
		await page.keyboard.press("Enter");
	};
	await enter("Component type", "Generator");
	await enter("Name", "gas");
	await change.getByRole("button", { name: "Change another value" }).click();
	await change
		.getByRole("button", { name: "Attribute of the change of bus" })
		.click();
	await page.getByRole("combobox", { name: "Search" }).fill("p_nom");
	await page.getByRole("option", { name: "Use p_nom" }).click();
	await change.getByRole("combobox", { name: "How p_nom changes" }).click();
	await page.getByRole("option", { name: "add", exact: true }).click();
	const strip = page.getByRole("group", { name: "Functions" });
	await strip.getByRole("button", { name: "function 1 use" }).click();
	await page.getByRole("tab", { name: "Step" }).click();
	const dock = page.getByRole("tabpanel", { name: "Step" });
	const rename = async (label: string, text: string) => {
		await dock.getByRole("textbox", { name: label, exact: true }).fill(text);
		await page.keyboard.press("Enter");
	};
	await rename("Name", "add-gas");
	await dock.getByRole("button", { name: "Add a parameter" }).click();
	await rename("Name of value", "mw");
	await rename("Default of mw", "10");
	const first = tree.getByRole("treeitem", { name: /^add-gas function/ });
	const amount = first
		.getByRole("treeitem", { name: /^Change step change/ })
		.getByRole("button", { name: "Amount of p_nom", exact: true });
	await amount.hover();
	await first
		.getByRole("button", { name: "Read amount of p_nom from…" })
		.click();
	await page.getByRole("option", { name: /^mw/ }).click();
	await dock.getByRole("button", { name: "Choose what add-gas gives" }).click();
	await page.getByRole("option", { name: "change a network" }).click();
	await first.getByRole("button", { name: "Fold function" }).click();
	await add("Add a step at the end", "Loop until…");
	await add("Add a step at the end of loop", "Solve");
	await add("Add a step at the end of loop", "add-gas");
	await dock.getByRole("button", { name: "Choose what net reads" }).click();
	await page.getByRole("option", { name: /^solve\.network/ }).click();
	await dock.getByLabel("Mw", { exact: true }).fill("20");
	const loop = tree.getByRole("treeitem", { name: /^Loop until loop/ });
	await loop
		.getByRole("button", { name: "Test of loop: solve.is_feasible" })
		.click();
	await page.getByRole("option", { name: /The pass number/ }).click();
	await loop
		.getByRole("combobox", { name: "How test of loop compares" })
		.click();
	await page.getByRole("option", { name: "≥" }).click();
	await loop
		.getByRole("button", {
			name: "What test of loop compares with",
			exact: true,
		})
		.click();
	await page
		.getByRole("textbox", { name: "What test of loop compares with" })
		.fill("2");
	await page.keyboard.press("Enter");
	await page.getByRole("button", { name: "Save version" }).click();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Run", exact: true }).click();
	await expect(page.getByText("run-demo: Succeeded")).toBeVisible({
		timeout: 60_000,
	});
	for (const name of [
		/^Load step load, Succeeded/,
		/^add-gas function, Succeeded/,
		/^Loop until loop, Succeeded/,
		/^Solve step solve, Succeeded/,
	])
		await expect(tree.getByRole("treeitem", { name })).toBeVisible();
	await first.hover();
	await first.getByRole("button", { name: "Output", exact: true }).click();
	await expect(
		page.getByRole("region", { name: "Output of function" }),
	).toBeVisible();
	await loop
		.getByRole("group", { name: "Passes of loop" })
		.getByRole("button", { name: "1", exact: true })
		.click();
	await loop.getByRole("button", { name: "Unfold add-gas" }).click();
	const second = loop
		.getByRole("treeitem", { name: /^add-gas add-gas, Succeeded/ })
		.getByRole("treeitem", { name: /^Change step change, Succeeded/ });
	await second.hover();
	await second.getByRole("button", { name: "Run from here" }).click();

	// Assert
	await expect(
		tree.getByRole("treeitem", { name: /^add-gas function, Reused from run/ }),
	).toBeVisible({ timeout: 60_000 });
	await expect(
		tree.getByRole("treeitem", { name: /^Loop until loop, Succeeded/ }),
	).toBeVisible({ timeout: 60_000 });
	await expect(
		strip.getByRole("button", { name: "add-gas 2 uses" }),
	).toBeVisible();
	await strip.getByRole("button", { name: "add-gas 2 uses" }).click();
	await page.getByRole("tab", { name: "Step" }).click();
	await dock.getByRole("button", { name: "Delete function" }).click();
	await expect(page.getByText("add-gas is still called")).toBeVisible();
	await expect(
		page.getByText("Remove its 2 call steps, then delete the function."),
	).toBeVisible();
});
