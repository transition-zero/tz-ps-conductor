import { type APIRequestContext, expect, test } from "@playwright/test";

async function solvedNetwork(request: APIRequestContext) {
	const project = `home-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const network = `dispatch-${project}`;
	await request.post("/api/projects", { data: { name: project } });
	await request.post(`/api/projects/${project}/networks`, {
		data: { name: network, framework: "PyPSA", timesteps: ["t0", "t1"] },
	});
	await request.post(
		`/api/projects/${project}/networks/${network}/components:batch`,
		{
			data: {
				operations: [
					{ op: "create", type: "buses", name: "bus", body: {} },
					{
						op: "create",
						type: "loads",
						name: "demand",
						body: { bus: "bus", p_set: 50 },
					},
					{
						op: "create",
						type: "generators",
						name: "gas",
						body: { bus: "bus", p_nom: 100, marginal_cost: 10 },
					},
				],
				title: "Seed",
			},
		},
	);
	const run = await request.post(
		`/api/projects/${project}/networks/${network}/runs`,
	);
	expect(run.status()).toBe(202);
	const { id } = await run.json();
	return { project, network, run: id as string };
}

test("a solve shows on Home and settles without a reload, and its project has a card", async ({
	page,
	request,
}) => {
	// Arrange
	const { project, network, run } = await solvedNetwork(request);

	// Act
	await page.goto("/");

	// Assert
	const runs = page.getByRole("region", { name: "Recent runs" });
	const card = runs.getByRole("link").first();
	await expect(card).toContainText(network);
	await expect(card).toContainText("Succeeded", { timeout: 30_000 });
	const projects = page.getByRole("region", { name: "Projects" });
	await expect(
		projects.getByRole("link", { name: new RegExp(`^${project}`) }),
	).toContainText("1 network · Updated");

	await card.click();
	await expect(page).toHaveURL(
		`/projects/${project}/networks/${network}/solve?run=${run}`,
	);
});

test("scrolling past the header keeps it at the top, smaller, with New project in reach", async ({
	page,
	request,
}) => {
	// Arrange
	await solvedNetwork(request);
	await page.setViewportSize({ width: 1440, height: 400 });
	await page.goto("/");
	const heading = page.getByRole("heading", { name: "Home", level: 1 });
	await expect(heading).toHaveCSS("font-size", "24px");

	// Act
	await page.mouse.wheel(0, 600);

	// Assert
	await expect(heading).toHaveCSS("font-size", "20px");
	await expect(
		page.getByRole("button", { name: "New project" }),
	).toBeInViewport();
});

test("a solved network lists under Networks with its project and last solve, and its bus count opens its buses", async ({
	page,
	request,
}) => {
	// Arrange
	const { project, network } = await solvedNetwork(request);

	// Act
	await page.goto("/");

	// Assert
	const row = page
		.getByRole("region", { name: "Networks" })
		.getByRole("row")
		.filter({ hasText: network });
	await expect(row).toContainText(project);
	await expect(row).toContainText("Succeeded", { timeout: 30_000 });

	await row.getByTitle("Open buses").click();
	await expect(page).toHaveURL(
		`/projects/${project}/networks/${network}/components/buses`,
	);

	await page.goto("/");
	await row.getByText(project, { exact: true }).click();
	await expect(page).toHaveURL(`/projects/${project}/networks/${network}`);
});

test("New project creates a project and opens it, and Home then lists it", async ({
	page,
}) => {
	// Arrange
	const project = `made-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await page.goto("/");

	// Act
	await page.getByRole("button", { name: "New project" }).click();
	const dialog = page.getByRole("dialog", { name: "New project" });
	await dialog.getByLabel("Name").fill(project);
	await dialog.getByLabel("Description").fill("Made from Home");
	await dialog.getByRole("button", { name: "Create project" }).click();

	// Assert
	await expect(page).toHaveURL(`/projects/${project}`);
	await expect(page.getByText(`${project} created`)).toBeVisible();
	await page.goto("/");
	await expect(
		page
			.getByRole("region", { name: "Projects" })
			.getByRole("link", { name: new RegExp(`^${project}`) }),
	).toContainText("0 networks");
});

test("a network is renamed and deleted from its row, and its project deleted from its card", async ({
	page,
	request,
}) => {
	// Arrange
	const { project, network, run } = await solvedNetwork(request);
	// A run settling mid-click re-renders the row under the pointer, and the click
	// then opens the network instead of its menu.
	await expect
		.poll(
			async () => (await (await request.get(`/api/runs/${run}`)).json()).status,
			{ timeout: 120_000 },
		)
		.not.toMatch(/^(queued|running)$/);
	const renamed = `${network}-2030`;
	await page.goto("/");
	const networks = page.getByRole("region", { name: "Networks" });

	// Act
	await networks
		.getByRole("button", { name: `Actions for ${network}` })
		.click();
	await page.getByRole("menuitem", { name: "Rename…" }).click();
	const rename = page.getByRole("dialog", { name: "Rename network" });
	await rename.getByLabel("Name").fill(renamed);
	await rename.getByRole("button", { name: "Rename" }).click();

	// Assert
	await expect(networks.getByRole("link", { name: renamed })).toBeVisible();
	// The dialog gives the page its scroll back as it closes, which moves an open menu.
	await expect(rename).toBeHidden();
	// The overlay outlives the dialog while it fades out, and takes the next click.
	await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);

	// Act
	await networks
		.getByRole("button", { name: `Actions for ${renamed}` })
		.click();
	await page.getByRole("menuitem", { name: "Delete…" }).click();
	await page
		.getByRole("dialog", { name: `Delete ${renamed}?` })
		.getByRole("button", { name: "Delete" })
		.click();

	// Assert
	await expect(networks.getByRole("link", { name: renamed })).toBeHidden();

	// Act
	const card = page
		.getByRole("region", { name: "Projects" })
		.getByRole("link", { name: new RegExp(`^${project}`) });
	await card.hover();
	await page.getByRole("button", { name: `Actions for ${project}` }).click();
	await page.getByRole("menuitem", { name: "Delete project…" }).click();
	await page
		.getByRole("dialog", { name: `Delete ${project}?` })
		.getByRole("button", { name: "Delete" })
		.click();

	// Assert
	await expect(card).toBeHidden();
	await expect(page).toHaveURL("/");
});

test("a copy made from a network's row opens, and Home lists it beside the original", async ({
	page,
	request,
}) => {
	// Arrange
	const { project, network } = await solvedNetwork(request);
	const copy = `${network}-variant`;
	await page.goto("/");
	const networks = page.getByRole("region", { name: "Networks" });

	// Act
	await networks
		.getByRole("button", { name: `Actions for ${network}` })
		.click();
	await page.getByRole("menuitem", { name: "Make a copy…" }).click();
	const dialog = page.getByRole("dialog", { name: "Make a copy" });
	await expect(dialog.getByLabel("Project")).toContainText(project);
	await expect(dialog.getByLabel("Name")).toHaveValue(`${network} · copy`);
	await dialog.getByLabel("Name").fill(copy);
	await dialog.getByRole("button", { name: "Make a copy" }).click();

	// Assert
	await expect(page).toHaveURL(`/projects/${project}/networks/${copy}`);
	await page.goto("/");
	await expect(networks.getByRole("link", { name: copy })).toBeVisible();
	await expect(
		networks.getByRole("link", { name: network, exact: true }),
	).toBeVisible();
});

test("a 950 px window keeps the Name column wide enough to read a long name", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `narrow-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const network = `${project}-second-generation-decarbonisation-pathway`;
	await request.post("/api/projects", { data: { name: project } });
	const created = await request.post(`/api/projects/${project}/networks`, {
		data: { name: network, framework: "PyPSA", timesteps: ["t0"] },
	});
	expect(created.status()).toBe(201);
	await page.setViewportSize({ width: 950, height: 900 });

	// Act
	await page.goto("/");

	// Assert
	const header = page
		.getByRole("grid", { name: "Networks" })
		.getByRole("columnheader", { name: /^Name/ });
	await expect(header).toBeVisible();
	expect((await header.boundingBox())?.width).toBeGreaterThanOrEqual(180);

	const handle = header.locator(".ag-header-cell-resize");
	await expect(handle).toBeVisible();
	const bar = () =>
		handle.evaluate(
			(grip) => getComputedStyle(grip, "::after").backgroundColor,
		);
	expect(await bar()).toBe("rgba(0, 0, 0, 0)");
	await header.hover();
	const drawn = await bar();
	expect(drawn).not.toBe("rgba(0, 0, 0, 0)");
	// The token reads as a hex string, so resolve it to the rgb() the bar reports.
	expect(drawn).toBe(
		await header.evaluate((cell) => {
			const probe = document.createElement("span");
			probe.style.color = "var(--border-strong)";
			cell.append(probe);
			const colour = getComputedStyle(probe).color;
			probe.remove();
			return colour;
		}),
	);

	// The name's own tooltip then covers the header, so this hover comes last.
	await page.getByRole("link", { name: network }).hover();
	await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(network);
});
