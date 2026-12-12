import { expect, test } from "@playwright/test";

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
