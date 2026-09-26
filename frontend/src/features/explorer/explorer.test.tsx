import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import { project, projectPage } from "#/test/fixtures";
import { renderWithRouter, screen, within } from "#/test/render";
import { server } from "#/test/server";

function tree() {
	return within(screen.getByRole("navigation", { name: "Projects" }));
}

test("<No Project> comes first, then the projects in the API's order", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("Acme"), project("_unassigned"), project("beta")]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	const names = tree()
		.getAllByRole("link")
		.map((link) => link.textContent);
	expect(names).toEqual(["<No Project>", "Acme", "beta"]);
	expect(tree().queryByText("_unassigned")).not.toBeInTheDocument();
});

test("the tree reads pages of the listing until it has the total", async () => {
	// Arrange
	const firstPage = Array.from({ length: 200 }, (_, i) =>
		project(`project-${String(i).padStart(3, "0")}`),
	);
	const offsets: string[] = [];
	server.use(
		http.get("*/projects", ({ request }) => {
			const offset = new URL(request.url).searchParams.get("offset") ?? "0";
			offsets.push(offset);
			return HttpResponse.json(
				offset === "0"
					? projectPage(firstPage, { total: 201 })
					: projectPage([project("the-last-one")], { total: 201, offset: 200 }),
			);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		await tree().findByRole("link", { name: "the-last-one" }),
	).toBeInTheDocument();
	expect(offsets.sort()).toEqual(["0", "200"]);
});

test("a warehouse with no projects shows <No Project> and says so", async () => {
	// Arrange
	server.use(getListProjectsMockHandler(projectPage([project("_unassigned")])));

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		tree()
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual(["<No Project>"]);
	expect(tree().getByText("No projects yet.")).toBeInTheDocument();
});
