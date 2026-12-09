import {
	type APIRequestContext,
	expect,
	type Page,
	test,
} from "@playwright/test";

const PROJECT = "GB zonal";

async function network(request: APIRequestContext, name: string) {
	const project = `${PROJECT} ${Math.random().toString(36).slice(2, 6)}`;
	const at = encodeURIComponent(project);
	expect(
		(await request.post("/api/projects", { data: { name: project } })).ok(),
	).toBe(true);
	const created = await request.post(`/api/projects/${at}/networks`, {
		data: { name, framework: "PyPSA" },
	});
	expect(created.ok()).toBe(true);
	const seeded = await request.post(
		`/api/projects/${at}/networks/${encodeURIComponent(name)}/components:batch`,
		{
			data: {
				operations: [
					{
						op: "create",
						type: "buses",
						name: "North",
						body: { x: -1, y: 53 },
					},
				],
				title: "Seed",
			},
		},
	);
	expect(seeded.ok()).toBe(true);
	return {
		project,
		path: `/projects/${at}/networks/${encodeURIComponent(name)}`,
	};
}

function bar(page: Page) {
	return page.getByRole("banner");
}

function palette(page: Page) {
	return page.getByRole("dialog", { name: "Command palette" });
}

test("⌘K from a text field on a network's Map tab opens the palette, Esc returns to the field, and Enter on another project's network opens its Overview", async ({
	page,
	request,
}) => {
	// Arrange
	const { path } = await network(request, "High wind 2030");
	const token = Math.random().toString(36).slice(2, 8);
	const other = await network(request, `Offshore ${token}`);
	await page.goto(`${path}/map`);
	await page.getByRole("button", { name: "Split" }).click();
	await page.getByRole("button", { name: /^Columns/ }).click();
	const field = page.getByRole("searchbox", { name: "Search columns" });
	await field.fill("v_n");

	// Act
	await page.keyboard.press("ControlOrMeta+k");

	// Assert
	await expect(
		palette(page).getByRole("combobox", { name: "Search" }),
	).toBeFocused();

	// Act
	await page.keyboard.press("Escape");

	// Assert
	await expect(palette(page)).toBeHidden();
	await expect(field).toBeFocused();
	await expect(field).toHaveValue("v_n");
	await expect(page).toHaveURL(/\/map$/);

	// Act
	await page.keyboard.press("ControlOrMeta+k");
	await expect(palette(page)).toBeVisible();
	await page.keyboard.press("Escape");
	await page.keyboard.press("ControlOrMeta+k");

	// Assert
	await expect(
		palette(page).getByRole("combobox", { name: "Search" }),
	).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(palette(page)).toBeHidden();

	// Act
	await page.keyboard.press("ControlOrMeta+k");
	await palette(page).getByRole("combobox", { name: "Search" }).fill(token);
	const found = palette(page)
		.getByRole("group", { name: "Other projects" })
		.getByRole("option", { name: new RegExp(`Offshore ${token}`) });
	await expect(found).toHaveAttribute("aria-selected", "true");
	await page.keyboard.press("Enter");

	// Assert
	await expect(palette(page)).toBeHidden();
	await expect(page).toHaveURL(new RegExp(`${other.path}$`));
});

test("clicking a component found from ⌘K opens its type's table with its name cell keeping focus after the palette closes", async ({
	page,
	request,
}) => {
	// Arrange
	const { path } = await network(request, "High wind 2030");
	// On the table already, the grid focuses the cell before the palette finishes closing.
	await page.goto(`${path}/components/buses`);
	await expect(page.getByRole("grid")).toBeVisible();
	await bar(page).getByRole("button", { name: "Search" }).click();
	await palette(page).getByRole("combobox", { name: "Search" }).fill("North");

	// Act
	await palette(page)
		.getByRole("group", { name: "Components" })
		.getByRole("option", { name: /North/ })
		.click();

	// Assert
	await expect(palette(page)).toBeHidden();
	await expect(page).toHaveURL(/\/components\/buses$/);
	const focused = page.locator(":focus");
	await expect(focused).toHaveAttribute("col-id", "name");
	await expect(focused).toContainText("North");
});

test("the networks opened last show under Recent, newest first, and one deleted elsewhere drops out on the next open", async ({
	page,
	request,
}) => {
	// Arrange
	const first = await network(request, "Recent first");
	const second = await network(request, "Recent second");
	await page.goto(first.path);
	await expect(bar(page).getByText("Recent first")).toBeVisible();
	await page.goto(second.path);
	await expect(bar(page).getByText("Recent second")).toBeVisible();
	await page.goto("/");
	await expect(bar(page).getByRole("button", { name: "Search" })).toBeVisible();

	// Act
	await page.keyboard.press("ControlOrMeta+k");

	// Assert
	const recent = palette(page).getByRole("group", { name: "Recent" });
	await expect(recent.getByRole("option")).toHaveText([
		new RegExp(`^Recent second.*${second.project}$`),
		new RegExp(`^Recent first.*${first.project}$`),
	]);

	// Arrange
	await page.keyboard.press("Escape");
	await expect(palette(page)).toBeHidden();
	expect((await request.delete(`/api${first.path}`)).ok()).toBe(true);

	// Act
	await page.keyboard.press("ControlOrMeta+k");

	// Assert
	await expect(recent.getByRole("option")).toHaveText([
		new RegExp(`^Recent second.*${second.project}$`),
	]);
});

for (const move of ["ArrowDown", "hover"] as const) {
	test(`while the network search is held, ${move} selects a found project and Enter opens it`, async ({
		page,
		request,
	}) => {
		// Arrange
		const { project } = await network(request, "High wind 2030");
		await page.route(/\/api\/networks\?.*search=/, () => {});
		await page.goto("/");
		await expect(
			bar(page).getByRole("button", { name: "Search" }),
		).toBeVisible();
		await page.keyboard.press("ControlOrMeta+k");
		await palette(page).getByRole("combobox", { name: "Search" }).fill(project);
		const row = palette(page)
			.getByRole("group", { name: "Projects" })
			.getByRole("option", { name: project });
		await expect(row).toBeVisible();
		await expect(row).toHaveAttribute("aria-selected", "false");

		// Act
		if (move === "hover") await row.hover();
		else await page.keyboard.press("ArrowDown");

		// Assert
		await expect(row).toHaveAttribute("aria-selected", "true");

		// Act
		await page.keyboard.press("Enter");

		// Assert
		await expect(page).toHaveURL(
			new RegExp(`/projects/${encodeURIComponent(project)}$`),
		);
	});
}

for (const [width, size, hint, label] of [
	[1440, 200, true, true],
	[600, 140, false, true],
	[440, 32, false, false],
] as const) {
	test(`at ${width} px the Search pill is ${size} px wide, ${label ? (hint ? "with its ⌘K hint" : "with no hint") : "an icon"}, and opens the palette`, async ({
		page,
		request,
	}) => {
		// Arrange
		await page.setViewportSize({ width, height: 900 });
		const { path } = await network(request, "High wind 2030");
		await page.goto(path);
		const pill = bar(page).getByRole("button", { name: "Search" });

		// Assert
		await expect(pill).toBeVisible();
		expect((await pill.boundingBox())?.width).toBe(size);
		await expect(pill.locator("xpath=following-sibling::kbd")).toBeVisible({
			visible: hint,
		});
		await expect(pill.getByText("Search", { exact: true })).toBeVisible({
			visible: label,
		});

		// Act
		await pill.click();

		// Assert
		await expect(
			palette(page).getByRole("combobox", { name: "Search" }),
		).toBeFocused();
	});
}
