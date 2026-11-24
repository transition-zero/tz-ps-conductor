import { getListComponentsQueryKey } from "@tz-ps-conductor/sdk/generated/components/components";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getDeleteNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListStoredWorkflowsMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { delay, http } from "msw";
import { expect, test } from "vitest";
import { gridEdition } from "#/lib/data-grid";
import { gridTestId } from "#/lib/data-grid/testing";
import { countText, tree } from "#/test/explorer";
import {
	network,
	networkPage,
	project,
	projectPage,
	storedWorkflow,
	version,
} from "#/test/fixtures";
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
import { startUserpilot } from "#/test/usage-events";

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
	return within(screen.getByRole("banner"));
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

test("the description stays saving until the project listing has refreshed", async () => {
	// Arrange
	const record = projectWith("Iberia 2035", []);
	let saved = false;
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getUpdateProjectMockHandler(() => {
			saved = true;
			return project("Iberia 2035", { description: "Hourly, high VRE" });
		}),
		http.get("*/projects", async () => {
			if (saved) {
				await held;
			}
			return Response.json(projectPage([project("_unassigned"), record]));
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
	await waitFor(() => expect(saved).toBe(true));
	expect(
		await screen.findByRole("button", {
			name: "Edit description: Hourly, high VRE",
		}),
	).toBeDisabled();
	release();
	await waitFor(() =>
		expect(
			screen.getByRole("button", {
				name: "Edit description: Hourly, high VRE",
			}),
		).toBeEnabled(),
	);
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

async function rename(to: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: "Project actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename project…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await userEvent.clear(name);
	await userEvent.type(name, to);
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));
	return dialog;
}

test("a rename lands on the new name, and the explorer and listing follow", async () => {
	// Arrange
	const before = project("Iberia 2035", { description: "Hourly ES+PT" });
	const after = project("Iberia 2040", { description: "Hourly ES+PT" });
	let renamed = false;
	let sent: unknown;
	server.use(
		getListProjectsMockHandler(() =>
			projectPage([project("_unassigned"), renamed ? after : before]),
		),
		getGetProjectMockHandler(before),
		getListNetworksMockHandler(networkPage([])),
		getUpdateProjectMockHandler(async ({ request }) => {
			sent = await request.json();
			renamed = true;
			return after;
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});

	// Act
	await rename(" Iberia 2040 ");

	// Assert
	expect(
		await screen.findByText("Renamed Iberia 2035 to Iberia 2040."),
	).toBeInTheDocument();
	expect(sent).toEqual({ name: "Iberia 2040" });
	expect(router.state.location.pathname).toBe("/projects/Iberia 2040");
	expect(router.history.length).toBe(1);
	expect(
		screen.getByRole("heading", { level: 1, name: "Iberia 2040" }),
	).toBeInTheDocument();
	const explorer = within(screen.getByRole("navigation", { name: "Projects" }));
	expect(
		await explorer.findByRole("link", { name: "Iberia 2040" }),
	).toBeInTheDocument();
	expect(
		explorer.queryByRole("link", { name: "Iberia 2035" }),
	).not.toBeInTheDocument();
	await userEvent.click(screen.getByRole("link", { name: "Projects" }));
	expect(
		await screen.findByTestId(gridTestId.rowNode("Iberia 2040")),
	).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.rowNode("Iberia 2035")),
	).not.toBeInTheDocument();
});

test("a name the API refuses as taken says why, and the dialog stays open", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	server.use(
		http.patch("*/projects/:project", () =>
			problemResponse(
				409,
				"project-exists",
				"A project named Iberia 2040 already exists.",
			),
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});

	// Act
	const dialog = await rename("Iberia 2040");

	// Assert
	expect(
		await dialog.findByText("A project named Iberia 2040 already exists."),
	).toBeInTheDocument();
	expect(router.state.location.pathname).toBe("/projects/Iberia 2035");
});

test("a rename that changes only the case is sent", async () => {
	// Arrange
	projectWith("acme", []);
	let sent: unknown;
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			sent = await request.json();
			return project("Acme");
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/acme",
	});

	// Act
	await rename("Acme");

	// Assert
	expect(await screen.findByText("Renamed acme to Acme.")).toBeInTheDocument();
	expect(sent).toEqual({ name: "Acme" });
	expect(router.state.location.pathname).toBe("/projects/Acme");
});

test("another listed project's name is refused in any case, before it is sent", async () => {
	// Arrange
	const record = project("Iberia 2035");
	let sent = false;
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), record, project("Sandbox")]),
		),
		getGetProjectMockHandler(record),
		getListNetworksMockHandler(networkPage([])),
		getUpdateProjectMockHandler(() => {
			sent = true;
			return record;
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	const dialog = await rename("SANDBOX");

	// Assert
	expect(
		await dialog.findByText(/A project named Sandbox already exists/),
	).toBeInTheDocument();
	expect(sent).toBe(false);
});

test("the reserved name is refused before it is sent", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	let sent = false;
	server.use(
		getUpdateProjectMockHandler(() => {
			sent = true;
			return project("Iberia 2035");
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	const dialog = await rename("_unassigned");

	// Assert
	expect(await dialog.findByText(/This name is reserved/)).toBeInTheDocument();
	expect(sent).toBe(false);
});

test("a name of .. is refused before it is sent", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	let sent = false;
	server.use(
		getUpdateProjectMockHandler(() => {
			sent = true;
			return project("Iberia 2035");
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	const dialog = await rename("..");

	// Assert
	expect(
		await dialog.findByText(/A name cannot be \. or \.\./),
	).toBeInTheDocument();
	expect(sent).toBe(false);
});

test("the dialog stays open, disabled, while the rename is in flight", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	let answer: () => void = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateProjectMockHandler(async () => {
			await answered;
			return project("Iberia 2040");
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});

	// Act
	const dialog = await rename("Iberia 2040");

	// Assert
	expect(dialog.getByRole("button", { name: "Renaming…" })).toBeDisabled();
	answer();
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Iberia 2040"),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Rename project" }),
		).not.toBeInTheDocument(),
	);
});

test("_unassigned shows its name and offers rename and delete like any project", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("_unassigned")),
		getListNetworksMockHandler(networkPage([])),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "_unassigned" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: /^Edit description/ }),
	).toBeInTheDocument();
	await userEvent.click(
		screen.getByRole("button", { name: "Project actions" }),
	);
	expect(
		await screen.findByRole("menuitem", { name: "Rename project…" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("menuitem", { name: "Delete project" }),
	).toBeInTheDocument();
	expect(
		header().getByRole("link", { name: "New workflow" }),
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
			items: [version(1, "create network"), version(2, "Storage removed")],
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

test("Import network beside the breadcrumbs opens New network on Load a network", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await header().findByRole("button", { name: "Import network" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByRole("tab", { name: "Load a network" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("a project with no networks says so", async () => {
	// Arrange
	projectWith("Sandbox", []);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });

	// Assert
	expect(await screen.findByText("No networks yet")).toBeInTheDocument();
	expect(
		within(screen.getByRole("main")).getByRole("button", {
			name: "New network",
		}),
	).toBeInTheDocument();
	expect(
		within(screen.getByRole("banner")).getByRole("button", {
			name: "New network",
		}),
	).toBeInTheDocument();
});

function iberiaWithTwoNetworks() {
	const state = { deleted: false, cascades: [] as (string | null)[] };
	const record = project("Iberia 2035");
	const networks = [
		network("Iberia 2035", "iberia-base"),
		network("Iberia 2035", "iberia-highvre"),
	];
	const gone = () =>
		problemResponse(404, "project-not-found", "no project 'Iberia 2035'");
	server.use(
		getListProjectsMockHandler(() =>
			projectPage(
				state.deleted
					? [project("_unassigned"), project("Acme")]
					: [project("_unassigned"), project("Acme"), record],
			),
		),
		http.get("*/projects/:project", () =>
			state.deleted ? gone() : Response.json(record),
		),
		http.get("*/projects/:project/networks", () =>
			state.deleted ? gone() : Response.json(networkPage(networks)),
		),
		http.get("*/projects/:project/networks/:name", () =>
			state.deleted ? gone() : Response.json(networks[0]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getDeleteProjectMockHandler(({ request }) => {
			state.cascades.push(new URL(request.url).searchParams.get("cascade"));
			state.deleted = true;
		}),
	);
	return state;
}

async function openDeleteFromHeader() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Project actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project" }),
	);
	return within(await screen.findByRole("alertdialog"));
}

test("with networks, the delete dialog names the count and asks for the project's name", async () => {
	// Arrange
	iberiaWithTwoNetworks();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Project actions" }),
	);
	const item = await screen.findByRole("menuitem", { name: "Delete project" });
	expect(item).not.toHaveAttribute("aria-disabled");

	// Act
	await userEvent.click(item);

	// Assert
	const dialog = await screen.findByRole("alertdialog");
	expect(dialog).toHaveTextContent(
		"This deletes Iberia 2035 and its 2 networks, with all their versions.",
	);
	expect(
		within(dialog).getByLabelText("Type Iberia 2035 to confirm"),
	).toHaveValue("");
	expect(within(dialog).getByRole("button", { name: "Delete" })).toBeDisabled();
});

test("with networks, a name that is not exactly the project's keeps Delete disabled", async () => {
	// Arrange
	const state = iberiaWithTwoNetworks();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const dialog = await openDeleteFromHeader();
	const field = dialog.getByLabelText("Type Iberia 2035 to confirm");

	// Act
	await userEvent.type(field, "iberia 2035");

	// Assert
	const confirm = dialog.getByRole("button", { name: "Delete" });
	expect(confirm).toBeDisabled();
	await userEvent.clear(field);
	await userEvent.type(field, "Iberia 2035 ");
	expect(confirm).toBeDisabled();
	await userEvent.click(confirm);
	expect(state.cascades).toEqual([]);
});

test("with networks, the right name deletes them with the project and goes back to Projects", async () => {
	// Arrange
	const state = iberiaWithTwoNetworks();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const dialog = await openDeleteFromHeader();

	// Act
	await userEvent.type(
		dialog.getByLabelText("Type Iberia 2035 to confirm"),
		"Iberia 2035",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
	expect(state.cascades).toEqual(["true"]);
	expect(await screen.findByText("Deleted Iberia 2035.")).toBeInTheDocument();
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("Iberia 2035")),
		).not.toBeInTheDocument(),
	);
	expect(screen.getByTestId(gridTestId.rowNode("Acme"))).toBeInTheDocument();
	expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

async function cascadeFromHeader() {
	const dialog = await openDeleteFromHeader();
	await userEvent.type(
		dialog.getByLabelText("Type Iberia 2035 to confirm"),
		"Iberia 2035",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
	await screen.findByText("Deleted Iberia 2035.");
}

test("a network of a project deleted with its networks is not served from the cache", async () => {
	// Arrange
	iberiaWithTwoNetworks();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { level: 1, name: "iberia-base" });
	await act(() =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Iberia 2035" },
		}),
	);
	await cascadeFromHeader();

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "Iberia 2035", name: "iberia-base" },
		}),
	);

	// Assert
	expect(await screen.findByText("Project not found")).toBeInTheDocument();
});

test("a project made again under the name of one deleted with its networks starts with none", async () => {
	// Arrange
	iberiaWithTwoNetworks();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});
	await cascadeFromHeader();
	projectWith("Iberia 2035", []);

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Iberia 2035" },
		}),
	);

	// Assert
	expect(await screen.findByText("No networks yet")).toBeInTheDocument();
});

test("a refused cascade says why and keeps the dialog open to try again", async () => {
	// Arrange
	const state = iberiaWithTwoNetworks();
	let refusals = 0;
	server.use(
		http.delete("*/projects/:project", () => {
			if (refusals > 0) {
				return undefined;
			}
			refusals += 1;
			return problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const dialog = await openDeleteFromHeader();
	await userEvent.type(
		dialog.getByLabelText("Type Iberia 2035 to confirm"),
		"Iberia 2035",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByText("The warehouse is unreachable."),
	).toBeInTheDocument();
	expect(screen.getByRole("alertdialog")).toBeInTheDocument();
	expect(dialog.getByLabelText("Type Iberia 2035 to confirm")).toHaveValue(
		"Iberia 2035",
	);
	expect(screen.queryByText("Deleted Iberia 2035.")).not.toBeInTheDocument();
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
	expect(await screen.findByText("Deleted Iberia 2035.")).toBeInTheDocument();
	expect(state.cascades).toEqual(["true"]);
});

test("with no networks, the delete sends no cascade", async () => {
	// Arrange
	projectWith("Sandbox", []);
	const cascades: (string | null)[] = [];
	server.use(
		getDeleteProjectMockHandler(({ request }) => {
			cascades.push(new URL(request.url).searchParams.get("cascade"));
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	const dialog = await openDeleteFromHeader();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(await screen.findByText("Deleted Sandbox.")).toBeInTheDocument();
	expect(cascades).toEqual([null]);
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
	await userEvent.click(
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
	await userEvent.click(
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

test("deleting a project drops the cached queries of networks its cached listing does not hold", async () => {
	// Arrange
	iberiaWithTwoNetworks();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});
	const unlisted = getGetNetworkQueryKey("Iberia 2035", "iberia-old");
	const otherProject = getGetNetworkQueryKey("Iberia 2035 v2", "iberia-old");
	queryClient.setQueryData(unlisted, network("Iberia 2035", "iberia-old"));
	queryClient.setQueryData(
		otherProject,
		network("Iberia 2035 v2", "iberia-old"),
	);

	// Act
	await cascadeFromHeader();

	// Assert
	expect(queryClient.getQueryState(unlisted)).toBeUndefined();
	expect(queryClient.getQueryState(otherProject)).toBeDefined();
});

test("a project someone else deleted counts as already deleted", async () => {
	// Arrange
	projectWith("Sandbox", []);
	server.use(
		http.delete("*/projects/:project", () =>
			problemResponse(404, "project-not-found", "no project 'Sandbox'"),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	const dialog = await openDeleteFromHeader();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByText("Sandbox was already deleted."),
	).toBeInTheDocument();
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
	expect(screen.queryByText("no project 'Sandbox'")).not.toBeInTheDocument();
});

test("confirming from the tree while the header's project delete is in flight sends no second request", async () => {
	// Arrange
	projectWith("Sandbox", []);
	let requests = 0;
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.delete("*/projects/:project", async () => {
			requests += 1;
			await held;
			return new Response(null, { status: 204 });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	const tree = within(screen.getByRole("navigation", { name: "Projects" }));
	const dialog = await openDeleteFromHeader();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
	await waitFor(() => expect(requests).toBe(1));
	await userEvent.click(
		await tree.findByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);
	release();

	// Assert
	expect(await screen.findByText("Deleted Sandbox.")).toBeInTheDocument();
	expect(requests).toBe(1);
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

test("deleting a network lowers its project's count in the rail", async () => {
	// Arrange
	let deleted = false;
	server.use(
		getListProjectsMockHandler(() =>
			projectPage([
				project("_unassigned"),
				project("Sandbox", { network_count: deleted ? 1 : 2 }),
			]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(() =>
			networkPage(
				deleted
					? [network("Sandbox", "kept")]
					: [network("Sandbox", "kept"), network("Sandbox", "gone")],
			),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getDeleteNetworkMockHandler(() => {
			deleted = true;
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	const sandbox = within(
		(await tree().findByRole("link", { name: "Sandbox" })).closest(
			"li",
		) as HTMLElement,
	);
	expect(sandbox.getByText(countText("2 networks"))).toBeInTheDocument();

	// Act
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("gone", "actions")),
		).getByRole("button", { name: "gone actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);

	// Assert
	await screen.findByText("Deleted gone.");
	expect(await sandbox.findByText(countText("1 network"))).toBeInTheDocument();
});

test("deleting a project's last network leaves the plain delete dialog", async () => {
	// Arrange
	let networkDeleted = false;
	let projectDeleted = false;
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(() =>
			networkPage(networkDeleted ? [] : [network("Sandbox", "only")]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getDeleteNetworkMockHandler(() => {
			networkDeleted = true;
		}),
		getDeleteProjectMockHandler(() => {
			projectDeleted = true;
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	const cascade = await openDeleteFromHeader();
	expect(cascade.getByLabelText("Type Sandbox to confirm")).toBeInTheDocument();
	await userEvent.click(cascade.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
	);

	// Act
	await userEvent.click(
		within(screen.getByTestId(gridTestId.cell("only", "actions"))).getByRole(
			"button",
			{ name: "only actions" },
		),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);
	await screen.findByText("Deleted only.");
	const plain = await openDeleteFromHeader();

	// Assert
	expect(plain.queryByRole("textbox")).not.toBeInTheDocument();
	expect(screen.getByRole("alertdialog")).toHaveTextContent(
		"Sandbox holds no networks.",
	);
	await userEvent.click(plain.getByRole("button", { name: "Delete" }));
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
	expect(projectDeleted).toBe(true);
});

test("a project deleted with its networks leaves none of their component lists cached", async () => {
	// Arrange
	iberiaWithTwoNetworks();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});
	await screen.findByTestId(gridTestId.rowNode("iberia-base"));
	const kept = getListComponentsQueryKey("Acme", "acme-base", "techs");
	for (const queryKey of [
		getListComponentsQueryKey("Iberia 2035", "iberia-base", "techs"),
		getListComponentsQueryKey("Iberia 2035", "iberia-highvre", "buses"),
		kept,
	]) {
		queryClient.setQueryData(queryKey, {
			version_id: "v1",
			items: [],
			total: 0,
			limit: 50,
			offset: 0,
		});
	}

	// Act
	await cascadeFromHeader();

	// Assert
	expect(
		queryClient
			.getQueryCache()
			.findAll()
			.map(({ queryKey }) => String(queryKey[0]))
			.filter((key) => key.includes("/components")),
	).toEqual([kept[0]]);
});

test("a rename sends project_renamed once, with no name", async () => {
	// Arrange
	const track = startUserpilot();
	const before = project("Iberia 2035");
	const after = project("Iberia 2040");
	server.use(
		getListProjectsMockHandler(projectPage([project("_unassigned"), before])),
		getGetProjectMockHandler(before),
		getListNetworksMockHandler(networkPage([])),
		getUpdateProjectMockHandler(after),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await rename("Iberia 2040");

	// Assert
	await screen.findByText("Renamed Iberia 2035 to Iberia 2040.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("project_renamed");
});

test("a delete sends project_deleted once, with no name", async () => {
	// Arrange
	const track = startUserpilot();
	iberiaWithTwoNetworks();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const dialog = await openDeleteFromHeader();

	// Act
	await userEvent.type(
		dialog.getByLabelText("Type Iberia 2035 to confirm"),
		"Iberia 2035",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await screen.findByText("Deleted Iberia 2035.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("project_deleted");
});

test("the header opens the workflow editor of the project it sits on", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	const open = await header().findByRole("link", { name: "New workflow" });
	expect(open).toHaveAttribute("href", "/projects/Iberia%202035/workflows/new");

	// Act
	await userEvent.click(open);

	// Assert
	expect(
		(await screen.findAllByRole("region", { name: "Steps" }))[0],
	).toBeVisible();
});

test("the project page lists the workflows it stores", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	server.use(
		getListStoredWorkflowsMockHandler({
			items: [storedWorkflow("raise-gas", "v1", null).version].map(
				(version) => ({ name: "raise-gas", version }),
			),
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	const section = await screen.findByRole("region", { name: "Workflows" });
	expect(
		within(section).getByRole("link", { name: "raise-gas" }),
	).toHaveAttribute("href", "/projects/Iberia%202035/workflows/raise-gas");
});
