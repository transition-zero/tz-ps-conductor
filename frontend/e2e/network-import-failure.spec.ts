import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createProject, uniqueName } from "./support/seed";

// The network of `_build_numbers_for_buses` in
// `backend/tests/steps/network_file_uploads.py`, with twelve links rather than one:
// each holds a number for each bus, which the reader refuses, so the import answers 24
// problems and the list must scroll. Its builder is in this rung's PR description.
const REFUSED_FILE = resolve(
	import.meta.dirname,
	"support/numbers_for_buses.nc",
);

// A file that imports, with one refused optional value for each of twenty generators,
// so the summary lists twenty warnings. Its builder is in this rung's PR description.
const WARNED_FILE = resolve(import.meta.dirname, "support/values_left_out.nc");

// A list taller than its box scrolls inside it, and its viewport then takes a tab stop
// of its own, which is how a keyboard reaches the rest.
async function expectScrolls(viewport: Locator) {
	const scrolls = await viewport.evaluate(
		(element) => element.scrollHeight > element.clientHeight,
	);
	expect(scrolls).toBe(true);
	await expect(viewport).toHaveAttribute("tabindex", "0");
}

const projectUrl = (project: string) =>
	`/projects/${encodeURIComponent(project)}`;

// A drop on the window needs a DataTransfer the page built, so the bytes travel as
// base64 and the File is made in the browser.
async function dropFile(page: Page, name: string, bytes: Buffer) {
	const dropped = await page.evaluateHandle(
		([fileName, base64]) => {
			const binary = atob(base64 ?? "");
			const content = Uint8Array.from(binary, (letter) => letter.charCodeAt(0));
			const transfer = new DataTransfer();
			transfer.items.add(new File([content], fileName ?? ""));
			return transfer;
		},
		[name, bytes.toString("base64")],
	);
	await page.locator("body").dispatchEvent("drop", { dataTransfer: dropped });
}

async function openProject(page: Page, project: string) {
	await page.goto(projectUrl(project));
	await expect(
		page.getByRole("heading", { name: project, exact: true }),
	).toBeVisible();
}

test("a dropped file the reader cannot open says why in the server's own words", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Imports");
	await createProject(request, { name: project });
	await openProject(page, project);

	// Act
	await dropFile(page, "broken.nc", Buffer.from("This is not a network file."));

	// Assert
	await expect(page.getByText("Could not import broken.nc.")).toBeVisible({
		timeout: 30_000,
	});
	// Anchored at the start: a slug such as `not_pypsa`, or the reader library's own
	// first words, must never lead what the user reads.
	await expect(
		page.getByText(
			/^The server could not read this file as a file in this format\./,
		),
	).toBeVisible();
	await expect(page.getByText(/Then upload the file again\.$/)).toBeVisible();
	await expect(page.getByRole("button", { name: "Show details" })).toBeHidden();
});

test("a dropped file the reader refuses lists each place in the file behind Show details", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Imports");
	await createProject(request, { name: project });
	await openProject(page, project);

	// Act
	await dropFile(page, "numbers_for_buses.nc", readFileSync(REFUSED_FILE));
	await page
		.getByRole("button", { name: "Show details" })
		.click({ timeout: 30_000 });

	// Assert
	const detail = page.getByRole("dialog", {
		name: "Could not import numbers_for_buses.nc",
	});
	await expect(detail).toContainText(
		"Link 'l0' bus0: The value 5 is not valid, and the component cannot be built without it",
	);
	await expect(detail).toContainText(
		"Link 'l0' bus1: The value 100 is not valid, and the component cannot be built without it",
	);
	await expect(detail).toContainText("Correct the value in the file");
	await expect(
		detail.getByRole("button", { name: "Technical detail" }),
	).toBeHidden();

	// Assert
	// The list of 24 problems is taller than the box, so it scrolls inside it rather
	// than growing past it, and its viewport takes a tab stop of its own.
	await expectScrolls(detail.locator("[data-slot='scroll-area-viewport']"));
});

test("an import that left many values out scrolls its warnings inside the summary", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Imports");
	await createProject(request, { name: project });
	await openProject(page, project);

	// Act
	await dropFile(page, "values_left_out.nc", readFileSync(WARNED_FILE));
	await page.getByRole("button", { name: "Open" }).click({ timeout: 30_000 });

	// Assert
	const summary = page.getByRole("status", {
		name: "Imported values_left_out.nc",
	});
	await summary.waitFor({ timeout: 30_000 });
	await expect(summary).toContainText("20 warnings");
	await expectScrolls(summary.locator("[data-slot='scroll-area-viewport']"));
});
