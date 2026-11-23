import type { Browser, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { cell, componentsUrl, editCell } from "./support/grid";
import { iberia, uniqueName } from "./support/seed";
import type { ConductorServer } from "./support/server";
import { expectScreen } from "./support/visual";

function draftBar(page: Page) {
	return page.getByRole("region", { name: "Draft" });
}

async function saveDraft(page: Page) {
	await draftBar(page).getByRole("button", { name: "Save version…" }).click();
	const dialog = page.getByRole("dialog", { name: "Save a new version" });
	await dialog.getByRole("button", { name: "Save version" }).click();
	await expect(dialog).toBeHidden();
}

// Two people on one server: each context is a browser of its own, with its own draft.
async function saveTheirs(
	browser: Browser,
	server: ConductorServer,
	url: string,
) {
	const theirs = await browser.newContext({
		baseURL: server.url,
		viewport: { width: 1440, height: 860 },
	});
	const page = await theirs.newPage();
	await page.goto(url);
	await editCell(page, "es-gas", "p_nom", "28000");
	await saveDraft(page);
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("28,000");
	await theirs.close();
}

async function draftMine(page: Page, url: string) {
	await page.goto(url);
	await editCell(page, "es-gas", "p_nom", "27000");
	await editCell(page, "pt-gas", "p_nom", "1500");
	await expect(draftBar(page)).toContainText("2 unsaved changes");
}

async function saveStale(page: Page) {
	await draftBar(page).getByRole("button", { name: "Save version…" }).click();
	await page
		.getByRole("dialog", { name: "Save a new version" })
		.getByRole("button", { name: "Save version" })
		.click();
	return page.getByRole("dialog", { name: "Re-apply your changes on v4" });
}

test.describe("a draft another person's save made stale", () => {
	test.use({ isolatedServer: true });

	test("flags the field both changed, carries the other over, and Keep mine saves on the new version @visual", async ({
		page,
		request,
		browser,
		server,
	}) => {
		// Arrange
		await iberia(request, { project: "Iberia", network: "Iberia 2030" });
		const url = componentsUrl("Iberia", "Iberia 2030", "generators");
		await draftMine(page, url);
		await saveTheirs(browser, server, url);

		// Act
		const dialog = await saveStale(page);

		// Assert
		await expect(dialog).toContainText(
			"was saved after you started. 1 change carries over, and 1 needs you.",
		);
		const mine = dialog.getByRole("listitem", {
			name: "update Generator es-gas",
		});
		await expect(mine).toContainText(/p_nom: v4 has\s*28,000/);
		await expect(mine).toContainText(/you set\s*27,000\s*from 26,000/);
		await expect(
			dialog.getByRole("listitem", { name: "update Generator pt-gas" }),
		).toContainText("carries over");
		await expect(
			dialog.getByRole("button", { name: "Save version… (1 to resolve)" }),
		).toBeDisabled();
		await expectScreen(page, "rebase");

		// Act
		await mine.getByRole("button", { name: "Keep mine (27,000)" }).click();
		await dialog.getByRole("button", { name: "Save version…" }).click();
		const save = page.getByRole("dialog", { name: "Save a new version" });
		await save.getByRole("button", { name: "Save version" }).click();

		// Assert
		await expect(page.getByText("Saved v5.")).toBeVisible();
		await expect(draftBar(page)).toBeHidden();
		await expect(cell(page, "es-gas", "p_nom")).toHaveText("27,000");
		await expect(cell(page, "pt-gas", "p_nom")).toHaveText("1,500");
	});
});

test("Take theirs keeps the other person's value and still saves the field nobody else changed", async ({
	page,
	request,
	browser,
	server,
}, testInfo) => {
	// Arrange
	const { project, network } = await iberia(request, {
		project: uniqueName(testInfo, "Iberia"),
		network: "Iberia 2030",
	});
	const url = componentsUrl(project, network, "generators");
	await draftMine(page, url);
	await saveTheirs(browser, server, url);
	await saveStale(page);
	await page
		.getByRole("dialog", { name: "Re-apply your changes on v4" })
		.getByRole("button", { name: "Keep editing" })
		.click();
	const bar = draftBar(page);
	await expect(bar).toContainText("changed to v4 while you edited");
	await expect(bar).toContainText("Your 2 changes were drafted on v3.");
	await bar.getByRole("button", { name: "Re-apply on v4…" }).click();
	const dialog = page.getByRole("dialog", {
		name: "Re-apply your changes on v4",
	});

	// Act
	await dialog
		.getByRole("listitem", { name: "update Generator es-gas" })
		.getByRole("button", { name: "Take theirs (28,000)" })
		.click();
	await dialog.getByRole("button", { name: "Save version…" }).click();
	await page
		.getByRole("dialog", { name: "Save a new version" })
		.getByRole("button", { name: "Save version" })
		.click();

	// Assert
	await expect(page.getByText("Saved v5.")).toBeVisible();
	await expect(draftBar(page)).toBeHidden();
	await expect(cell(page, "es-gas", "p_nom")).toHaveText("28,000");
	await expect(cell(page, "pt-gas", "p_nom")).toHaveText("1,500");
});
