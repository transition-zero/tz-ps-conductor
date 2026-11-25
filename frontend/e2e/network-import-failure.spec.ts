import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createProject, uniqueName } from "./support/seed";

// The same network as `_build_numbers_for_buses` in
// `backend/tests/steps/network_file_uploads.py`: a Link whose buses are numbers, which
// the reader refuses at two places. Run that builder again to write it again.
const REFUSED_FILE = resolve(
	import.meta.dirname,
	"support/numbers_for_buses.nc",
);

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
		"Link 'l0' bus1: The value 6 is not valid, and the component cannot be built without it",
	);
	await expect(detail).toContainText("Correct the value in the file");
	await expect(
		detail.getByRole("button", { name: "Technical detail" }),
	).toBeHidden();
});
