import {
	type APIRequestContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";

const HOURS = 48;
const snapshots = Array.from(
	{ length: HOURS },
	(_, hour) =>
		`2030-01-0${1 + Math.floor(hour / 24)}T${String(hour % 24).padStart(2, "0")}:00`,
);
const wave = (scale: number, offset: number, phase = 0) =>
	snapshots.map(
		(_, hour) =>
			offset + scale * Math.sin(((hour % 24) / 24) * 2 * Math.PI + phase),
	);

async function unsolvedNetwork(request: APIRequestContext) {
	const project = `charts-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const network = "grid";
	const base = `/api/projects/${project}/networks/${network}`;
	expect(
		(await request.post("/api/projects", { data: { name: project } })).ok(),
	).toBe(true);
	expect(
		(
			await request.post(`/api/projects/${project}/networks`, {
				data: { name: network, framework: "PyPSA", timesteps: snapshots },
			})
		).ok(),
	).toBe(true);
	const create = (type: string, name: string, body: object) => ({
		op: "create",
		type,
		name,
		body,
	});
	const seeded = await request.post(`${base}/components:batch`, {
		data: {
			operations: [
				create("carriers", "gas", { co2_emissions: 0.2, color: "#c2410c" }),
				create("carriers", "wind", { color: "#0ea5e9" }),
				create("carriers", "solar", { color: "#eab308" }),
				create("carriers", "battery", { color: "#7c3aed" }),
				create("buses", "north", {}),
				create("buses", "south", {}),
				create("lines", "north-south", {
					bus0: "north",
					bus1: "south",
					s_nom: 50,
					x: 0.1,
					r: 0.01,
				}),
				...(
					[
						["gas-north", "north", "gas", 300, 50, 400],
						["wind-north", "north", "wind", 200, 0, 1000],
						["gas-south", "south", "gas", 200, 60, 400],
						["solar-south", "south", "solar", 250, 0, 600],
					] as const
				).map(([name, bus, carrier, p_nom, marginal_cost, capital_cost]) =>
					create("generators", name, {
						bus,
						carrier,
						p_nom,
						marginal_cost,
						capital_cost,
					}),
				),
				create("storage_units", "battery-south", {
					bus: "south",
					carrier: "battery",
					p_nom: 20,
					max_hours: 4,
				}),
				create("loads", "demand-north", { bus: "north" }),
				create("loads", "demand-south", { bus: "south" }),
			],
			title: "Seed",
		},
	});
	expect(seeded.ok()).toBe(true);
	const series = await request.patch(`${base}/series`, {
		data: {
			generators: {
				p_max_pu: {
					"wind-north": wave(0.4, 0.5, 1),
					"solar-south": wave(1, 0, -Math.PI / 2).map((v) => Math.max(0, v)),
				},
			},
			loads: {
				p_set: {
					"demand-north": wave(50, 150),
					"demand-south": wave(40, 120, Math.PI / 2),
				},
			},
		},
	});
	expect(series.status()).toBe(200);
	const { version_id } = await series.json();
	return { project, network, base, unsolved: version_id as string };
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

const card = (page: Page, id: string) =>
	page.locator(`[data-chart-id="${id}"]`).getByRole("region");

const plot = (page: Page, id: string, name: string | RegExp) =>
	card(page, id).getByRole("img", { name });

const panels = (page: Page) => [
	plot(page, "dispatch", /: north$/),
	plot(page, "dispatch", /: south$/),
];

const marks = (page: Page) =>
	Promise.all(panels(page).map((panel) => panel.locator("rect").count()));

// One column of marks per time bucket drawn.
const buckets = (page: Page) =>
	Promise.all(
		panels(page).map((panel) =>
			panel
				.locator("rect")
				.evaluateAll(
					(rects) => new Set(rects.map((rect) => rect.getAttribute("x"))).size,
				),
		),
	);

const order = (page: Page) =>
	page
		.locator("[data-chart-id]")
		.evaluateAll((cards) =>
			cards.map((each) => each.getAttribute("data-chart-id")),
		);

async function customise(page: Page, id: string) {
	await card(page, id)
		.getByRole("button", { name: /^Customise/ })
		.click();
	return page.getByRole("complementary", { name: "Customise" });
}

async function choose(
	page: Page,
	options: Locator,
	label: string,
	option: string,
) {
	await options.getByLabel(label, { exact: true }).click();
	await page.getByRole("option", { name: option, exact: true }).click();
}

async function close(page: Page) {
	await page.getByRole("button", { name: "Done" }).click();
	await expect(
		page.getByRole("complementary", { name: "Customise" }),
	).toBeHidden();
}

test("the Visualisation tab charts a network before and after a real solve, and keeps what the modeller changes", async ({
	page,
	request,
}) => {
	test.setTimeout(240_000);
	await page.setViewportSize({ width: 1440, height: 900 });
	const { project, network, base, unsolved } = await unsolvedNetwork(request);
	const tab = `/projects/${project}/networks/${network}/visualisation`;

	await test.step("input charts", async () => {
		await page.goto(tab);

		await expect(
			plot(page, "installed-capacity", "Installed capacity by carrier"),
		).toBeVisible();
		await card(page, "demand").scrollIntoViewIfNeeded();
		await expect(plot(page, "demand", "Demand over time")).toBeVisible();
		await card(page, "input-investment-cost").scrollIntoViewIfNeeded();
		await expect(
			plot(page, "input-investment-cost", "Planned investment cost by carrier"),
		).toBeVisible();
		await expect(page.getByRole("tab", { name: "Results" })).toBeHidden();
		await expect(
			page.getByRole("region", { name: "Run summary" }),
		).toBeHidden();
	});

	await test.step("a solve", async () => {
		await solve(request, base);
	});

	await test.step("result charts and the summary", async () => {
		await page.reload();

		const summary = page.getByRole("region", { name: "Run summary" });
		await expect(summary.getByText("Succeeded")).toBeVisible();
		await expect(summary.getByText("48 snapshots")).toBeVisible();
		await page.getByRole("tab", { name: "Results" }).click();
		await expect(page.getByRole("figure", { name: "Objective" })).toContainText(
			/\d/,
		);
		await expect(
			page.getByRole("figure", { name: "Total system capacity" }),
		).toContainText(/\D950\s?MW/);
		const generation = card(page, "dispatch");
		await generation.scrollIntoViewIfNeeded();
		await expect(
			generation.getByRole("heading", {
				name: "Dispatch over time by carrier",
			}),
		).toBeVisible();
		await expect(
			generation.getByRole("button", { name: "gas", exact: true }),
		).toBeVisible();
		await card(page, "storage-dispatch").scrollIntoViewIfNeeded();
		await expect(
			plot(page, "storage-dispatch", "Storage dispatch over time by carrier"),
		).toBeVisible();
	});

	await test.step("Customise with a reload", async () => {
		await page.getByRole("tab", { name: "Overview" }).click();
		const options = await customise(page, "capacity-by-bus");
		await choose(page, options, "Chart type", "Bar");
		await close(page);
		await expect(
			card(page, "capacity-by-bus").getByRole("button", {
				name: "Customise, changed from its preset",
			}),
		).toBeVisible();
		// A change saves once changes pause, the first one after the starting views.
		await expect(page.getByText(/cards · Saved$/)).toBeVisible();

		await page.reload();

		await expect(
			card(page, "capacity-by-bus").getByRole("button", {
				name: "Customise, changed from its preset",
			}),
		).toBeVisible();
		const reopened = await customise(page, "capacity-by-bus");
		await expect(reopened.getByLabel("Chart type", { exact: true })).toHaveText(
			/^Bar/,
		);
		await close(page);
	});

	await test.step("facets with a shared legend", async () => {
		await page.getByRole("tab", { name: "Results" }).click();
		const options = await customise(page, "dispatch");
		await choose(page, options, "Facet by", "Bus");
		// The steps below count a column chart's bars; the starting chart is an area.
		await choose(page, options, "Chart type", "Stacked column");
		await close(page);

		const generation = card(page, "dispatch");
		for (const panel of panels(page)) await expect(panel).toBeVisible();
		const before = await marks(page);
		const gas = generation.getByRole("button", { name: "gas", exact: true });
		await expect(gas).toHaveCount(1);
		await gas.click();
		await expect(gas).toHaveAttribute("aria-pressed", "false");
		await expect
			.poll(async () =>
				(await marks(page)).map(
					(count, at) => count > 0 && count < (before[at] ?? 0),
				),
			)
			.toEqual([true, true]);
		for (const panel of panels(page)) await expect(panel).toBeVisible();
		await expect(
			generation.getByRole("button", { name: "Show all" }),
		).toBeVisible();
	});

	await test.step("a zoom", async () => {
		const generation = card(page, "dispatch");
		const layer = generation.locator('[data-slot="chart-zoom-layer"]').first();
		await layer.scrollIntoViewIfNeeded();
		const start = generation.getByRole("slider", {
			name: "Start of the time window",
		});
		const end = generation.getByRole("slider", {
			name: "End of the time window",
		});
		await expect(start).toHaveAttribute("aria-valuenow", "0");
		await expect(end).toHaveAttribute("aria-valuenow", String(HOURS - 1));
		const before = await buckets(page);
		const box = await layer.boundingBox();
		if (!box) throw new Error("The generation chart draws no plot.");
		const y = box.y + box.height / 2;
		await page.mouse.move(box.x + box.width * 0.3, y);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width * 0.7, y, { steps: 8 });
		await page.mouse.up();

		await expect(
			generation.getByRole("button", { name: "Reset zoom" }),
		).toBeVisible();
		await expect(start).toHaveAttribute("aria-valuenow", /^\d+$/);
		await expect(end).toHaveAttribute("aria-valuenow", /^\d+$/);
		await expect
			.poll(async () => Number(await start.getAttribute("aria-valuenow")))
			.toBeGreaterThan(0);
		await expect
			.poll(async () => Number(await end.getAttribute("aria-valuenow")))
			.toBeLessThan(HOURS - 1);
		for (const panel of panels(page)) await expect(panel).toBeVisible();
		await expect
			.poll(async () =>
				(await buckets(page)).map(
					(count, at) => count > 1 && count < (before[at] ?? 0),
				),
			)
			.toEqual([true, true]);
	});

	await test.step("a drag to reorder", async () => {
		const before = await order(page);
		const [first, second] = before;
		const handle = page
			.locator(`[data-chart-id="${second}"]`)
			.getByRole("button", { name: /^Drag / });
		const target = page.locator(`[data-chart-id="${first}"]`);
		await target.scrollIntoViewIfNeeded();
		await expect(handle).toBeInViewport();
		await handle.focus();
		await page.keyboard.press("Space");
		await expect(page.getByText(/^Picked up /)).toBeAttached();
		await page.keyboard.press("ArrowLeft");
		await expect(page.getByText(/ is at position 1 of /)).toBeAttached();
		await page.keyboard.press("Space");

		await expect
			.poll(() => order(page))
			.toEqual([second, first, ...before.slice(2)]);
		await expect(page.getByText(/cards · Saved$/)).toBeVisible();
		await page.reload();
		await expect
			.poll(() => order(page))
			.toEqual([second, first, ...before.slice(2)]);
	});

	await test.step("a written formula", async () => {
		await page.getByRole("button", { name: "Add card" }).first().click();
		await page.getByRole("menuitem", { name: /^Chart/ }).click();
		const options = page.getByRole("complementary", { name: "Customise" });
		await choose(page, options, "Component", "Generators");
		await options.getByLabel("Value", { exact: true }).click();
		await page.getByRole("button", { name: "Write a formula…" }).click();
		const formula = options;
		await formula
			.getByRole("textbox", { name: "Expression" })
			.fill("Generator.p_nom * 2");
		await expect(formula.getByText("Checks out")).toBeVisible();
		await formula.getByRole("button", { name: "Apply" }).click();
		await expect(options.getByLabel("Value", { exact: true })).toBeFocused();
		await page.getByRole("button", { name: "Add to Results" }).click();
		await expect(options).toBeHidden();

		const added = page.locator("[data-chart-id]").last().getByRole("region");
		await added.scrollIntoViewIfNeeded();
		await expect(added.getByText("ƒ Generator.p_nom * 2")).toBeVisible();
		await expect(
			added.getByRole("img", { name: "Generator.p_nom * 2 by component" }),
		).toBeVisible();
	});

	await test.step("a Markdown card", async () => {
		await page.getByRole("button", { name: "Add card" }).first().click();
		await page.getByRole("menuitem", { name: /^Markdown/ }).click();
		const text = page.getByRole("textbox", { name: "New Markdown" });
		await expect(text).toBeFocused();
		await page.keyboard.type("# Key findings\n- Solar **grows**");
		await page.getByRole("button", { name: "Add to Results" }).click();
		await expect(text).toBeHidden();

		const added = page.getByRole("region", { name: "Key findings" });
		await expect(
			added.getByRole("heading", { level: 1, name: "Key findings" }),
		).toBeVisible();
		await expect(page.getByText(/cards · Saved$/)).toBeVisible();
		const frame = page.locator("[data-chart-id]", { has: added });
		await frame.hover();
		await expect(frame.locator("[data-resize=n], [data-resize=s]")).toHaveCount(
			2,
		);
		await page.reload();
		await expect(added.locator("strong")).toHaveText("grows");
	});

	await test.step("full view", async () => {
		await page.getByRole("tab", { name: "Overview" }).click();
		await card(page, "demand")
			.getByRole("button", { name: "Full view" })
			.click();

		const full = page.getByRole("region", {
			name: "Loads · Demand over time",
		});
		await expect(full).toBeVisible();
		await expect(
			full.getByRole("img", { name: "Demand over time" }),
		).toBeVisible();
		await full.getByRole("button", { name: "Done" }).click();
		await expect(full).toBeHidden();
	});

	await test.step("an earlier version", async () => {
		await page.goto(
			`/projects/${project}/networks/${network}/versions/${unsolved}/visualisation`,
		);

		await expect(
			page.getByRole("region", { name: "Run summary" }),
		).toBeHidden();
		await expect(page.getByRole("tab", { name: "Results" })).toBeHidden();
		await card(page, "demand").scrollIntoViewIfNeeded();
		await expect(plot(page, "demand", "Demand over time")).toBeVisible();
		await card(page, "input-investment-cost").scrollIntoViewIfNeeded();
		await expect(
			plot(page, "input-investment-cost", "Planned investment cost by carrier"),
		).toBeVisible();
	});
});
