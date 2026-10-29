import type { QueryClient } from "@tanstack/react-query";
import { http } from "msw";
import { expect, test } from "vitest";
import { referrersQueryOptions } from "#/features/components/delete/plan";
import { gridTestId } from "#/lib/data-grid/testing";
import { getGetCapabilitiesMockHandler } from "#/sdk/generated/capabilities/capabilities.msw";
import {
	getListAllComponentsQueryKey,
	getListComponentsQueryKey,
} from "#/sdk/generated/components/components";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import {
	getGetNetworkQueryKey,
	getGetNetworkResultsQueryKey,
	getGetNetworkSeriesIndexQueryKey,
	getGetNetworkSeriesItemQueryKey,
	getGetNetworkSeriesQueryKey,
	getGetNetworkVersionQueryKey,
} from "#/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getUpdateNetworkMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import { storeDraft, storedDraft } from "#/test/draft";
import {
	capabilities,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
	networkPage,
	project,
	projectPage,
	version,
} from "#/test/fixtures";
import { serveIberiaWithBase } from "#/test/networks";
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

test("the network page shows its name, framework and version", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7" }),
		),
		getListNetworkVersionsMockHandler({
			items: [version(7, "Battery cost -18%")],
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

test("on storage that keeps one version, the network page names it the current version", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(capabilities("one version")),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "a1b2c3" }),
		),
		getListNetworkVersionsMockHandler({
			items: [version(1, "", { version_id: "a1b2c3" })],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(
		await screen.findByRole("link", { name: "Current version" }),
	).toBeVisible();
	expect(screen.queryByRole("link", { name: /^v1/ })).toBeNull();
});

test("the network page's framework sits beside the breadcrumbs, its version in the page, with no summary line", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				timesteps: ["2030-01-01T00:00", "2030-02-01T00:00"],
				component_counts: { generators: 32, buses: 2 },
			}),
		),
		getListNetworkVersionsMockHandler({
			items: [version(1, "", { version_id: "iberia-base-v1" })],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	const banner = within(await screen.findByRole("banner"));
	expect(await banner.findByRole("link", { name: "PyPSA" })).toBeVisible();
	expect(banner.getByRole("button", { name: "Network actions" })).toBeVisible();
	expect(
		await within(screen.getByRole("main")).findByRole("link", { name: /^v1/ }),
	).toBeVisible();
	expect(screen.queryByText(/timesteps, 2030-01-01T00:00 to/)).toBeNull();
	expect(screen.queryByText("2 buses, 32 generators")).toBeNull();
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

function arrangeComponents() {
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				component_counts: { buses: 2, generators: 4, lines: 0 },
			}),
		),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Line", "lines"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Generator", "generators"),
		),
		getListComponentsMockHandler(componentPage([])),
	);
}

test("the network page counts its components by type, each linking to its grid", async () => {
	// Arrange
	arrangeComponents();

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	const summary = within(
		await screen.findByRole("region", { name: "Components" }),
	);
	expect(
		await summary.findByRole("link", { name: /^Generator/ }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/components/generators",
	);
	expect(
		summary
			.getAllByRole("link")
			.map((link) => link.textContent?.match(/^\D+\d+/)?.[0]),
	).toEqual(["Bus2", "Generator4"]);
	expect(summary.queryByRole("link", { name: /^Line/ })).toBeNull();
});

test("Add component asks for a type, then opens that type's Add sheet", async () => {
	// Arrange
	arrangeComponents();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Add component" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Generator" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Add generator" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/Iberia 2035/networks/iberia-base/components/generators",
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
			items: [version(6, "Baseline")],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	const history = within(
		await screen.findByRole("region", { name: "History" }),
	);
	const current = within(
		within(await history.findByRole("list")).getAllByRole(
			"listitem",
		)[0] as HTMLElement,
	);
	expect(current.getByText("Unknown version")).toBeInTheDocument();
	expect(current.queryByText("Baseline")).not.toBeInTheDocument();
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

function describedBase(description: string) {
	const state = {
		stored: network("Iberia 2035", "iberia-base", {
			description,
			version_id: "v-1",
		}),
		sent: [] as { ifMatch: string | null; body: unknown }[],
		listings: 0,
		versionListings: 0,
	};
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(() => {
			state.listings += 1;
			return networkPage([state.stored]);
		}),
		getListNetworkVersionsMockHandler(() => {
			state.versionListings += 1;
			return { items: [] };
		}),
		http.get("*/projects/:project/networks/:name", () =>
			Response.json(state.stored),
		),
		getUpdateNetworkMockHandler(async ({ request }) => {
			const body = (await request.json()) as { description: string };
			state.sent.push({ ifMatch: request.headers.get("If-Match"), body });
			state.stored = { ...state.stored, ...body, version_id: "v-2" };
			return state.stored;
		}),
	);
	return state;
}

async function editDescription(current: string, next: string) {
	await userEvent.click(
		await screen.findByRole("button", {
			name: `Edit description: ${current}`,
		}),
	);
	await userEvent.clear(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard(`${next}{Enter}`);
}

test("the network page shows the network's description", async () => {
	// Arrange
	describedBase("Hourly ES+PT");

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Edit description: Hourly ES+PT",
		}),
	).toHaveTextContent("Hourly ES+PT");
});

test("a network with no description says so", async () => {
	// Arrange
	describedBase("");

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Edit description: No description",
		}),
	).toHaveTextContent("No description");
});

test("a description edit saves with the version's If-Match and shows the new value", async () => {
	// Arrange
	const state = describedBase("Hourly ES+PT");
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	const listingsBefore = state.listings;
	const versionListingsBefore = state.versionListings;

	// Act
	await editDescription("Hourly ES+PT", "Hourly, high VRE");

	// Assert
	expect(
		await screen.findByText("Changed the description of iberia-base."),
	).toBeInTheDocument();
	expect(state.sent).toEqual([
		{ ifMatch: '"v-1"', body: { description: "Hourly, high VRE" } },
	]);
	expect(
		screen.getByRole("button", { name: "Edit description: Hourly, high VRE" }),
	).toHaveTextContent("Hourly, high VRE");
	await waitFor(() => expect(state.listings).toBeGreaterThan(listingsBefore));
	await waitFor(() =>
		expect(state.versionListings).toBeGreaterThan(versionListingsBefore),
	);
});

test("a second edit sends the version the first one saved", async () => {
	// Arrange
	const state = describedBase("Hourly ES+PT");
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await editDescription("Hourly ES+PT", "Hourly, high VRE");
	await screen.findByRole("button", {
		name: "Edit description: Hourly, high VRE",
	});

	// Act
	await editDescription("Hourly, high VRE", "Daily");

	// Assert
	await screen.findByRole("button", { name: "Edit description: Daily" });
	expect(state.sent.map(({ ifMatch }) => ifMatch)).toEqual(['"v-1"', '"v-2"']);
});

test("an edit sends the version it was started on, though the network refreshed meanwhile", async () => {
	// Arrange
	const state = describedBase("Hourly ES+PT");
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Edit description: Hourly ES+PT",
		}),
	);
	state.stored = {
		...state.stored,
		description: "Their edit",
		version_id: "v-9",
	};
	await queryClient.refetchQueries({
		queryKey: getGetNetworkQueryKey("Iberia 2035", "iberia-base"),
	});

	// Act
	await userEvent.clear(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard("My edit{Enter}");

	// Assert
	await waitFor(() => expect(state.sent).toHaveLength(1));
	expect(state.sent[0]?.ifMatch).toBe('"v-1"');
});

test("a stale description edit shows the conflict with Reload", async () => {
	// Arrange
	describedBase("Hourly ES+PT");
	server.use(
		http.patch("*/projects/:project/networks/:name", () =>
			problemResponse(
				412,
				"precondition-failed",
				"network 'iberia-base' has moved past version v-1",
			),
		),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await editDescription("Hourly ES+PT", "Hourly, high VRE");

	// Assert
	expect(
		await screen.findByText("iberia-base changed since you opened it."),
	).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
	expect(
		screen.queryByText("network 'iberia-base' has moved past version v-1"),
	).not.toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Edit description: Hourly ES+PT" }),
	).toHaveTextContent("Hourly ES+PT");
});

test("Reload after a conflict shows the other person's edit", async () => {
	// Arrange
	const state = describedBase("Hourly ES+PT");
	server.use(
		http.patch("*/projects/:project/networks/:name", () =>
			problemResponse(412, "precondition-failed", "stale"),
		),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	state.stored = {
		...state.stored,
		description: "Their edit",
		version_id: "v-2",
	};
	await editDescription("Hourly ES+PT", "My edit");

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(await screen.findByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await screen.findByRole("button", { name: "Edit description: Their edit" }),
	).toHaveTextContent("Their edit");
	expect(screen.queryByText("My edit")).not.toBeInTheDocument();
});

test("a refused description edit says why and keeps the description", async () => {
	// Arrange
	describedBase("Hourly ES+PT");
	server.use(
		http.patch("*/projects/:project/networks/:name", () =>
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
	await editDescription("Hourly ES+PT", "Hourly, high VRE");

	// Assert
	expect(
		await screen.findByText("The warehouse is unreachable."),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Reload" }),
	).not.toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Edit description: Hourly ES+PT" }),
	).toHaveTextContent("Hourly ES+PT");
});

async function deleteFromHeader() {
	await userEvent.click(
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
	const state = serveIberiaWithBase();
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
	serveIberiaWithBase();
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
	const state = serveIberiaWithBase();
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
	serveIberiaWithBase();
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
	const state = serveIberiaWithBase();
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
	await userEvent.click(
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

function cacheComponentLists(
	queryClient: QueryClient,
	project: string,
	names: string[],
) {
	for (const name of names) {
		for (const type of ["buses", "techs"]) {
			queryClient.setQueryData(getListComponentsQueryKey(project, name, type), {
				version_id: "v1",
				items: [],
				total: 0,
				limit: 50,
				offset: 0,
			});
		}
	}
}

function cachedComponentListsOf(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	const lists = getListAllComponentsQueryKey(project, name)[0];
	return queryClient
		.getQueryCache()
		.findAll()
		.map(({ queryKey }) => String(queryKey[0]))
		.filter((key) => key.startsWith(lists));
}

test("deleting a network drops its cached component lists of every type, and only its own", async () => {
	// Arrange
	serveIberiaWithBase();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	cacheComponentLists(queryClient, "Iberia 2035", [
		"iberia-base",
		"iberia-highvre",
	]);

	// Act
	await deleteFromHeader();
	await screen.findByText("Deleted iberia-base.");

	// Assert
	expect(
		cachedComponentListsOf(queryClient, "Iberia 2035", "iberia-base"),
	).toEqual([]);
	expect(
		cachedComponentListsOf(queryClient, "Iberia 2035", "iberia-highvre"),
	).toHaveLength(2);
});

function timeAxisOf() {
	return within(screen.getByRole("region", { name: "Time axis" }));
}

test("the network page shows its time axis and how many input series it holds", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				timesteps: ["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"],
			}),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "iberia-base-v1",
			series: {
				generators: {
					p_max_pu: { solar: 3, wind: 3 },
				},
				loads: { p_set: { demand: 3 } },
			},
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Time axis" });

	// Assert
	const axis = timeAxisOf();
	expect(axis.getByText("3")).toBeInTheDocument();
	expect(axis.getByText("2030-01-01T00:00")).toBeInTheDocument();
	expect(axis.getByText("2030-01-01T02:00")).toBeInTheDocument();
	expect(await axis.findByText("3 held")).toBeInTheDocument();
});

test("a network with no time axis and no series says so", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { timesteps: [] }),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "iberia-base-v1",
			series: {},
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Time axis" });

	// Assert
	expect(
		timeAxisOf().getByText(
			"No time axis. A solve uses the one its framework sets.",
		),
	).toBeInTheDocument();
	expect(await timeAxisOf().findByText("None")).toBeInTheDocument();
});

function cacheSeriesReads(
	queryClient: QueryClient,
	project: string,
	names: string[],
) {
	for (const name of names) {
		queryClient.setQueryData(getGetNetworkSeriesQueryKey(project, name), {});
		queryClient.setQueryData(
			getGetNetworkSeriesQueryKey(project, name, { type: ["generators"] }),
			{},
		);
		queryClient.setQueryData(getGetNetworkSeriesIndexQueryKey(project, name), {
			version_id: "v1",
			series: {},
		});
		queryClient.setQueryData(
			getGetNetworkSeriesItemQueryKey(
				project,
				name,
				"generators",
				"p_max_pu",
				"solar",
			),
			{},
		);
		queryClient.setQueryData(
			getGetNetworkResultsQueryKey(project, name, { version: "v1" }),
			{},
		);
	}
}

function cachedReadsOf(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	const network = getGetNetworkQueryKey(project, name)[0];
	return queryClient
		.getQueryCache()
		.findAll()
		.map(({ queryKey }) => String(queryKey[0]))
		.filter(
			(key) =>
				key.startsWith(`${network}/series`) ||
				key.startsWith(`${network}/results`),
		);
}

test("deleting a network drops its cached series and results reads, and only its own", async () => {
	// Arrange
	serveIberiaWithBase();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Time axis" });
	cacheSeriesReads(queryClient, "Iberia 2035", [
		"iberia-base",
		"iberia-highvre",
	]);

	// Act
	await deleteFromHeader();
	await screen.findByText("Deleted iberia-base.");

	// Assert
	expect(cachedReadsOf(queryClient, "Iberia 2035", "iberia-base")).toEqual([]);
	expect(
		cachedReadsOf(queryClient, "Iberia 2035", "iberia-highvre"),
	).toHaveLength(5);
});

const DRAFTED = [
	{
		op: "update",
		type: "generators",
		name: "ES1-ccgt",
		patch: { p_nom: 3600 },
		before: { p_nom: 3300 },
	},
	{
		op: "update",
		type: "generators",
		name: "ES1-ocgt",
		patch: { p_nom: 900 },
		before: { p_nom: 800 },
	},
] as const;

test("the network page shows the draft bar with the change count when the network has a draft", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7" }),
		),
	);
	storeDraft([...DRAFTED], { baseVersion: "v-7" });

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(within(bar).getByText("2 unsaved changes")).toBeInTheDocument();
	expect(
		within(bar).getByRole("button", { name: "Save version…" }),
	).toBeInTheDocument();
	expect(
		within(bar).getByRole("button", { name: "Discard" }),
	).toBeInTheDocument();
});

test("the network page shows no draft bar without a draft", async () => {
	// Arrange
	server.use(getGetNetworkMockHandler(network("Iberia 2035", "iberia-base")));

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	await screen.findByRole("heading", { name: "iberia-base" });
	expect(
		screen.queryByRole("region", { name: "Draft" }),
	).not.toBeInTheDocument();
});

test("discarding from the network page's draft bar removes the draft and the bar", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7" }),
		),
	);
	storeDraft([...DRAFTED], { baseVersion: "v-7" });
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	const bar = await screen.findByRole("region", { name: "Draft" });

	// Act
	await userEvent.click(within(bar).getByRole("button", { name: "Discard" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Draft" }),
		).not.toBeInTheDocument(),
	);
	expect(storedDraft()).toBeNull();
});

function cacheReferrersAndVersion(
	queryClient: QueryClient,
	project: string,
	names: string[],
) {
	for (const name of names) {
		queryClient.setQueryData(
			referrersQueryOptions({ project, network: name, version: undefined }, [
				{ type: "buses", name: "ES1" },
			]).queryKey,
			{ version_id: "v1", components: [] },
		);
		queryClient.setQueryData(
			getGetNetworkVersionQueryKey(project, name, "v1"),
			{},
		);
	}
}

function cachedUnder(queryClient: QueryClient, project: string, name: string) {
	const network = getGetNetworkQueryKey(project, name)[0];
	return queryClient
		.getQueryCache()
		.findAll()
		.map(({ queryKey }) => String(queryKey[0]))
		.filter((key) => key === network || key.startsWith(`${network}/`));
}

test("deleting a network drops every cached read under it, and only its own", async () => {
	// Arrange
	serveIberiaWithBase();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Time axis" });
	cacheReferrersAndVersion(queryClient, "Iberia 2035", [
		"iberia-base",
		"iberia-base-2050",
	]);

	// Act
	await deleteFromHeader();
	await screen.findByText("Deleted iberia-base.");

	// Assert
	expect(cachedUnder(queryClient, "Iberia 2035", "iberia-base")).toEqual([]);
	expect(cachedUnder(queryClient, "Iberia 2035", "iberia-base-2050")).toEqual([
		"/projects/Iberia 2035/networks/iberia-base-2050/components:referrers",
		"/projects/Iberia 2035/networks/iberia-base-2050/versions/v1",
	]);
});

test("the network page's header shows the framework's name and links by the stored value", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { framework: "pypsa" }),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(await screen.findByRole("link", { name: "PyPSA" })).toHaveAttribute(
		"href",
		"/frameworks/pypsa",
	);
});
