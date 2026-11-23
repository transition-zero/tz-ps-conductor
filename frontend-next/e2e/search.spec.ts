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

test("⌘K on a network's Map tab opens the palette, and Enter on Projects goes there", async ({
	page,
	request,
}) => {
	// Arrange
	const { path } = await network(request, "High wind 2030");
	await page.goto(`${path}/map`);
	await expect(bar(page).getByRole("button", { name: "Search" })).toBeVisible();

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
	await expect(page).toHaveURL(/\/map$/);

	// Act
	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");

	// Assert
	await expect(page).toHaveURL(/\/projects$/);
	await expect(palette(page)).toBeHidden();
});

for (const [width, hint, label] of [
	[1440, true, true],
	[600, false, true],
	[440, false, false],
] as const) {
	test(`at ${width} px the Search pill ${label ? (hint ? "shows its ⌘K hint" : "has no hint") : "is an icon"} and opens the palette`, async ({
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
		await expect(pill.locator("kbd")).toBeVisible({ visible: hint });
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
