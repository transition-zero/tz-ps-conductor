import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	getDeleteNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { openMenu } from "#/test/menu";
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

test("the network page shows its name, framework and version", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				{
					version_id: "v-7",
					version_number: 7,
					title: "Battery cost -18%",
					created_at: "2026-08-11T09:00:00Z",
				},
			],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(
		await screen.findByRole("heading", { name: "iberia-base" }),
	).toBeInTheDocument();
	expect(screen.getByText("PyPSA")).toBeInTheDocument();
	expect(await screen.findByText("Battery cost -18%")).toBeInTheDocument();
});

test("the network page's framework links to that framework's component types", async () => {
	// Arrange
	server.use(getGetNetworkMockHandler(network("Iberia 2035", "iberia-base")));

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(await screen.findByRole("link", { name: "PyPSA" })).toHaveAttribute(
		"href",
		"/frameworks/PyPSA",
	);
});

test("a missing network renders the not-found state naming it", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problemResponse(404, "network-not-found", "no network 'ghost'"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/ghost",
	});

	// Assert
	expect(await screen.findByText("Network not found")).toBeInTheDocument();
	expect(
		screen.getByText("ghost", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});

test("a network under a missing project names the project, not the network", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problemResponse(404, "project-not-found", "no project 'Gone'"),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Gone/networks/base" });

	// Assert
	expect(await screen.findByText("Project not found")).toBeInTheDocument();
	expect(
		screen.getByText("Gone", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
});

test("a version listing without the network's version says the version is unknown", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				{
					version_id: "v-6",
					version_number: 6,
					title: "Baseline",
					created_at: "2026-08-10T09:00:00Z",
				},
			],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(await screen.findByText("Unknown version")).toBeInTheDocument();
	expect(screen.queryByText("Baseline")).not.toBeInTheDocument();
});

test("a version listing that fails says the version is unavailable", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(network("Iberia 2035", "iberia-base")),
		http.get("*/projects/:project/networks/:name/versions", () =>
			problemResponse(503, "storage-unavailable", "unreachable"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(await screen.findByText("Version unavailable")).toBeInTheDocument();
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

async function deleteFromHeader() {
	await openMenu(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	);
	const dialog = await screen.findByRole("alertdialog");
	await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
	return dialog;
}

test("deleting the network from its page goes to its project, without it", async () => {
	// Arrange
	const state = iberiaWithBase();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	const dialog = await deleteFromHeader();

	// Assert
	expect(dialog).toHaveTextContent("Delete iberia-base?");
	expect(
		await screen.findByRole("heading", { level: 1, name: "Iberia 2035" }),
	).toBeInTheDocument();
	expect(state.deleted).toBe(true);
	expect(
		await screen.findByTestId(gridTestId.rowNode("iberia-highvre")),
	).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.rowNode("iberia-base")),
	).not.toBeInTheDocument();
	expect(await screen.findByText("Deleted iberia-base.")).toBeInTheDocument();
	expect(state.networkReadsAfterDelete).toBe(0);
});

test("a refused network delete says why and leaves the network open", async () => {
	// Arrange
	iberiaWithBase();
	server.use(
		http.delete("*/projects/:project/networks/:name", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await deleteFromHeader();

	// Assert
	expect(
		await screen.findByText("The warehouse is unreachable."),
	).toBeInTheDocument();
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
		"iberia-base",
	);
	expect(screen.queryByText("Deleted iberia-base.")).not.toBeInTheDocument();
});

test("a network someone else deleted counts as already deleted", async () => {
	// Arrange
	const state = iberiaWithBase();
	server.use(
		http.delete("*/projects/:project/networks/:name", () => {
			state.deleted = true;
			return problemResponse(404, "network-not-found", "no network");
		}),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await deleteFromHeader();

	// Assert
	expect(
		await screen.findByText("iberia-base was already deleted."),
	).toBeInTheDocument();
	expect(
		screen.getByRole("heading", { level: 1, name: "Iberia 2035" }),
	).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.rowNode("iberia-base")),
	).not.toBeInTheDocument();
	expect(screen.queryByText("no network")).not.toBeInTheDocument();
});

test("a deleted network's page is not found afterwards, not served from the cache", async () => {
	// Arrange
	iberiaWithBase();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await deleteFromHeader();
	await screen.findByText("Deleted iberia-base.");

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "Iberia 2035", name: "iberia-base" },
		}),
	);

	// Assert
	expect(await screen.findByText("Network not found")).toBeInTheDocument();
});

test("confirming from the tree while the header's delete is in flight sends no second request", async () => {
	// Arrange
	const state = iberiaWithBase();
	let requests = 0;
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.delete("*/projects/:project/networks/:name", async () => {
			requests += 1;
			await held;
			state.deleted = true;
			return new Response(null, { status: 204 });
		}),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	const tree = within(screen.getByRole("navigation", { name: "Projects" }));

	// Act
	await deleteFromHeader();
	await waitFor(() => expect(requests).toBe(1));
	await openMenu(
		await tree.findByRole("button", { name: "iberia-base actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);
	release();

	// Assert
	expect(await screen.findByText("Deleted iberia-base.")).toBeInTheDocument();
	expect(requests).toBe(1);
	expect(
		screen.queryByText("iberia-base was already deleted."),
	).not.toBeInTheDocument();
});
