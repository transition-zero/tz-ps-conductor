import { expect, type Locator, type Page } from "@playwright/test";

export interface ComponentSpec {
	type: string;
	name: string;
	// By attribute key, which the sheet prints beside each label.
	fields?: Record<string, string>;
	// By label.
	references?: Record<string, string>;
	// By attribute key.
	checked?: string[];
}

export async function newProject(page: Page, name: string) {
	await page.goto("/projects");
	await page
		.getByRole("banner")
		.getByRole("button", { name: "New project" })
		.click();
	const dialog = page.getByRole("dialog", { name: "New project" });
	await dialog.getByLabel("Name").fill(name);
	await dialog.getByLabel("Name").press("Enter");
	await expect(
		page.getByRole("main").getByRole("heading", { name, level: 1 }),
	).toBeVisible();
}

export interface AxisSpec {
	/** `YYYY-MM-DDTHH:MM` for an hourly step, `YYYY-MM-DD` for a daily one. */
	start: string;
	step: "Hourly" | "Daily";
	length: string;
	lengthUnit: "hours" | "days" | "years";
}

/** Fills the Define form of a dialog that holds a Time axis group. */
export async function defineAxis(dialog: Locator, axis: AxisSpec) {
	const group = dialog.getByRole("group", { name: "Time axis" });
	await group.getByRole("tab", { name: "Define" }).click();
	await group.getByRole("combobox", { name: "Step" }).click();
	await dialog
		.page()
		.getByRole("option", { name: axis.step, exact: true })
		.click();
	await group.getByLabel("Starts").fill(axis.start);
	await group.getByLabel("Length", { exact: true }).fill(axis.length);
	await group.getByRole("combobox", { name: "Length unit" }).click();
	await dialog
		.page()
		.getByRole("option", {
			name:
				axis.length === "1" ? axis.lengthUnit.slice(0, -1) : axis.lengthUnit,
			exact: true,
		})
		.click();
}

export async function newNetwork(page: Page, name: string, axis?: AxisSpec) {
	await page
		.getByRole("banner")
		.getByRole("button", { name: "New network" })
		.click();
	const dialog = page.getByRole("dialog", { name: "New network" });
	await dialog.getByLabel("Name").fill(name);
	if (axis !== undefined) {
		await defineAxis(dialog, axis);
	}
	await dialog.getByRole("button", { name: "Create network" }).click();
	await expect(
		page.getByRole("main").getByRole("heading", { name, level: 1 }),
	).toBeVisible();
}

async function pick(page: Page, sheet: Locator, field: string, name: string) {
	await sheet.getByRole("combobox", { name: field, exact: true }).click();
	await page
		.getByRole("combobox", { name: `Find a name for ${field}` })
		.fill(name);
	const listed = page.getByRole("option", { name, exact: true });
	await ((await listed.count()) > 0
		? listed
		: page.getByRole("option", { name: `Use “${name}”` })
	).click();
	await expect(
		sheet.getByRole("combobox", { name: field, exact: true }),
	).toHaveText(new RegExp(name));
}

// The control in the sheet row that prints attribute `key` beside its label.
export function sheetInput(
	scope: Locator,
	key: string,
	role: "textbox" | "checkbox" = "textbox",
) {
	return scope
		.locator('[data-slot="field"]')
		.filter({ has: scope.page().getByText(key, { exact: true }) })
		.getByRole(role);
}

async function field(sheet: Locator, key: string) {
	const box = sheetInput(sheet, key);
	const all = sheet.getByRole("button", { name: /^Show all \d+ fields$/ });
	if ((await box.count()) === 0 && (await all.count()) > 0) {
		await all.click();
	}
	return box;
}

export async function openNetworkPage(page: Page, network: string) {
	const heading = page
		.getByRole("main")
		.getByRole("heading", { name: network, level: 1 });
	if (!(await heading.isVisible())) {
		await page
			.getByRole("navigation", { name: "breadcrumb" })
			.getByRole("link", { name: network, exact: true })
			.click();
	}
	await expect(heading).toBeVisible();
}

export async function addComponent(
	page: Page,
	network: string,
	spec: ComponentSpec,
) {
	const main = page.getByRole("main");
	await openNetworkPage(page, network);
	await main.getByRole("button", { name: "Add component" }).click();
	await page.getByRole("menuitem", { name: spec.type, exact: true }).click();
	const sheet = page.getByRole("dialog", { name: /^Add / });
	await sheet
		.getByRole("textbox", { name: "Name", exact: true })
		.fill(spec.name);
	for (const [label, name] of Object.entries(spec.references ?? {})) {
		await pick(page, sheet, label, name);
	}
	for (const [key, value] of Object.entries(spec.fields ?? {})) {
		await (await field(sheet, key)).fill(value);
	}
	for (const key of spec.checked ?? []) {
		await sheetInput(sheet, key, "checkbox").check();
	}
	await sheet.getByRole("button", { name: "Add to draft" }).click();
	await expect(sheet).toBeHidden();
}

export async function saveVersion(page: Page, title: string) {
	await page
		.getByRole("region", { name: "Draft" })
		.getByRole("button", { name: "Save version…" })
		.click();
	const dialog = page.getByRole("dialog", { name: "Save a new version" });
	await dialog.getByRole("textbox", { name: "Title" }).fill(title);
	await dialog.getByRole("button", { name: "Save version" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole("region", { name: "Draft" })).toBeHidden();
}

// Ends on the run page, whose cards link to the solved components.
export async function runToResults(
	page: Page,
	network: string,
	timeout: number,
) {
	const header = page.getByRole("banner");
	await openNetworkPage(page, network);
	await header.getByRole("button", { name: "Run…" }).click();
	await page
		.getByRole("alertdialog", { name: `Run ${network}?` })
		.getByRole("button", { name: "Run", exact: true })
		.click();
	await page.getByRole("link", { name: /^(Queued|Running)/ }).click();
	await expect(header.getByText(/^(Succeeded|Failed)/).first()).toBeVisible({
		timeout,
	});
	await expect(header.getByText(/^Succeeded/).first()).toBeVisible();
}

export function numberIn(text: string): number {
	const found = text.replace(/,/g, "").match(/-?\d+(\.\d+)?(e[+-]?\d+)?/i);
	if (found === null) {
		throw new Error(`No number in ${JSON.stringify(text)}`);
	}
	return Number(found[0]);
}
