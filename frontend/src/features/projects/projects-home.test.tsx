import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import { project, projectPage } from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";

test("the projects grid lists every project, most recently updated first", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("Iberia 2035", {
					description: "Peninsular ES+PT",
					updated_at: "2026-09-20T09:00:00Z",
				}),
				project("Sandbox", { updated_at: "2026-08-02T09:00:00Z" }),
				project("_unassigned", { updated_at: "2026-09-26T09:00:00Z" }),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await screen.findByTestId(gridTestId.rowNode("Sandbox"));
	const order = ["_unassigned", "Iberia 2035", "Sandbox"].map((name) =>
		screen.getByTestId(gridTestId.rowNode(name)).getAttribute("row-index"),
	);
	expect(order).toEqual(["0", "1", "2"]);
	expect(
		screen.getByText("3 projects", {
			selector: "[data-slot=page-header-subtitle]",
		}),
	).toBeInTheDocument();
	expect(
		screen.getByTestId(gridTestId.cell("_unassigned", "name")),
	).toHaveTextContent("<No Project>");
	expect(
		screen.getByTestId(gridTestId.cell("Sandbox", "description")),
	).toHaveTextContent("No description");
	expect(
		screen.getByTestId(gridTestId.cell("Iberia 2035", "updated")),
	).toHaveTextContent("20 Sep 2026");
	expect(
		within(
			screen.getByTestId(gridTestId.cell("Iberia 2035", "name")),
		).getByRole("link"),
	).toHaveAttribute("href", "/projects/Iberia%202035");
});

test("a warehouse holding only <No Project> shows the empty state", async () => {
	// Arrange
	server.use(getListProjectsMockHandler(projectPage([project("_unassigned")])));

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		await screen.findByText("No projects yet", {
			selector: "[data-slot=empty-title]",
		}),
	).toBeInTheDocument();
	expect(screen.queryByRole("grid")).not.toBeInTheDocument();
});

test("a listing that fails shows its detail, and Try again reloads it", async () => {
	// Arrange
	server.use(
		http.get("*/projects", () =>
			HttpResponse.json(
				{
					type: "/problems/storage-unavailable",
					title: "Storage unavailable",
					status: 503,
					detail: "The warehouse is unreachable.",
				},
				{
					status: 503,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	const main = within(await screen.findByRole("main"));
	expect(await main.findByText("Something went wrong")).toBeInTheDocument();
	expect(main.getByText("The warehouse is unreachable.")).toBeInTheDocument();
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
	);

	// Act
	await userEvent.click(main.getByRole("button", { name: "Try again" }));

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("Sandbox")),
	).toBeInTheDocument();
	expect(main.queryByText("Something went wrong")).not.toBeInTheDocument();
});
