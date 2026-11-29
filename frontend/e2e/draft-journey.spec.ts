import {
	type APIRequestContext,
	expect,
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
	const posted = async (path: string, data: object) =>
		expect(await request.post(path, { data })).toBeOK();
	await posted("/api/projects", { name: project });
	await posted(`/api/projects/${project}/networks`, {
		name: "zonal",
		framework: "PyPSA",
	});
	await posted(`/api/projects/${project}/networks/zonal/components:batch`, {
		title: "Seed",
		operations: [
			create("buses", "North", { x: 10, y: 54 }),
			create("buses", "South", { x: 11, y: 48 }),
		],
	});
	return `/projects/${project}/networks/zonal`;
}

const tabs = (page: Page) => page.getByRole("navigation", { name: "Network" });

async function openAddPanel(page: Page, types: string) {
	await page.getByRole("button", { name: `More ways to add ${types}` }).click();
	await page.getByRole("menuitem", { name: "Add in a panel…" }).click();
	return page.getByRole("form", { name: `Add ${types}` });
}

async function draftBus(page: Page, name: string, x: string, y: string) {
	const panel = await openAddPanel(page, "buses");
	await panel.getByRole("textbox", { name: "Name" }).fill(name);
	await panel.getByRole("textbox", { name: "Longitude" }).fill(x);
	await panel.getByRole("textbox", { name: "Latitude" }).fill(y);
	await panel.getByRole("button", { name: "Add to draft" }).click();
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
	await panel.getByRole("combobox", { name: "From bus" }).fill(from);
	await page.getByRole("option", { name: from, exact: true }).click();
	await panel.getByRole("combobox", { name: "To bus" }).fill(to);
	await page.getByRole("option", { name: to, exact: true }).click();
	await panel.getByRole("textbox", { name: "Thermal rating" }).fill(rating);
	await panel.getByRole("button", { name: "Add to draft" }).click();
}

test("a bus and a line drafted in Components show on the Map, and History compares the draft with the version it was made from", async ({
	page,
	request,
}) => {
	// Arrange
	const network = await networkWithTwoBuses(request);
	await page.goto(`${network}/components/buses`);
	await draftBus(page, "East", "14", "52");
	await tabs(page).getByRole("link", { name: "Components" }).click();
	await page.getByRole("link", { name: /^Lines/ }).click();
	await draftLine(page, "North-East", "North", "East", "200");

	// Act
	await tabs(page).getByRole("link", { name: "Map" }).click();

	// Assert
	const table = page.getByRole("region", { name: "Component table" });
	await page.getByRole("button", { name: "Split" }).click();
	await expect(table.getByRole("button", { name: /^Buses/ })).toHaveText(
		/Buses\s*3/,
	);
	await expect(table.getByRole("button", { name: /^Lines/ })).toHaveText(
		/Lines\s*1/,
	);
	await expect(
		table.getByRole("row", { name: /^East Added in your draft/ }),
	).toBeVisible();
	await page.getByRole("button", { name: "Legend" }).click();
	const legend = page.getByRole("dialog", { name: "Legend" });
	await expect(
		legend.getByRole("heading", { name: "Your draft" }),
	).toBeVisible();
	await expect(
		legend.getByRole("listitem", { name: "Added or changed in your draft" }),
	).toBeVisible();
	await page.keyboard.press("Escape");

	// Act
	await tabs(page).getByRole("link", { name: "History" }).click();
	await page
		.getByRole("button", { name: /^Draft, 2 unsaved changes, on v/ })
		.click();

	// Assert
	const compare = page.getByRole("region", { name: "Compare versions" });
	await expect(compare.getByText("Compare · Draft")).toBeVisible();
	await expect(
		compare.getByRole("link", { name: "Open zonal Draft" }),
	).toBeVisible();
	await expect(page).toHaveURL(/[?&]to=(~|%7E)draft(&|$)/);
	for (const heading of ["Buses", "Lines"]) {
		await expect(
			compare.getByRole("heading", { name: heading, level: 3 }),
		).toBeVisible();
	}
	await expect(
		compare.getByRole("button", { name: "1 component added" }),
	).toHaveCount(2);

	// Act
	await page.reload();

	// Assert
	await expect(compare.getByText("Compare · Draft")).toBeVisible();
});
