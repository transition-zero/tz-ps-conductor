import { expect, test } from "@playwright/test";

test("View all opens every project, 48 a page, and a search narrows them to the first page of matches", async ({
	page,
	request,
}) => {
	// Arrange
	const prefix = `paged-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	for (let i = 1; i <= 50; i++) {
		const created = await request.post("/api/projects", {
			data: { name: `${prefix}-${i}` },
		});
		expect(created.status()).toBe(201);
	}
	await page.goto("/");

	// Act
	await page
		.getByRole("region", { name: "Projects" })
		.getByRole("link", { name: "View all" })
		.click();

	// Assert
	await expect(page).toHaveURL("/projects");
	const cards = page.getByRole("link", { name: /networks? · Updated/ });
	await expect(cards).toHaveCount(48);
	await expect(page.getByText(/^1–48 of \d+$/)).toBeVisible();

	await page.getByRole("link", { name: "Go to next page" }).click();
	await expect(page).toHaveURL("/projects?page=2");
	await expect(page.getByText(/^49–\d+ of \d+$/)).toBeVisible();

	await page
		.getByRole("searchbox", { name: "Search projects" })
		.fill(prefix.toUpperCase());
	await expect(page).toHaveURL(`/projects?search=${prefix.toUpperCase()}`);
	await expect(page.getByText("1–48 of 50")).toBeVisible();
	await expect(cards.first()).toContainText(prefix);

	await page.getByRole("link", { name: "Go to next page" }).click();
	await expect(cards).toHaveCount(2);
	await page.getByRole("button", { name: "Table" }).click();
	await page
		.locator('.ag-header-cell[col-id="ag-Grid-SelectionColumn"] input')
		.check();
	await page.getByRole("button", { name: "Delete…" }).click();
	await page
		.getByRole("dialog", { name: "Delete 2 projects" })
		.getByRole("button", { name: "Delete" })
		.click();
	await expect(page).toHaveURL(`/projects?search=${prefix.toUpperCase()}`);
	await expect(
		page.getByRole("grid", { name: "Projects" }).getByRole("row"),
	).toHaveCount(49);
	await expect(
		page.getByRole("navigation", { name: "Pagination" }),
	).toHaveCount(0);
});

test("the table sorts by Networks on the server, and the order stays in the address", async ({
	page,
	request,
}) => {
	// Arrange
	const prefix = `sorted-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	for (const [suffix, networks] of [
		["two", 2],
		["one", 1],
		["none", 0],
	] as const) {
		const project = `${prefix}-${suffix}`;
		await request.post("/api/projects", { data: { name: project } });
		for (let i = 0; i < networks; i++) {
			await request.post(`/api/projects/${project}/networks`, {
				data: { name: `n${i}`, framework: "PyPSA", timesteps: ["t0"] },
			});
		}
	}
	await page.goto(`/projects?search=${prefix}`);
	await page.getByRole("button", { name: "Table" }).click();
	const table = page.getByRole("grid", { name: "Projects" });
	const first = table.locator('[role="row"][aria-rowindex="2"]');
	await expect(first).toContainText(`${prefix}-none`);

	// Act
	await table.getByRole("columnheader", { name: /^Networks/ }).click();

	// Assert
	await expect(page).toHaveURL(
		`/projects?search=${prefix}&sort=-network_count`,
	);
	await expect(first).toContainText(`${prefix}-two`);
	await page.reload();
	await expect(table).toBeVisible();
	await expect(first).toContainText(`${prefix}-two`);
});

test("ticking two projects in the table and deleting them takes them away", async ({
	page,
	request,
}) => {
	// Arrange
	const prefix = `ticked-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	for (const suffix of ["a", "b", "kept"]) {
		await request.post("/api/projects", {
			data: { name: `${prefix}-${suffix}` },
		});
	}
	await page.request.post(`/api/projects/${prefix}-a/networks`, {
		data: { name: "n0", framework: "PyPSA", timesteps: ["t0"] },
	});
	await page.goto(`/projects?search=${prefix}`);
	await page.getByRole("button", { name: "Table" }).click();
	const table = page.getByRole("grid", { name: "Projects" });
	for (const suffix of ["a", "b"]) {
		await table
			.getByRole("row", { name: new RegExp(`${prefix}-${suffix}\\b`) })
			.getByRole("checkbox")
			.check();
	}
	await expect(page.getByRole("toolbar", { name: "Selected" })).toContainText(
		"2 selected",
	);

	// Act
	await page.getByRole("button", { name: "Delete…" }).click();
	const dialog = page.getByRole("dialog", { name: "Delete 2 projects" });
	await expect(dialog).toContainText(
		"Their 1 network is deleted with them, with every version.",
	);
	const deleted = Promise.all(
		["a", "b"].map((suffix) =>
			page.waitForResponse(
				(response) =>
					response.request().method() === "DELETE" &&
					response.url().includes(`/api/projects/${prefix}-${suffix}`),
			),
		),
	);
	await dialog.getByRole("button", { name: "Delete" }).click();

	// Assert
	await expect(table.getByRole("row", { name: /-a\b|-b\b/ })).toHaveCount(0);
	await expect(
		table.getByRole("row", { name: new RegExp(`${prefix}-kept`) }),
	).toHaveCount(1);
	for (const response of await deleted) expect(response.status()).toBe(204);
	await page.reload();
	await expect(
		page
			.getByRole("grid", { name: "Projects" })
			.getByRole("row", { name: new RegExp(prefix) }),
	).toHaveCount(1);
});
