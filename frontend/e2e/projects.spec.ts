import { expect, test } from "./support/fixtures";
import { uniqueName } from "./support/seed";

test("New project creates once on a double Enter, toasts and selects it in the tree", async ({
	page,
	request,
}, testInfo) => {
	// Arrange
	const name = uniqueName(testInfo, "Sandbox");
	const creates: string[] = [];
	page.on("request", (sent) => {
		if (
			sent.method() === "POST" &&
			new URL(sent.url()).pathname === "/api/projects"
		) {
			creates.push(sent.url());
		}
	});
	await page.goto("/projects");
	await page
		.getByRole("main")
		.getByRole("button", { name: "New project" })
		.first()
		.click();
	const dialog = page.getByRole("dialog", { name: "New project" });
	const field = dialog.getByLabel("Name");
	await expect(field).toHaveValue(/^New project \d+$/);
	await field.fill(name);

	// Act
	await field.press("Enter");
	await field.press("Enter").catch(() => {});

	// Assert
	await expect(page.getByText(`Created ${name}.`)).toBeVisible();
	await expect(dialog).toBeHidden();
	await expect(page).toHaveURL(`/projects/${encodeURIComponent(name)}`);
	const rail = page.getByRole("navigation", { name: "Projects" });
	await expect(rail.getByRole("link", { name, exact: true })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(creates).toHaveLength(1);
	const listing = await (await request.get("/api/projects?limit=200")).json();
	expect(
		listing.items.filter((project: { name: string }) => project.name === name),
	).toHaveLength(1);
});
