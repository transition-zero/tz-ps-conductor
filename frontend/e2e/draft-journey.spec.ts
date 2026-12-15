import {
	type APIRequestContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

const create = (
	type: string,
	name: string,
	body: Record<string, unknown> = {},
) => ({ op: "create", type, name, body });

async function networkWithTwoBuses(request: APIRequestContext) {
	const project = `journey-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const posted = async (path: string, data: object) => {
		const response = await request.post(path, { data });
		await expect(response).toBeOK();
		return response;
	};
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: "zonal",
		framework: "PyPSA",
	});
	const seeded = await posted(
		`/api/projects/${project}/networks/zonal/components:batch`,
		{
			title: "Seed",
			operations: [
				create("buses", "North", { x: 10, y: 54 }),
				create("buses", "South", { x: 11, y: 48 }),
			],
		},
	);
	const { version_id: seed } = await seeded.json();
	return {
		network: `/projects/${project}/networks/zonal`,
		seed: seed as string,
	};
}

const tabs = (page: Page) => page.getByRole("navigation", { name: "Network" });

async function openAddPanel(page: Page, types: string) {
	await page.getByRole("button", { name: `More ways to add ${types}` }).click();
	await page.getByRole("menuitem", { name: "Add in a panel…" }).click();
	return page.getByRole("form", { name: `Add ${types}` });
}

// The panel closes once the draft write lands; a tab change before then asks to
// discard the input.
async function addToDraft(panel: Locator) {
	await panel.getByRole("button", { name: "Add to draft" }).click();
	await expect(panel).toBeHidden();
}

async function draftBus(page: Page, name: string, x: string, y: string) {
	const panel = await openAddPanel(page, "buses");
	await panel.getByRole("textbox", { name: "Name" }).fill(name);
	await panel.getByRole("textbox", { name: "x", exact: true }).fill(x);
	await panel.getByRole("textbox", { name: "y", exact: true }).fill(y);
	await addToDraft(panel);
}

async function draftLine(
	page: Page,
	name: string,
	from: string,
	to: string,
	rating: string,
) {
	const panel = await openAddPanel(page, "lines");
	await panel.getByRole("textbox", { name: "Name" }).fill(name);
	await panel.getByRole("combobox", { name: "bus0", exact: true }).fill(from);
	await page.getByRole("option", { name: from, exact: true }).click();
	await panel.getByRole("combobox", { name: "bus1", exact: true }).fill(to);
	await page.getByRole("option", { name: to, exact: true }).click();
	await panel.getByRole("textbox", { name: "s_nom", exact: true }).fill(rating);
	await addToDraft(panel);
}

// The Legend names a draft mark only for a type the canvas draws, so with one type
// hidden it shows that the other type's mark reached the drawing.
async function expectDraftMarkDrawn(page: Page, shown: "Buses" | "Lines") {
	const hidden = shown === "Buses" ? "Lines" : "Buses";
	await page.getByRole("button", { name: "Show on map" }).click();
	const popover = page.getByRole("dialog", { name: "Show on the map" });
	await popover.getByRole("checkbox", { name: shown }).check();
	await popover.getByRole("checkbox", { name: hidden }).uncheck();
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "Legend" }).click();
	const legend = page.getByRole("dialog", { name: "Legend" });
	await expect(
		legend.getByRole("heading", { name: "Your draft" }),
	).toBeVisible();
	await expect(
		legend.getByRole("listitem", { name: "Added or changed in your draft" }),
	).toBeVisible();
	await page.keyboard.press("Escape");
}

async function expectDraftComparison(compare: Locator) {
	await expect(compare.getByText(/^Compare Draft with v\d+$/)).toBeVisible();
	await expect(
		compare.getByRole("link", { name: "Open zonal Draft" }),
	).toBeVisible();
	await expect(
		compare.getByRole("button", { name: "1 component added" }),
	).toHaveCount(2);
	for (const [token, type, name] of [
		["buses", "Buses", "East"],
		["lines", "Lines", "North-East"],
	] as const) {
		const group = compare.locator(`[data-type="${token}"]`);
		await expect(
			group.getByRole("heading", { name: type, level: 3 }),
		).toBeVisible();
		await group.getByRole("button", { name: "1 component added" }).click();
		await expect(
			group
				.getByRole("table", { name: `${type} · Components added` })
				.getByRole("rowheader", { name, exact: true }),
		).toBeVisible();
	}
}

test("a bus and a line drafted in Components show on the Map, and History compares the draft with the version it was made from, and a reload keeps the pick", async ({
	page,
	request,
}) => {
	// Arrange
	const { network, seed } = await networkWithTwoBuses(request);
	await page.goto(`${network}/components/buses`);
	await draftBus(page, "East", "14", "52");
	await page.getByRole("link", { name: /^Lines/ }).click();
	await draftLine(page, "North-East", "North", "East", "200");

	// Act
	await tabs(page).getByRole("link", { name: "Map" }).click();
	await page.getByRole("button", { name: "Split" }).click();

	// Assert
	const table = page.getByRole("region", { name: "Component table" });
	await expect(table.getByRole("button", { name: /^Buses/ })).toHaveText(
		/^Buses\s*3$/,
	);
	await expect(table.getByRole("button", { name: /^Lines/ })).toHaveText(
		/^Lines\s*1$/,
	);
	await expect(
		table.getByRole("row", { name: /^East Added in your draft/ }),
	).toBeVisible();
	await table.getByRole("button", { name: /^Lines/ }).click();
	await expect(
		table.getByRole("row", { name: /^North-East Added in your draft/ }),
	).toBeVisible();
	await expectDraftMarkDrawn(page, "Buses");
	await expectDraftMarkDrawn(page, "Lines");

	// Act
	await tabs(page).getByRole("link", { name: "History" }).click();
	await page
		.getByRole("button", {
			name: "Draft, 2 unsaved changes, on v2",
			exact: true,
		})
		.click();

	// Assert
	const compare = page.getByRole("region", { name: "Compare versions" });
	await expect(page).toHaveURL(
		(url) =>
			url.searchParams.get("from") === seed &&
			url.searchParams.get("to") === "~draft",
	);
	await expectDraftComparison(compare);

	// Act
	await page.reload();

	// Assert
	await expectDraftComparison(compare);
});
