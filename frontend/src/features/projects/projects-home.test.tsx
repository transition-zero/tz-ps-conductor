import { getListNetworksMockHandler } from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { failTheListing, tree } from "#/test/explorer";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import {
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
		getListNetworksMockHandler(
			networkPage([network("_unassigned", "loose-network")]),
		),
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
	await screen.findByTestId(gridTestId.rowNode("_unassigned"));
	const order = ["_unassigned", "Iberia 2035", "Sandbox"].map((name) =>
		screen.getByTestId(gridTestId.rowNode(name)).getAttribute("aria-rowindex"),
	);
	// aria-rowindex starts at 1 and the header row takes 1, so the first data row is 2.
	expect(order).toEqual(["2", "3", "4"]);
	expect(screen.getAllByText("3 projects")).toHaveLength(1);
	expect(
		within(screen.getByRole("banner")).getByText(
			"Your power system projects, each holding the networks you build and run.",
		),
	).toBeInTheDocument();
	expect(
		within(screen.getByRole("banner")).queryByText(/projects$/),
	).not.toBeInTheDocument();
	expect(
		screen.getByTestId(gridTestId.cell("_unassigned", "name")),
	).toHaveTextContent("<No Project>");
	expect(
		screen.getByTestId(gridTestId.cell("_unassigned", "description")),
	).toHaveTextContent("Networks not in a project");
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

test("<No Project> stays first, as in the tree, whatever the sort", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("Iberia 2035", { updated_at: "2026-09-20T09:00:00Z" }),
				project("_unassigned", { updated_at: "2026-01-01T09:00:00Z" }),
				project("Sandbox", { updated_at: "2026-08-02T09:00:00Z" }),
			]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	const rowIndex = (name: string) =>
		screen.getByTestId(gridTestId.rowNode(name)).getAttribute("aria-rowindex");
	await screen.findByTestId(gridTestId.rowNode("_unassigned"));
	const byUpdated = rowIndex("_unassigned");

	// Act
	const updated = within(
		screen.getByTestId(gridTestId.headerCell("updated")),
	).getByText("Updated");
	await userEvent.click(updated);
	await userEvent.click(updated);

	// Assert
	expect(byUpdated).toBe("2");
	await waitFor(() => expect(rowIndex("Sandbox")).toBe("3"));
	expect(rowIndex("_unassigned")).toBe("2");
});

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

test("a click anywhere on a project's row opens the project", async () => {
	// Arrange
	threeProjects();
	const { router } = await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByTestId(gridTestId.cell("Iberia 2035", "updated")),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Iberia 2035"),
	);
});

test("the quick filter matches a date as the grid shows it", async () => {
	// Arrange
	threeProjects();
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByTestId(gridTestId.cell("Sandbox", "name"));

	// Act
	await userEvent.type(screen.getByLabelText("Filter…"), "20 Sep");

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
	await userEvent.type(screen.getByLabelText("Filter…"), "No description");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Sandbox", "name")),
		).not.toBeInTheDocument(),
	);
});

test("<No Project> is left out while it holds no networks", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));
	threeProjects();

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await screen.findByTestId(gridTestId.rowNode("Sandbox"));
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("_unassigned")),
		).not.toBeInTheDocument(),
	);
	expect(screen.getAllByText("2 projects")).toHaveLength(1);
});

test("<No Project> is left out while its listing loads", async () => {
	// Arrange
	server.use(
		http.get("*/projects/_unassigned/networks", async () => {
			await delay("infinite");
			return HttpResponse.json(networkPage([]));
		}),
	);
	threeProjects();

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await screen.findByTestId(gridTestId.rowNode("Sandbox"));
	expect(
		screen.queryByTestId(gridTestId.rowNode("_unassigned")),
	).not.toBeInTheDocument();
	expect(screen.getAllByText("2 projects")).toHaveLength(1);
});

test("a warehouse holding only an empty <No Project> shows the empty state", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getListProjectsMockHandler(projectPage([project("_unassigned")])),
	);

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

function restoreTheListing() {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
	);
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
		await tree().findByText("Projects could not be loaded."),
	).toBeInTheDocument();
	restoreTheListing();

	// Act
	await userEvent.click(main.getByRole("button", { name: "Try again" }));

	// Assert
	expect(
		await tree().findByRole("link", { name: "Sandbox" }),
	).toBeInTheDocument();
	expect(
		tree().queryByText("Projects could not be loaded."),
	).not.toBeInTheDocument();
});

test("Try again in the rail restores the page too", async () => {
	// Arrange
	failTheListing();
	await renderWithRouter({ initialLocation: "/projects" });
	const main = within(await screen.findByRole("main"));
	await main.findByText("Something went wrong");
	const retry = await tree().findByRole("button", { name: "Try again" });
	restoreTheListing();

	// Act
	await userEvent.click(retry);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("Sandbox")),
	).toBeInTheDocument();
	expect(main.queryByText("Something went wrong")).not.toBeInTheDocument();
});
