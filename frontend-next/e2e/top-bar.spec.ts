import {
	type APIRequestContext,
	expect,
	type Page,
	test,
} from "@playwright/test";

const PROJECT = "Aurelia · small demo networks";

async function network(request: APIRequestContext, name: string) {
	const project = `${PROJECT} ${Math.random().toString(36).slice(2, 6)}`;
	const at = encodeURIComponent(project);
	expect(
		(await request.post("/api/projects", { data: { name: project } })).ok(),
	).toBe(true);
	for (const each of [name, "zonal 2019"]) {
		const created = await request.post(`/api/projects/${at}/networks`, {
			data: { name: each, framework: "PyPSA" },
		});
		expect(created.ok()).toBe(true);
	}
	return {
		project,
		path: `/projects/${at}/networks/${encodeURIComponent(name)}`,
	};
}

function bar(page: Page) {
	return page.getByRole("banner");
}

test("the top bar switches network and opens a prefilled bug report", async ({
	page,
	request,
}) => {
	// Arrange
	const { project, path } = await network(request, "High wind 2030");
	await page.goto(`${path}/map`);

	// Act
	await bar(page)
		.getByRole("button", { name: "Network High wind 2030, switch network" })
		.click();
	await page.getByRole("searchbox", { name: "Search networks" }).fill("2019");
	await page.getByRole("menuitem", { name: "zonal 2019" }).click();

	// Assert
	await expect(page).toHaveURL(/\/networks\/zonal%202019$/);
	await expect(bar(page).getByText("V1")).toBeVisible();

	await bar(page).getByRole("button", { name: "Help and feedback" }).click();
	await page.getByRole("button", { name: "Report a bug" }).click();
	await page
		.getByRole("textbox", { name: "Report a bug" })
		.fill("The overview is blank");
	await page
		.context()
		.route("https://github.com/**", (route) => route.fulfill({ body: "" }));
	const popup = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Open on GitHub" }).click();
	const body = new URL((await popup).url()).searchParams.get("body") ?? "";
	expect(body).toContain("- Page: /projects/$project/networks/$name");
	expect(body).not.toContain(project);
	await expect(page.getByText("Bug report opened on GitHub")).toBeVisible();
});

// The design folds at 720 px because Search (#1588) shares the bar; without it the
// crumbs fit there, so the fold is shown narrower.
for (const [width, folded] of [
	[560, true],
	[1024, false],
] as const) {
	test(`at ${width} px the project crumb ${folded ? "folds to its icon" : "shows its name"} and the badge stays whole`, async ({
		page,
		request,
	}) => {
		// Arrange
		await page.setViewportSize({ width, height: 900 });
		const { project, path } = await network(request, "High wind 2030");

		// Act
		await page.goto(path);

		// Assert
		const projectCrumb = bar(page).getByRole("button", {
			name: `Project ${project}, switch project`,
		});
		await expect(projectCrumb).toHaveText(folded ? "" : project);
		await expect(
			bar(page).getByRole("button", {
				name: "Network High wind 2030, switch network",
			}),
		).toHaveText("High wind 2030");
		const badge = bar(page).getByText("V1", { exact: true });
		await expect(badge).toBeVisible();
		expect(
			await badge.evaluate(
				(element) => element.scrollWidth <= element.clientWidth,
			),
		).toBe(true);
	});
}

test("widening the window after a fold shows the project's name again", async ({
	page,
	request,
}) => {
	// Arrange
	await page.setViewportSize({ width: 560, height: 900 });
	const { project, path } = await network(request, "High wind 2030");
	await page.goto(path);
	const projectCrumb = bar(page).getByRole("button", {
		name: `Project ${project}, switch project`,
	});
	await expect(projectCrumb).toHaveText("");

	// Act
	await page.setViewportSize({ width: 1440, height: 900 });

	// Assert
	await expect(projectCrumb).toHaveText(project);
});

test("opening a feedback form keeps one height while the popover widens", async ({
	page,
	request,
}) => {
	// Arrange
	const { path } = await network(request, "High wind 2030");
	await page.goto(`${path}/map`);
	await bar(page).getByRole("button", { name: "Help and feedback" }).click();

	// Act
	await page.getByRole("button", { name: "Report a bug" }).click();

	// Assert
	const heights = await page.getByRole("dialog").evaluate(
		(popup) =>
			new Promise<number[]>((resolve) => {
				const seen: number[] = [];
				const sample = () => {
					seen.push(Math.round(popup.getBoundingClientRect().height));
					if (seen.length < 30) requestAnimationFrame(sample);
					else resolve(seen);
				};
				sample();
			}),
	);
	expect(new Set(heights).size).toBe(1);
});
