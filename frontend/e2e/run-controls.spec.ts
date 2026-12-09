import { expect, test } from "@playwright/test";

test("a running solve shows its elapsed time and Cancel solve, then Succeeded and Solve once it lands", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `runs-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: project } });
	const created = await request.post(`/api/projects/${project}/networks`, {
		data: { name: "zonal", framework: "PyPSA" },
	});
	const { version_id } = await created.json();
	const run = {
		id: "run-1",
		submitted_at: new Date(Date.now() - 125_000).toISOString(),
		started_at: new Date(Date.now() - 121_000).toISOString(),
		network: { project, name: "zonal", version_id },
		warnings: [],
	};
	// The backend cannot hold a run running on demand, so the runs list is answered here.
	let status = "running";
	await page.route("**/api/runs?*", (route) =>
		route.fulfill({
			json: { items: [{ ...run, status }], total: 1, limit: 1, offset: 0 },
		}),
	);
	const row = page.getByRole("main");
	await page.goto(`/projects/${project}/networks/zonal`);
	await expect(
		row.getByRole("link", { name: /^Running · 2m \d+s$/ }),
	).toBeVisible();
	await row.getByRole("button", { name: "Cancel solve" }).click();
	const dialog = page.getByRole("dialog", { name: "Cancel solve" });
	await expect(dialog.getByText("zonal · v1")).toBeVisible();
	await dialog.getByRole("button", { name: "Keep solving" }).click();
	await expect(dialog).toBeHidden();

	// Act
	status = "succeeded";

	// Assert
	await expect(
		row.getByRole("button", { name: "Succeeded", exact: true }),
	).toBeVisible({
		timeout: 10_000,
	});
	await expect(row.getByRole("button", { name: "Solve" })).toBeVisible();
	await expect(row.getByRole("button", { name: "Cancel solve" })).toBeHidden();
});

test("Solve asks which version it solves, then starts a run that the row shows", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `solve-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: project } });
	await request.post(`/api/projects/${project}/networks`, {
		data: { name: "zonal", framework: "PyPSA" },
	});
	const row = page.getByRole("main");
	await page.goto(`/projects/${project}/networks/zonal`);
	await row.getByRole("button", { name: "Solve" }).click();
	const dialog = page.getByRole("dialog", { name: "Solve zonal?" });
	await expect(
		dialog.getByText("This solves v1, the current version of zonal."),
	).toBeVisible();

	// Act
	await dialog.getByRole("button", { name: "Solve", exact: true }).click();

	// Assert
	await expect(dialog).toBeHidden();
	await expect(
		row
			.getByRole("link", { name: /^(Queued|Running)/ })
			.or(row.getByRole("button", { name: /^(Succeeded|Failed|Cancelled)/ })),
	).toBeVisible();
});

test("Solve keeps a long network name inside its dialog", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `solve-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const name = "south_east_asia_power_pool_2050_high_renewables_sensitivity";
	await request.post("/api/projects", { data: { name: project } });
	await request.post(`/api/projects/${project}/networks`, {
		data: { name, framework: "PyPSA" },
	});
	await page.goto(`/projects/${project}/networks/${name}`);

	// Act
	await page.getByRole("main").getByRole("button", { name: "Solve" }).click();

	// Assert
	const dialog = page.getByRole("dialog", { name: `Solve ${name}?` });
	await expect(
		dialog.getByText(`This solves v1, the current version of ${name}.`),
	).toBeVisible();
	const { scrollWidth, clientWidth } = await dialog.evaluate((element) => ({
		scrollWidth: element.scrollWidth,
		clientWidth: element.clientWidth,
	}));
	expect(scrollWidth).toBe(clientWidth);
});
