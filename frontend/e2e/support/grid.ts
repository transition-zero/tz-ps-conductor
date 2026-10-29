import { expect, type Page } from "@playwright/test";

export const cell = (page: Page, row: string, column: string) =>
	page.getByRole("main").locator(`[row-id="${row}"] [col-id="${column}"]`);

// ag-grid renders only the columns in view, so a cell right of the viewport exists
// only once keyboard focus has walked the grid to it.
export async function revealCell(page: Page, row: string, column: string) {
	await cell(page, row, "name").click();
	await expect(async () => {
		await page.keyboard.press("ArrowRight");
		await expect(cell(page, row, column)).toBeVisible({ timeout: 200 });
	}).toPass();
	return cell(page, row, column);
}

export async function editCell(
	page: Page,
	row: string,
	column: string,
	text: string,
) {
	// Off-centre: a series-capable cell holds its Add series button there.
	await cell(page, row, column).dblclick({ position: { x: 8, y: 8 } });
	const editor = page.getByRole("dialog").getByRole("textbox");
	await editor.fill(text);
	await editor.press("Enter");
	await expect(editor).toBeHidden();
}

export const componentsUrl = (project: string, network: string, type: string) =>
	`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}/components/${type}`;
