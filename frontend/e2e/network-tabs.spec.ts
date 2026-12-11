import {
	type APIRequestContext,
	expect,
	type Page,
	test,
} from "@playwright/test";

async function networkWithTwoVersions(request: APIRequestContext) {
	const project = `tabs-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	await request.post("/api/projects", { data: { name: project } });
	const created = await request.post(`/api/projects/${project}/networks`, {
		data: { name: "zonal", framework: "PyPSA" },
	});
	const { version_id: first } = await created.json();
	const updated = await request.patch(
		`/api/projects/${project}/networks/zonal`,
		{ data: { description: "Second version" } },
	);
	const { version_id: current } = await updated.json();
	return { base: `/projects/${project}/networks/zonal`, first, current };
}

function tabs(page: Page) {
	return page.getByRole("navigation", { name: "Network" });
}

test("a network's tabs move between placeholders, and versions keep them", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, first, current } = await networkWithTwoVersions(request);

	// Act
	await page.goto(`${base}/map`);

	// Assert
	await expect(
		page.getByRole("region", { name: "Component table" }),
	).toBeVisible();
	await expect(tabs(page).getByRole("link", { name: "Map" })).toHaveAttribute(
		"aria-current",
		"page",
	);

	await tabs(page).getByRole("link", { name: "History" }).click();
	await expect(page).toHaveURL((url) => url.pathname === `${base}/versions`);
	await expect(page.getByRole("heading", { name: "History" })).toBeVisible();

	await page.goto(`${base}/versions/${first}/map`);
	await expect(
		page.getByRole("region", { name: "Component table" }),
	).toBeVisible();
	await tabs(page).getByRole("link", { name: "Components" }).click();
	// A prefix, because Components redirects to the network's first type, so an exact URL
	// passes only while it catches the address before the redirect replaces it.
	await expect(page).toHaveURL((url) =>
		url.pathname.startsWith(`${base}/versions/${first}/components`),
	);

	await page.goto(`${base}/versions/${current}/map`);
	await expect(page).toHaveURL(`${base}/map`);

	await page.goto(`${base}/versions/no-such-version/map`);
	await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
	await expect(page.getByRole("banner")).toBeVisible();
});

test("clicking the Overview's map preview opens the Map tab", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithTwoVersions(request);
	await request.post(`/api/${base.slice(1)}/components:batch`, {
		data: {
			operations: [
				{ op: "create", type: "buses", name: "north", body: { x: 10, y: 54 } },
				{ op: "create", type: "buses", name: "south", body: { x: 11, y: 48 } },
			],
			title: "Buses",
		},
	});
	await page.goto(base);

	// Act
	await page.getByRole("link", { name: "Open the map" }).click();

	// Assert
	await expect(page).toHaveURL((url) => url.pathname === `${base}/map`);
	await expect(tabs(page).getByRole("link", { name: "Map" })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

for (const [reducedMotion, plays] of [
	["no-preference", true],
	["reduce", false],
] as const) {
	test(`hovering Overview ${plays ? "swings" : "keeps still"} the gauge's needle under ${reducedMotion} motion`, async ({
		page,
		request,
	}) => {
		// Arrange
		await page.emulateMedia({ reducedMotion });
		const { base } = await networkWithTwoVersions(request);
		await page.goto(`${base}/map`);
		const overview = tabs(page).getByRole("link", { name: "Overview" });

		// Act
		await overview.hover();

		// Assert
		const running = await overview
			.locator(".icon-needle")
			.evaluate((needle) => needle.getAnimations().length);
		expect(running > 0).toBe(plays);
	});
}
