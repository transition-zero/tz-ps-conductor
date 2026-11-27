import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { RUN_POLL_MS } from "#/features/runs/run-status";
import { gridTestId } from "#/lib/data-grid/testing";
import { failTheListing, tree } from "#/test/explorer";
import {
	capabilities,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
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

afterEach(() => {
	vi.useRealTimers();
});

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
	).toHaveTextContent("_unassigned");
	expect(
		screen.getByTestId(gridTestId.cell("_unassigned", "description")),
	).toHaveTextContent("No description");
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

test("projects updated in the same second are listed by name", async () => {
	// Arrange
	const second = "2026-09-26T09:00:00Z";
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("Scratch", { updated_at: second }),
				project("_unassigned", { updated_at: second }),
				project("Coal phase-out", { updated_at: second }),
				project("Iberia 2030", { updated_at: second }),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await screen.findByTestId(gridTestId.rowNode("Scratch"));
	const order = ["_unassigned", "Coal phase-out", "Iberia 2030", "Scratch"].map(
		(name) =>
			screen
				.getByTestId(gridTestId.rowNode(name))
				.getAttribute("aria-rowindex"),
	);
	expect(order).toEqual(["2", "3", "4", "5"]);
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

test("a warehouse with no projects shows the empty state", async () => {
	// Arrange
	server.use(getListProjectsMockHandler(projectPage([])));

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

test("while MCP is served, the project list picks up a project saved while the page is open, and a refusal stops the poll", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let projects = [project("Iberia 2035")];
	let reads = 0;
	let refused = false;
	server.use(
		getGetCapabilitiesMockHandler(capabilities("kept", { mcp: true })),
		getListNetworksMockHandler(networkPage([])),
		http.get("*/projects", () => {
			reads += 1;
			if (refused) return problemResponse(422, "invalid", "no");
			return HttpResponse.json(projectPage(projects));
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	expect(
		await tree().findByRole("link", { name: "Iberia 2035" }),
	).toBeVisible();
	const first = reads;
	projects = [project("Iberia 2035"), project("Sandbox")];

	// Act
	await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	expect(await tree().findByRole("link", { name: "Sandbox" })).toBeVisible();
	expect(reads).toBeGreaterThan(first);
	refused = true;
	await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
	const stopped = reads;
	await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 3));
	expect(reads).toBe(stopped);
});

test("while MCP is not served, the project list is not polled", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let reads = 0;
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.get("*/projects", () => {
			reads += 1;
			return HttpResponse.json(projectPage([project("Iberia 2035")]));
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	await tree().findByRole("link", { name: "Iberia 2035" });
	const first = reads;

	// Act
	await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 3));

	// Assert
	expect(reads).toBe(first);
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
