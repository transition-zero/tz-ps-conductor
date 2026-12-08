import { expect, test } from "@playwright/test";

const create = (
	type: string,
	name: string,
	body: Record<string, unknown> = {},
) => ({ op: "create", type, name, body });

// A whole figure, not a part of a longer one.
const figure = (value: number) =>
	new RegExp(`(?<![\\d.,-])${value}(?![\\d,]|\\.\\d)`);

test("a solved network's statistics are read on the Overview card by carrier, a custom statistic added on the Statistics tab shows its value there and on the card, the Statistics tab opens at the same grouping, and the built-in statistics still show after the save", async ({
	page,
	request,
}) => {
	// Setup, a solve and two page loads outlast the default 30 s.
	test.setTimeout(180_000);

	// Arrange
	const project = `statistics-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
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
	await posted(`${base}/components:batch`, {
		title: "Seed",
		operations: [
			create("carriers", "gas"),
			create("buses", "north"),
			create("loads", "demand", { bus: "north", p_set: 100 }),
			create("generators", "gas-north", {
				bus: "north",
				carrier: "gas",
				p_nom: 300,
				marginal_cost: 50,
			}),
		],
	});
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

	// Act
	await page.goto(`/projects/${project}/networks/${network}`);
	const card = page.getByRole("region", { name: "Statistics" });
	const groupBy = card.getByRole("group", { name: "Group by" });
	const built = card.getByRole("grid", { name: "Built-in statistics" });
	await groupBy.getByRole("button", { name: "Component type" }).click();

	// Assert
	await expect(
		built.getByRole("gridcell", { name: "Generator", exact: true }),
	).toBeVisible();
	await expect(
		built.getByRole("gridcell", { name: "gas", exact: true }),
	).toHaveCount(0);

	// Act
	await groupBy.getByRole("button", { name: "Carrier" }).click();

	// Assert
	await expect(
		built.getByRole("gridcell", { name: "gas", exact: true }),
	).toBeVisible();
	await expect(
		built.getByRole("gridcell", { name: "Generator", exact: true }),
	).toHaveCount(0);
	await expect(
		built.getByRole("columnheader", { name: /^optimal_capacity/ }),
	).toBeVisible();

	// Act
	await card.getByRole("link", { name: "Open table" }).click();
	await page
		.getByRole("region", { name: "Custom statistics" })
		.getByRole("button", { name: "Add custom statistic" })
		.click();
	const panel = page.getByRole("dialog", { name: "Add custom statistic" });
	await panel.getByRole("textbox", { name: "name" }).fill("Gas supply");
	await panel
		.getByRole("textbox", { name: "expression" })
		.fill('sum(supply(Generator[carrier="gas"]))');
	await panel.getByRole("button", { name: "Save", exact: true }).click();

	// Assert
	await expect(panel).toBeHidden();
	await expect(page.getByRole("article", { name: "Gas supply" })).toContainText(
		figure(200),
	);

	// Act
	await page.goto(`/projects/${project}/networks/${network}`);

	// Assert
	const list = card.getByRole("list", { name: "Custom statistics" });
	const row = list.getByRole("listitem").filter({ hasText: "Gas supply" });
	await expect(row).toContainText(figure(200));

	// Act
	await page.reload();

	// Assert
	const gas = built.getByRole("row").filter({
		has: page.getByRole("gridcell", { name: "gas", exact: true }),
	});
	await expect(gas.locator('[col-id="measure:optimal_capacity"]')).toHaveText(
		"300",
	);
	await expect(gas.locator('[col-id="measure:supply"]')).toHaveText("200");

	// Act
	await card.getByRole("link", { name: "Open table" }).click();

	// Assert
	await expect(page).toHaveURL(/\/statistics\?group=carrier$/);
	await expect(
		page.getByRole("heading", { level: 1, name: "Statistics" }),
	).toBeVisible();
	await expect(
		page
			.getByRole("group", { name: "Group by" })
			.getByRole("button", { name: "Carrier" }),
	).toHaveAttribute("aria-pressed", "true");
	const tabGas = page
		.getByRole("grid", { name: "Built-in statistics" })
		.getByRole("row")
		.filter({ has: page.getByRole("gridcell", { name: "gas", exact: true }) });
	await expect(
		tabGas.locator('[col-id="measure:optimal_capacity"]'),
	).toHaveText("300");
	await expect(tabGas.locator('[col-id="measure:supply"]')).toHaveText("200");
	await expect(page.getByRole("article", { name: "Gas supply" })).toContainText(
		figure(200),
	);
});
