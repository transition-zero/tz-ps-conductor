import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import { project, projectPage } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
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
		screen.getByText("2 projects", {
			selector: "[data-slot=page-header-subtitle]",
		}),
	).toBeInTheDocument();
	expect(screen.getAllByText("2 projects")).toHaveLength(2);
	expect(screen.queryByText("3 projects")).not.toBeInTheDocument();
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

// Under jsdom every pointer lands on the rail's resize handle, which takes focus,
// so a click into the page cannot focus the filter; focus it directly.
async function typeInFilter(text: string) {
	act(() => screen.getByLabelText("Filter…").focus());
	await userEvent.keyboard(text);
}

function threeProjects() {
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("_unassigned"),
				project("Iberia 2035", {
					description: "Peninsular ES+PT",
					updated_at: "2026-09-20T09:00:00Z",
				}),
				project("Sandbox", { updated_at: "2026-08-02T09:00:00Z" }),
			]),
		),
	);
}

test("the quick filter matches a date as the grid shows it", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByTestId(gridTestId.cell("Sandbox", "name"));

	// Act
	await typeInFilter("20 Sep");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Sandbox", "name")),
		).not.toBeInTheDocument(),
	);
	expect(
		screen.getByTestId(gridTestId.cell("Iberia 2035", "name")),
	).toBeInTheDocument();
});

test("the quick filter does not match the empty-description placeholder", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByTestId(gridTestId.cell("Sandbox", "name"));

	// Act
	await typeInFilter("No description");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Sandbox", "name")),
		).not.toBeInTheDocument(),
	);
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

function failTheListing() {
	server.use(
		http.get("*/projects", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
}

function restoreTheListing() {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
	);
}

function rail() {
	return within(screen.getByRole("navigation", { name: "Projects" }));
}

test("a listing that fails shows its detail, and Try again reloads it", async () => {
	// Arrange
	failTheListing();
	await renderWithRouter({ initialLocation: "/projects" });
	const main = within(await screen.findByRole("main"));
	expect(await main.findByText("Something went wrong")).toBeInTheDocument();
	expect(main.getByText("The warehouse is unreachable.")).toBeInTheDocument();
	restoreTheListing();

	// Act
	await userEvent.click(main.getByRole("button", { name: "Try again" }));

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("Sandbox")),
	).toBeInTheDocument();
	expect(main.queryByText("Something went wrong")).not.toBeInTheDocument();
});

test("Try again on the page restores the rail too", async () => {
	// Arrange
	failTheListing();
	await renderWithRouter({ initialLocation: "/projects" });
	const main = within(await screen.findByRole("main"));
	await main.findByText("Something went wrong");
	expect(
		await rail().findByText("Projects could not be loaded."),
	).toBeInTheDocument();
	restoreTheListing();

	// Act
	await userEvent.click(main.getByRole("button", { name: "Try again" }));

	// Assert
	expect(
		await rail().findByRole("link", { name: "Sandbox" }),
	).toBeInTheDocument();
	expect(
		rail().queryByText("Projects could not be loaded."),
	).not.toBeInTheDocument();
});

test("Try again in the rail restores the page too", async () => {
	// Arrange
	failTheListing();
	await renderWithRouter({ initialLocation: "/projects" });
	const main = within(await screen.findByRole("main"));
	await main.findByText("Something went wrong");
	const retry = await rail().findByRole("button", { name: "Try again" });
	restoreTheListing();

	// Act
	await userEvent.click(retry);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("Sandbox")),
	).toBeInTheDocument();
	expect(main.queryByText("Something went wrong")).not.toBeInTheDocument();
});
