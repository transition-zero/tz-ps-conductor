import {
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import {
	getGetWorkflowRunGraphMockHandler,
	getListWorkflowsMockHandler,
} from "@tz-ps-composer/sdk/generated/workflow-runs/workflow-runs.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { failTheListing, tree } from "#/test/explorer";
import {
	network,
	networkPage,
	project,
	projectPage,
	workflow,
	workflowPage,
	workflowRunGraph,
} from "#/test/fixtures";
import { serveIberiaWithBase } from "#/test/networks";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

test.each([
	"/projects",
	"/frameworks",
	"/frameworks/PyPSA/component-types/generators",
])(
	"on %s the rail is the projects tree, and no frameworks tree",
	async (location) => {
		// Arrange
		server.use(
			getListProjectsMockHandler(projectPage([project("Iberia 2035")])),
		);

		// Act
		await renderWithRouter({ initialLocation: location });

		// Assert
		expect(
			await tree().findByRole("link", { name: "Iberia 2035" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("navigation", { name: "Frameworks" }),
		).not.toBeInTheDocument();
	},
);

// The count's own span, not the slot around it that also holds the actions button.
function isCount(element: Element | null, text: string) {
	return (
		element?.textContent === text &&
		element.firstChild?.nodeType === Node.TEXT_NODE
	);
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
	await tree().findByRole("link", { name: "<No Project>" });
	expect(
		tree()
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual(["<No Project>", "Acme", "beta"]);
	expect(tree().queryByText("_unassigned")).not.toBeInTheDocument();
});

test("<No Project> is left out of the tree while it holds no networks", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getListProjectsMockHandler(
			projectPage([project("Acme"), project("_unassigned"), project("beta")]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await tree().findAllByRole("link");
	await waitFor(() =>
		expect(
			tree()
				.getAllByRole("link")
				.map((link) => link.textContent),
		).toEqual(["Acme", "beta"]),
	);
});

function holdTheReservedListing() {
	server.use(
		http.get("*/projects/_unassigned/networks", async () => {
			await delay("infinite");
			return HttpResponse.json(networkPage([]));
		}),
	);
}

test("<No Project> is left out of the tree while its listing loads", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("Acme"), project("_unassigned"), project("beta")]),
		),
	);
	holdTheReservedListing();

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await tree().findByRole("link", { name: "beta" });
	expect(
		tree()
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual(["Acme", "beta"]);
});

test("<No Project> is left out of the tree when its listing fails", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("Acme"), project("_unassigned")]),
		),
		http.get("*/projects/_unassigned/networks", () =>
			HttpResponse.json({}, { status: 500 }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await tree().findByRole("link", { name: "Acme" });
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(
		tree().queryByRole("link", { name: "<No Project>" }),
	).not.toBeInTheDocument();
});

test("on a network page in <No Project>, the tree shows it while its listing loads", async () => {
	// Arrange
	serveIberiaWithBase();
	server.use(getGetProjectMockHandler(project("_unassigned")));
	holdTheReservedListing();

	// Act
	await renderWithRouter({
		initialLocation: "/projects/_unassigned/networks/iberia-base",
	});

	// Assert
	expect(
		await tree().findByRole("link", { name: "<No Project>" }),
	).toBeInTheDocument();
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

test("a warehouse with networks only in <No Project> shows it and says there are no projects", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(projectPage([project("_unassigned")])),
		getListNetworksMockHandler(
			networkPage([network("_unassigned", "loose-network")]),
		),
	);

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

test("the tree's project list ends with New project, which opens the New project dialog", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Acme"), project("beta")]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	const items = within(
		(await tree().findByRole("link", { name: "beta" })).closest(
			"ul",
		) as HTMLElement,
	).getAllByRole("listitem", { hidden: false });
	expect(tree().queryByText("No projects yet.")).not.toBeInTheDocument();

	// Act
	const last = items[items.length - 1] as HTMLElement;
	await userEvent.click(
		within(last).getByRole("button", { name: "New project" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New project" }),
	).toBeInTheDocument();
});

test("the current project is selected and expanded to its networks", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("_unassigned"),
				project("Iberia 2035", { network_count: 2 }),
			]),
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
	expect(
		await tree().findByRole("link", { name: "iberia-highvre" }),
	).toBeInTheDocument();
	const item = await projectItem("Iberia 2035");
	expect(
		item.getByText((_, element) => isCount(element, "2 networks")),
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
	const projectLink = tree().getByRole("link", { name: "Iberia 2035" });
	expect(projectLink).not.toHaveAttribute("aria-current");
});

test("expanding a project loads its networks once", async () => {
	// Arrange
	let requests = 0;
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(({ params }) => {
			if (params.project === "Sandbox") {
				requests += 1;
			}
			return networkPage([network("Sandbox", "scratch")]);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	await projectItem("Sandbox");

	// Act
	await userEvent.click(tree().getByRole("button", { name: "Expand Sandbox" }));

	// Assert
	expect(await tree().findByRole("link", { name: "scratch" })).toHaveAttribute(
		"href",
		"/projects/Sandbox/networks/scratch",
	);
	expect(requests).toBe(1);
});

test("every collapsed project shows its network count from the listing, without listing its networks", async () => {
	// Arrange
	const listed: string[] = [];
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("Sandbox", { network_count: 3 }),
				project("Iberia 2035", { network_count: 1 }),
			]),
		),
		getListNetworksMockHandler(({ params }) => {
			listed.push(String(params.project));
			return networkPage(
				params.project === "_unassigned"
					? [network("_unassigned", "loose"), network("_unassigned", "spare")]
					: [],
			);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		(await projectItem("Sandbox")).getByText((_, element) =>
			isCount(element, "3 networks"),
		),
	).toBeInTheDocument();
	expect(
		(await projectItem("Iberia 2035")).getByText((_, element) =>
			isCount(element, "1 network"),
		),
	).toBeInTheDocument();
	expect(
		(await projectItem("<No Project>")).getByText((_, element) =>
			isCount(element, "2 networks"),
		),
	).toBeInTheDocument();
	expect(listed).toEqual(["_unassigned"]);
});

function arrangeDemoWithWorkflows() {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Demo")]),
		),
		getListNetworksMockHandler(networkPage([network("Demo", "base")])),
		getListWorkflowsMockHandler(({ params }) =>
			workflowPage(
				params.project === "Demo"
					? [workflow("raise-gas", "run-2"), workflow("price-check", "run-1")]
					: [],
			),
		),
	);
}

function treeLinkNames(): string[] {
	return tree()
		.getAllByRole("link")
		.map((link) => link.textContent ?? "");
}

test("expanding a project lists its workflows after its networks, each a link to its latest run", async () => {
	// Arrange
	arrangeDemoWithWorkflows();
	await renderWithRouter({ initialLocation: "/projects" });
	await projectItem("Demo");

	// Act
	await userEvent.click(tree().getByRole("button", { name: "Expand Demo" }));

	// Assert
	expect(
		await tree().findByRole("link", { name: "raise-gas" }),
	).toHaveAttribute("href", "/workflow-runs/run-2");
	expect(tree().getByRole("link", { name: "price-check" })).toHaveAttribute(
		"href",
		"/workflow-runs/run-1",
	);
	expect(treeLinkNames().slice(-3)).toEqual([
		"base",
		"raise-gas",
		"price-check",
	]);
});

test("on the page of a workflow's latest run, the workflow is selected", async () => {
	// Arrange
	arrangeDemoWithWorkflows();
	// A slow load keeps the router pending after the link is already current.
	server.use(
		getGetWorkflowRunGraphMockHandler(async () => {
			await delay(300);
			return workflowRunGraph("3f2a9c0d5e");
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Demo" });
	await tree().findByRole("link", { name: "raise-gas" });

	// Act
	await userEvent.click(tree().getByRole("link", { name: "raise-gas" }));

	// Assert
	const selected = tree().getByRole("link", { name: "raise-gas" });
	await waitFor(() => expect(selected).toHaveAttribute("aria-current", "page"));
	await waitFor(() => expect(selected).toHaveAttribute("data-active"));
	expect(tree().getByRole("link", { name: "price-check" })).not.toHaveAttribute(
		"aria-current",
	);
});

test("a project whose workflows cannot be listed says so", async () => {
	// Arrange
	arrangeDemoWithWorkflows();
	server.use(
		http.get("*/projects/:project/workflows", () =>
			HttpResponse.json({}, { status: 500 }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Assert
	expect(
		await tree().findByText("Workflows could not be loaded."),
	).toBeInTheDocument();
	expect(tree().getByRole("link", { name: "base" })).toBeInTheDocument();
});

test("expanding a project with no networks offers New network, which opens its dialog", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(networkPage([])),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	const item = await projectItem("Sandbox");
	await userEvent.click(tree().getByRole("button", { name: "Expand Sandbox" }));

	// Act
	await userEvent.click(
		await item.findByRole("button", { name: "New network" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", { name: "New network" });
	expect(dialog).toBeVisible();
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent("Sandbox");
});

test("expanding a project whose networks cannot be listed says so", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		http.get("*/projects/:project/networks", () =>
			HttpResponse.json({}, { status: 500 }),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	const item = await projectItem("Sandbox");

	// Act
	await userEvent.click(tree().getByRole("button", { name: "Expand Sandbox" }));

	// Assert
	expect(
		await item.findByText("Networks could not be loaded."),
	).toBeInTheDocument();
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

test("a project's node menu offers New network, Import network and Delete, <No Project>'s no Delete", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await tree().findByRole("button", { name: "Sandbox actions" }),
	);
	const sandboxItems = (await screen.findAllByRole("menuitem")).map(
		(item) => item.textContent,
	);
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		tree().getByRole("button", { name: "<No Project> actions" }),
	);
	const reservedItems = (await screen.findAllByRole("menuitem")).map(
		(item) => item.textContent,
	);

	// Assert
	expect(sandboxItems).toEqual([
		"New network",
		"Import network",
		"Delete project",
	]);
	expect(reservedItems).toEqual(["New network", "Import network"]);
});

test("Import network in a project's node menu opens New network on Load a network", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(
		await tree().findByRole("button", { name: "Sandbox actions" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import network" }),
	);

	// Assert
	const dialog = within(await screen.findByRole("dialog"));
	expect(dialog.getByRole("tab", { name: "Load a network" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(
		dialog.getByText(/^Drop a \.nc file of up to 1 GiB here/),
	).toBeVisible();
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
	await userEvent.click(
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
	await userEvent.click(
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
	await userEvent.click(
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
	await userEvent.click(
		await tree().findByRole("button", { name: "Iberia 2035 actions" }),
	);

	// Assert
	const deleteItem = await screen.findByRole("menuitem", {
		name: "Delete project",
	});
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

async function deleteFromTree(name: string) {
	await userEvent.click(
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
	const state = serveIberiaWithBase();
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
	const state = serveIberiaWithBase();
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
