import { delay, http } from "msw";
import { expect, test } from "vitest";
import { gridEdition } from "#/lib/data-grid";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { openMenu } from "#/test/menu";
import { problemResponse } from "#/test/problem";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

function projectWith(name: string, networks: ReturnType<typeof network>[]) {
	const record = project(name, { description: "Hourly ES+PT" });
	server.use(
		getListProjectsMockHandler(projectPage([project("_unassigned"), record])),
		getGetProjectMockHandler(record),
		getListNetworksMockHandler(networkPage(networks)),
		getListNetworkVersionsMockHandler({ items: [] }),
	);
	return record;
}

function header() {
	return within(
		screen
			.getByRole("heading", { level: 1 })
			.closest("[data-slot=page-header]") as HTMLElement,
	);
}

test("the description saves on Enter", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	let sent: unknown;
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			sent = await request.json();
			return project("Iberia 2035", { description: "Hourly, high VRE" });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Edit description: Hourly ES+PT",
		}),
	);
	await userEvent.clear(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard("Hourly, high VRE{Enter}");

	// Assert
	expect(sent).toEqual({ description: "Hourly, high VRE" });
	expect(
		await screen.findByRole("button", {
			name: "Edit description: Hourly, high VRE",
		}),
	).toHaveTextContent("Hourly, high VRE");
});

test("a refused description reverts and says why", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	server.use(
		http.patch("*/projects/:project", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Edit description: Hourly ES+PT",
		}),
	);
	await userEvent.keyboard(" and more{Enter}");

	// Assert
	expect(
		await screen.findByText("The warehouse is unreachable."),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Edit description: Hourly ES+PT" }),
	).toHaveTextContent("Hourly ES+PT");
});

test("clearing the description saves an empty one, and an unchanged one saves nothing", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	const sent: unknown[] = [];
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			sent.push(await request.json());
			return project("Iberia 2035", { description: "" });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const edit = await screen.findByRole("button", {
		name: "Edit description: Hourly ES+PT",
	});

	// Act
	await userEvent.click(edit);
	await userEvent.keyboard("{Enter}");
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Hourly ES+PT" }),
	);
	await userEvent.clear(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Edit description: No description",
		}),
	).toHaveTextContent("No description");
	expect(sent).toEqual([{ description: "" }]);
});

test("<No Project> has no description editor", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("_unassigned")),
		getListNetworksMockHandler(networkPage([])),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "<No Project>" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: /^Edit description/ }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Project actions" }),
	).not.toBeInTheDocument();
	expect(
		header().getByRole("button", { name: "New network" }),
	).toBeInTheDocument();
});

test("a missing project renders the not-found state naming it", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project", () =>
			problemResponse(404, "project-not-found", "no project 'Ghost'"),
		),
		http.get("*/projects/:project/networks", () =>
			problemResponse(404, "project-not-found", "no project 'Ghost'"),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Ghost" });

	// Assert
	expect(await screen.findByText("Project not found")).toBeInTheDocument();
	expect(
		screen.getByText("Ghost", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("link", { name: "Go to Projects" }),
	).toBeInTheDocument();
});

test("a name that needs escaping reaches the API intact", async () => {
	// Arrange
	const requested: string[] = [];
	server.use(
		http.get("*/projects/:project", ({ params }) => {
			requested.push(String(params.project));
			return Response.json(project("50% RES + Việt Nam"));
		}),
		getListNetworksMockHandler(networkPage([])),
	);

	// Act
	await renderWithRouter({
		initialLocation: `/projects/${encodeURIComponent("50% RES + Việt Nam")}`,
	});

	// Assert
	expect(
		await screen.findByRole("heading", { name: "50% RES + Việt Nam" }),
	).toBeInTheDocument();
	expect(requested).toEqual(["50% RES + Việt Nam"]);
});

test("the networks grid shows each network's framework, version and status", async () => {
	// Arrange
	projectWith("Iberia 2035", [
		network("Iberia 2035", "iberia-nostorage", {
			version_id: "v-2",
			status: "failed",
		}),
	]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				{
					version_id: "v-1",
					version_number: 1,
					title: "create network",
					created_at: "2026-08-20T09:00:00Z",
				},
				{
					version_id: "v-2",
					version_number: 2,
					title: "Storage removed",
					created_at: "2026-08-21T09:00:00Z",
				},
			],
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	const cell = (column: string) =>
		screen.getByTestId(gridTestId.cell("iberia-nostorage", column));
	await screen.findByTestId(gridTestId.rowNode("iberia-nostorage"));
	expect(cell("framework")).toHaveTextContent("PyPSA");
	expect(cell("status")).toHaveTextContent("failed");
	expect(
		await within(cell("version")).findByText("Storage removed"),
	).toBeInTheDocument();
	expect(cell("version")).toHaveTextContent("v2 Storage removed");
	expect(within(cell("name")).getByRole("link")).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-nostorage",
	);
});

test("a project with no networks says so", async () => {
	// Arrange
	projectWith("Sandbox", []);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });

	// Assert
	expect(await screen.findByText("No networks yet")).toBeInTheDocument();
	expect(screen.getAllByRole("button", { name: "New network" })).toHaveLength(
		2,
	);
});

test("delete is disabled while the project holds networks", async () => {
	// Arrange
	projectWith("Iberia 2035", [
		network("Iberia 2035", "iberia-base"),
		network("Iberia 2035", "iberia-highvre"),
	]);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await openMenu(
		await screen.findByRole("button", { name: "Project actions" }),
	);

	// Assert
	const item = await screen.findByRole("menuitem", { name: "Delete project" });
	expect(item).toHaveAttribute("aria-disabled", "true");
	await userEvent.hover(item);
	expect(
		await screen.findByText("Iberia 2035 holds 2 networks. Delete them first."),
	).toBeInTheDocument();
});

test("deleting the project from its page goes back to Projects, without it", async () => {
	// Arrange
	projectWith("Sandbox", []);
	let deleted = false;
	server.use(
		getListProjectsMockHandler(async () => {
			if (!deleted) {
				return projectPage([
					project("_unassigned"),
					project("Acme"),
					project("Sandbox"),
				]);
			}
			await delay(200);
			return projectPage([project("_unassigned"), project("Acme")]);
		}),
		getDeleteProjectMockHandler(() => {
			deleted = true;
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });

	// Act
	await openMenu(
		await screen.findByRole("button", { name: "Project actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project" }),
	);
	const dialog = await screen.findByRole("alertdialog");
	expect(dialog).toHaveTextContent("Sandbox holds no networks.");
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
	expect(deleted).toBe(true);
	expect(
		await screen.findByTestId(gridTestId.rowNode("Acme")),
	).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.rowNode("Sandbox")),
	).not.toBeInTheDocument();
	expect(
		within(screen.getByRole("navigation", { name: "Projects" })).queryByRole(
			"link",
			{ name: "Sandbox" },
		),
	).not.toBeInTheDocument();
	expect(await screen.findByText("Deleted Sandbox.")).toBeInTheDocument();
});

test("a refused delete says why and leaves the project open", async () => {
	// Arrange
	projectWith("Sandbox", []);
	server.use(
		http.delete("*/projects/:project", () =>
			problemResponse(
				409,
				"project-has-networks",
				"Sandbox holds networks. Delete them first.",
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });

	// Act
	await openMenu(
		await screen.findByRole("button", { name: "Project actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);

	// Assert
	expect(
		await screen.findByText("Sandbox holds networks. Delete them first."),
	).toBeInTheDocument();
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
		"Sandbox",
	);
	expect(screen.queryByText("Deleted Sandbox.")).not.toBeInTheDocument();
});

test("the status column filters by the status as it is shown", async () => {
	// Arrange
	const community = gridEdition() === "community";
	const statusFilter = { source: "column-filter" } as const;
	projectWith("Iberia 2035", [
		network("Iberia 2035", "iberia-base", { status: "not_run" }),
		network("Iberia 2035", "iberia-nostorage", { status: "failed" }),
	]);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	fireEvent.click(
		await screen.findByTestId(gridTestId.headerFilterButton("status")),
	);
	const input = await screen.findByTestId(
		community
			? gridTestId.textFilterInstanceInput(statusFilter)
			: gridTestId.setFilterInstanceMiniFilterInput(statusFilter),
	);

	// Act
	act(() => input.focus());
	await userEvent.keyboard("not run");

	// Assert
	if (community) {
		await waitFor(() =>
			expect(
				screen.queryByTestId(gridTestId.rowNode("iberia-nostorage")),
			).not.toBeInTheDocument(),
		);
	}
	expect(
		screen.getByTestId(gridTestId.rowNode("iberia-base")),
	).toBeInTheDocument();
});
