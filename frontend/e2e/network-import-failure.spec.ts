import type { Page } from "@playwright/test";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { expect, test } from "./support/fixtures";
import { createProject, uniqueName } from "./support/seed";

const projectUrl = (project: string) =>
	`/projects/${encodeURIComponent(project)}`;

// A drop on the window needs a DataTransfer the page built, so the file is written in
// the browser rather than read from disk.
async function dropFile(page: Page, name: string, text: string) {
	const dropped = await page.evaluateHandle(
		([fileName, content]) => {
			const transfer = new DataTransfer();
			transfer.items.add(new File([content ?? ""], fileName ?? ""));
			return transfer;
		},
		[name, text],
	);
	await page.locator("body").dispatchEvent("drop", { dataTransfer: dropped });
}

test("a dropped file the reader cannot open says why in the server's own words", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Imports");
	await createProject(request, { name: project });
	await page.goto(projectUrl(project));
	await expect(
		page.getByRole("heading", { name: project, exact: true }),
	).toBeVisible();

	// Act
	await dropFile(page, "broken.nc", "This is not a network file.");

	// Assert
	await expect(page.getByText("Could not import broken.nc.")).toBeVisible({
		timeout: 30_000,
	});
	await expect(page.getByText(/upload it again\./)).toBeVisible();
	await expect(page.getByRole("button", { name: "Show details" })).toBeHidden();
});

test("a dropped file the reader refuses lists each place in the file behind Show details", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const project = uniqueName(testInfo, "Imports");
	await createProject(request, { name: project });
	// The reader locates a problem only in a file this journey cannot write, so the
	// import's own read answers one.
	await page.route("**/api/imports/*", async (route) => {
		const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
		const refused: NetworkImport = {
			id,
			status: "failed",
			project,
			name: "broken",
			framework: "PyPSA",
			format: "pypsa-netcdf",
			file_name: "broken.nc",
			submitted_at: "2026-11-25T09:00:00Z",
			started_at: "2026-11-25T09:00:01Z",
			finished_at: "2026-11-25T09:00:02Z",
			failure_reason: "invalid-network-values",
			error: "the file holds 1 problem: Generator 'gas 1' p_nom",
			problems: [
				{
					type: "attribute-refused",
					component_type: "Generator",
					name: "gas 1",
					attribute: "p_nom",
					message:
						"p_nom is 'a lot', which is not a number. Put a number in the file, then import it again.",
				},
			],
			warnings: [
				{
					type: "network-file-warning",
					component_type: "Carrier",
					name: null,
					attribute: null,
					message: "A row with no name was skipped.",
				},
			],
			dropped_warnings: 0,
		};
		await route.fulfill({ json: refused });
	});
	await page.goto(projectUrl(project));
	await expect(
		page.getByRole("heading", { name: project, exact: true }),
	).toBeVisible();

	// Act
	await dropFile(page, "broken.nc", "This is not a network file.");
	await page.getByRole("button", { name: "Show details" }).click();

	// Assert
	const detail = page.getByRole("dialog", {
		name: "Could not import broken.nc",
	});
	await expect(detail).toContainText(
		"Generator.gas 1.p_nom: p_nom is 'a lot', which is not a number. Put a number in the file, then import it again.",
	);
	await expect(detail.getByText("the file holds 1 problem")).toBeHidden();

	// Act
	await detail.getByRole("button", { name: "1 warning" }).click();

	// Assert
	await expect(detail).toContainText(
		"Carrier: A row with no name was skipped.",
	);
});
