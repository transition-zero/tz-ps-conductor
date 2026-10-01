import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	getDeleteNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { openMenu } from "#/test/menu";
import { problemResponse } from "#/test/problem";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

function tree() {
	return within(screen.getByRole("navigation", { name: "Projects" }));
}

async function projectItem(name: string) {
	const item = (await tree().findByRole("link", { name })).closest("li");
	if (item === null) {
		throw new Error(`no tree item for ${name}`);
	}
	return within(item);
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
	const names = (await tree().findAllByRole("link")).map(
		(link) => link.textContent,
	);
	expect(names).toEqual(["<No Project>", "Acme", "beta"]);
	expect(tree().queryByText("_unassigned")).not.toBeInTheDocument();
});

// Each renders a full 200-project page into the tree, which a shared CI runner takes
// longer than the default five seconds to do.
const PAGING_TIMEOUT = 20_000;

test(
	"the tree reads pages of the listing until it has the total",
	async () => {
		// Arrange
		const firstPage = Array.from({ length: 200 }, (_, i) =>
			project(`project-${String(i).padStart(3, "0")}`),
		);
		const offsets: string[] = [];
		const limits: string[] = [];
		server.use(
			http.get("*/projects", ({ request }) => {
				const params = new URL(request.url).searchParams;
				const offset = params.get("offset") ?? "0";
				offsets.push(offset);
				limits.push(params.get("limit") ?? "");
				return HttpResponse.json(
					offset === "0"
						? projectPage(firstPage, { total: 201 })
						: projectPage([project("the-last-one")], {
								total: 201,
								offset: 200,
							}),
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
		expect(limits).toEqual(["200", "200"]);
	},
	PAGING_TIMEOUT,
);

test(
	"a project that shifts onto the next page is listed once",
	async () => {
		// Arrange
		const firstPage = Array.from({ length: 200 }, (_, i) =>
			project(`project-${String(i).padStart(3, "0")}`),
		);
		server.use(
			http.get("*/projects", ({ request }) => {
				const offset = new URL(request.url).searchParams.get("offset") ?? "0";
				return HttpResponse.json(
					offset === "0"
						? projectPage(firstPage, { total: 201 })
						: projectPage([project("project-199"), project("the-last-one")], {
								total: 201,
								offset: 200,
							}),
				);
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: "/projects/_unassigned" });

		// Assert
		await tree().findByRole("link", { name: "the-last-one" });
		expect(tree().getAllByRole("link", { name: "project-199" })).toHaveLength(
			1,
		);
	},
	PAGING_TIMEOUT,
);

test("a warehouse with no projects shows <No Project> and says so", async () => {
	// Arrange
	server.use(getListProjectsMockHandler(projectPage([project("_unassigned")])));

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		(await tree().findAllByRole("link")).map((link) => link.textContent),
	).toEqual(["<No Project>"]);
	expect(tree().getByText("No projects yet.")).toBeInTheDocument();
	await userEvent.click(tree().getByRole("button", { name: "New project" }));
	expect(
		await screen.findByRole("dialog", { name: "New project" }),
	).toBeInTheDocument();
});

test("the current project is selected and expanded to its networks", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(
			networkPage([
				network("Iberia 2035", "iberia-base"),
				network("Iberia 2035", "iberia-highvre"),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	const link = await tree().findByRole("link", { name: "Iberia 2035" });
	expect(link).toHaveAttribute("aria-current", "page");
	expect(link).toHaveAttribute("data-active");
	expect(
		await tree().findByRole("link", { name: "iberia-highvre" }),
	).toBeInTheDocument();
	const item = await projectItem("Iberia 2035");
	expect(
		item.getByText((_, element) => element?.textContent === "2 networks"),
	).toBeInTheDocument();
});

test("on a network's page the network is selected, not its project", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(
			networkPage([network("Iberia 2035", "iberia-base")]),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	const networkLink = await tree().findByRole("link", { name: "iberia-base" });
	expect(networkLink).toHaveAttribute("aria-current", "page");
	expect(networkLink).toHaveAttribute("data-active");
	const projectLink = tree().getByRole("link", { name: "Iberia 2035" });
	expect(projectLink).not.toHaveAttribute("aria-current");
	expect(projectLink).not.toHaveAttribute("data-active");
});

test("expanding a project loads its networks once and shows the count", async () => {
	// Arrange
	let requests = 0;
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(() => {
			requests += 1;
			return networkPage([network("Sandbox", "scratch")]);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	const item = await projectItem("Sandbox");
	expect(item.queryByText("1")).not.toBeInTheDocument();

	// Act
	await userEvent.click(tree().getByRole("button", { name: "Expand Sandbox" }));

	// Assert
	expect(await tree().findByRole("link", { name: "scratch" })).toHaveAttribute(
		"href",
		"/projects/Sandbox/networks/scratch",
	);
	expect(item.getByText("1")).toBeInTheDocument();
	expect(requests).toBe(1);
});

test("while the first page loads the rail shows skeleton rows", async () => {
	// Arrange
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get("*/projects", async () => {
			await released;
			return HttpResponse.json(projectPage([project("_unassigned")]));
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		tree().getByRole("status", { name: "Loading projects" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("heading", { name: "<No Project>" }),
	).toBeInTheDocument();
	release();
	expect(
		await tree().findByRole("link", { name: "<No Project>" }),
	).toBeInTheDocument();
});

function failTheListing() {
	server.use(
		http.get("*/projects", () =>
			HttpResponse.json(
				{
					type: "/problems/internal",
					title: "Internal",
					status: 500,
					detail: "boom",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
}

test("a failed listing shows an error in the rail and leaves the shell standing", async () => {
	// Arrange
	failTheListing();

	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		await tree().findByText("Projects could not be loaded."),
	).toBeInTheDocument();
	expect(screen.getByRole("complementary")).toBeInTheDocument();
	expect(
		screen.getByRole("navigation", { name: "breadcrumb" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("heading", { name: "<No Project>" }),
	).toBeInTheDocument();
});

test("Try again reloads a listing that failed", async () => {
	// Arrange
	failTheListing();
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });
	const retry = await tree().findByRole("button", { name: "Try again" });
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Acme")]),
		),
	);

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await tree().findByRole("link", { name: "Acme" })).toBeInTheDocument();
});

test("a project's node menu offers New network and Delete, <No Project>'s only New network", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await openMenu(
		await tree().findByRole("button", { name: "Sandbox actions" }),
	);
	const sandboxItems = (await screen.findAllByRole("menuitem")).map(
		(item) => item.textContent,
	);
	await userEvent.keyboard("{Escape}");
	await openMenu(tree().getByRole("button", { name: "<No Project> actions" }));
	const reservedItems = (await screen.findAllByRole("menuitem")).map(
		(item) => item.textContent,
	);

	// Assert
	expect(sandboxItems).toEqual(["New network", "Delete project"]);
	expect(reservedItems).toEqual(["New network"]);
});

test("deleting the open project with no networks from the tree sends no cascade and goes back to Projects", async () => {
	// Arrange
	const deletes: (string | null)[] = [];
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(networkPage([])),
		getListNetworkVersionsMockHandler({ items: [] }),
		getDeleteProjectMockHandler(({ request }) => {
			deletes.push(new URL(request.url).searchParams.get("cascade"));
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });

	// Act
	await openMenu(
		await tree().findByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project" }),
	);
	const dialog = within(await screen.findByRole("alertdialog"));
	expect(dialog.queryByRole("textbox")).not.toBeInTheDocument();
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
	expect(deletes).toEqual([null]);
	expect(await screen.findByText("Deleted Sandbox.")).toBeInTheDocument();
});

test("a collapsed project's menu enables Delete once its networks are known", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(
			networkPage([network("Iberia 2035", "iberia-base")]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await openMenu(
		await tree().findByRole("button", { name: "Iberia 2035 actions" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("menuitem", { name: "Delete project" }),
		).not.toHaveAttribute("aria-disabled"),
	);
});

test("deleting the open project with its networks from the tree asks for its name, then goes back to Projects", async () => {
	// Arrange
	let deleted = false;
	const cascades: (string | null)[] = [];
	server.use(
		getListProjectsMockHandler(() =>
			projectPage(
				deleted
					? [project("_unassigned")]
					: [project("_unassigned"), project("Iberia 2035")],
			),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(
			networkPage([
				network("Iberia 2035", "iberia-base"),
				network("Iberia 2035", "iberia-highvre"),
			]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getDeleteProjectMockHandler(({ request }) => {
			cascades.push(new URL(request.url).searchParams.get("cascade"));
			deleted = true;
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await openMenu(
		await tree().findByRole("button", { name: "Iberia 2035 actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project" }),
	);
	const dialog = within(await screen.findByRole("alertdialog"));
	const field = dialog.getByLabelText("Type Iberia 2035 to confirm");
	const confirm = dialog.getByRole("button", { name: "Delete" });
	expect(screen.getByRole("alertdialog")).toHaveTextContent(
		"This deletes Iberia 2035 and its 2 networks, with all their versions.",
	);
	await userEvent.type(field, "Iberia");
	expect(confirm).toBeDisabled();

	// Act
	await userEvent.type(field, " 2035");
	await userEvent.click(confirm);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
	expect(cascades).toEqual(["true"]);
	expect(await screen.findByText("Deleted Iberia 2035.")).toBeInTheDocument();
	expect(
		tree().queryByRole("link", { name: "Iberia 2035" }),
	).not.toBeInTheDocument();
});

test("a project whose networks cannot be listed keeps Delete disabled", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		http.get("*/projects/:project/networks", () =>
			HttpResponse.json({}, { status: 500 }),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await openMenu(
		await tree().findByRole("button", { name: "Iberia 2035 actions" }),
	);

	// Assert
	const deleteItem = screen.getByRole("menuitem", { name: "Delete project" });
	expect(deleteItem).toHaveAttribute("aria-disabled", "true");
	await userEvent.hover(deleteItem);
	expect(
		await screen.findByText(
			"Delete is available once Iberia 2035's networks are listed.",
		),
	).toBeInTheDocument();
});

test("right-clicking a network does not open its project's menu", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(
			networkPage([network("Iberia 2035", "iberia-base")]),
		),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	const projectLink = await tree().findByRole("link", { name: "Iberia 2035" });
	const networkLink = await tree().findByRole("link", { name: "iberia-base" });

	// Act
	fireEvent.contextMenu(networkLink);
	const afterNetwork = screen.queryAllByRole("menuitem").length;
	fireEvent.contextMenu(projectLink);

	// Assert
	expect(afterNetwork).toBe(0);
	expect(
		await screen.findByRole("menuitem", { name: "New network" }),
	).toBeInTheDocument();
});

function iberiaWithBase() {
	const state = { deleted: false, networkReadsAfterDelete: 0 };
	const base = network("Iberia 2035", "iberia-base");
	const other = network("Iberia 2035", "iberia-highvre");
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(() =>
			networkPage(state.deleted ? [other] : [base, other]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		http.get("*/projects/:project/networks/:name", () => {
			if (!state.deleted) {
				return Response.json(base);
			}
			state.networkReadsAfterDelete += 1;
			return problemResponse(404, "network-not-found", "no network");
		}),
		getDeleteNetworkMockHandler(() => {
			state.deleted = true;
		}),
	);
	return state;
}

async function deleteFromTree(name: string) {
	await openMenu(
		await tree().findByRole("button", { name: `${name} actions` }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);
}

test("deleting a network from the tree takes it out of the tree", async () => {
	// Arrange
	const state = iberiaWithBase();
	await renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(
		await tree().findByRole("button", { name: "Expand Iberia 2035" }),
	);

	// Act
	await deleteFromTree("iberia-base");

	// Assert
	expect(await screen.findByText("Deleted iberia-base.")).toBeInTheDocument();
	expect(state.deleted).toBe(true);
	expect(
		tree().queryByRole("link", { name: "iberia-base" }),
	).not.toBeInTheDocument();
	expect(
		tree().getByRole("link", { name: "iberia-highvre" }),
	).toBeInTheDocument();
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
});

test("deleting the open network from the tree goes to its project", async () => {
	// Arrange
	const state = iberiaWithBase();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await deleteFromTree("iberia-base");

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Iberia 2035" }),
	).toBeInTheDocument();
	expect(await screen.findByText("Deleted iberia-base.")).toBeInTheDocument();
	expect(
		tree().queryByRole("link", { name: "iberia-base" }),
	).not.toBeInTheDocument();
	expect(state.networkReadsAfterDelete).toBe(0);
});
