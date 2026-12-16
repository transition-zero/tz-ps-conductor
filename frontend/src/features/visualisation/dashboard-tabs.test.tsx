import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getWriteNetworkViewMockHandler } from "@tz-ps-conductor/sdk/generated/views/views.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import {
	DEFAULT_DASHBOARDS,
	dashboardsServer,
	OBJECTIVE_CARD,
	OVERVIEW_CARDS,
	RESULTS_CARDS,
} from "@/test/dashboards";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const PAGE = "/projects/gb/networks/zonal/visualisation";

let current: Network;
let dashboards: ReturnType<typeof dashboardsServer>;

function serve(...names: string[]) {
	dashboards = dashboardsServer(
		names.map((name, index) => ({
			id: index === 0 ? "default" : `saved-${index}`,
			name,
			cards: [],
		})),
	);
	server.use(...dashboards.handlers);
}

beforeEach(() => {
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		results_run_id: null,
		timesteps: [],
		component_counts: {},
		constraints: [],
		derived_values: [],
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null ? current : { ...current, version_id: asked };
		}),
	);
	serve("Overview", "Dispatch", "Storage");
});

test("the tab's own address lands on the first dashboard's", async () => {
	// Act
	const { router } = await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	expect(
		await screen.findByRole("tab", { name: "Overview", selected: true }),
	).toBeVisible();
});

test("a dashboard's address opens that dashboard, on a version too", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation:
			"/projects/gb/networks/zonal/versions/v3/visualisation/saved-1",
	});

	// Assert
	expect(
		await screen.findByRole("tab", { name: "Dispatch", selected: true }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/gb/networks/zonal/versions/v3/visualisation/saved-1",
	);
});

test("an address that names no dashboard goes to the first and says so", async () => {
	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/gone`,
	});

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	expect(
		await screen.findByText("That dashboard no longer exists"),
	).toBeVisible();
});

const tab = (name: string) => screen.findByRole("tab", { name });
const tabNames = () =>
	screen.getAllByRole("tab").map((each) => each.textContent);

async function menu(name: string, item: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: `${name} dashboard menu` }),
	);
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

test("the tabs are a tablist in the server's order, the open one with a menu", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${PAGE}/saved-1` });

	// Assert
	const list = await screen.findByRole("tablist", { name: "Dashboards" });
	expect(
		within(list)
			.getAllByRole("tab")
			.map((each) => each.textContent),
	).toEqual(["Overview", "Dispatch", "Storage"]);
	expect(
		screen.getByRole("button", { name: "Dispatch dashboard menu" }),
	).toBeVisible();
	expect(
		screen.queryByRole("button", { name: "Overview dashboard menu" }),
	).toBeNull();
});

test("a click on a tab opens its dashboard", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(await tab("Storage"));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/saved-2`),
	);
	expect(await tab("Storage")).toHaveAttribute("aria-selected", "true");
});

test("Left, Right, Home and End move between the tabs", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	act(() => screen.getByRole("tab", { name: "Overview" }).focus());

	// Act and assert
	await userEvent.keyboard("{ArrowRight}");
	expect(screen.getByRole("tab", { name: "Dispatch" })).toHaveFocus();
	await userEvent.keyboard("{End}");
	expect(screen.getByRole("tab", { name: "Storage" })).toHaveFocus();
	await userEvent.keyboard("{ArrowLeft}");
	expect(screen.getByRole("tab", { name: "Dispatch" })).toHaveFocus();
	await userEvent.keyboard("{Home}");
	expect(screen.getByRole("tab", { name: "Overview" })).toHaveFocus();
});

test("New dashboard adds Dashboard 2 with no cards, opens it and puts its name into rename", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "New dashboard" }),
	);

	// Assert
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	expect(field).toHaveValue("Dashboard 2");
	expect(field).toHaveFocus();
	expect(dashboards.state.requests).toEqual([
		expect.objectContaining({
			method: "POST",
			body: { name: "Dashboard 2", cards: [], needs_results: false },
		}),
	]);
	expect(router.state.location.pathname).toBe(`${PAGE}/d1`);
	expect(await screen.findByText("No cards yet")).toBeVisible();
});

test("a new dashboard takes the lowest number no dashboard holds", async () => {
	// Arrange
	serve("Overview", "dashboard 2", "Dashboard 4");
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "New dashboard" }),
	);

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "Dashboard name" }),
	).toHaveValue("Dashboard 3");
});

test("a double click renames a tab in place: Enter saves and Escape cancels", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.dblClick(await tab("Overview"));
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	await userEvent.clear(field);
	await userEvent.type(field, "  Summary {Enter}");

	// Assert
	expect(await tab("Summary")).toBeVisible();
	expect(dashboards.state.requests).toEqual([
		expect.objectContaining({
			method: "PUT",
			dashboard: "default",
			body: { name: "Summary", cards: [], needs_results: false },
			ifMatch: '"r1"',
		}),
	]);

	// Act
	await userEvent.dblClick(await tab("Summary"));
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Dashboard name" }),
		"x{Escape}",
	);

	// Assert
	expect(await tab("Summary")).toBeVisible();
	expect(dashboards.state.requests).toHaveLength(1);
});

// Holds every dashboard write until the returned function is called; the server then
// answers as it would have.
async function renameTo(from: string, to: string) {
	await userEvent.dblClick(await tab(from));
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	await userEvent.clear(field);
	await userEvent.type(field, `${to}{Enter}`);
}

test("a renamed tab shows its new name at once and keeps it while the save is in flight", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const writing = dashboards.hold("PUT");

	// Act
	await renameTo("Overview", "Summary");

	// Assert
	try {
		await writing.arrived;
		expect(await tab("Summary")).toHaveAttribute("aria-selected", "true");
		expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull();
		expect(dashboards.state.dashboards[0]?.name).toBe("Overview");
	} finally {
		writing.release();
	}
	await waitFor(() =>
		expect(dashboards.state.dashboards[0]?.name).toBe("Summary"),
	);
	expect(await tab("Summary")).toBeVisible();
});

test("a rename the server refuses for another reason puts the old name back, and Try again renames", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	server.use(
		getWriteNetworkViewMockHandler(
			() => {
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Down",
						status: 503,
						detail: "The store is away.",
					},
					{
						status: 503,
						headers: { "content-type": "application/problem+json" },
					},
				);
			},
			{ once: true },
		),
	);

	// Act
	await renameTo("Overview", "Summary");

	// Assert
	expect(await screen.findByText("The dashboard was not saved")).toBeVisible();
	expect(await tab("Overview")).toBeVisible();
	expect(screen.queryByRole("textbox", { name: "Dashboard name" })).toBeNull();
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(await tab("Summary")).toBeVisible();
	await waitFor(() =>
		expect(dashboards.state.dashboards[0]?.name).toBe("Summary"),
	);
});

test("a rename after the dashboard changed elsewhere shows the notice", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await tab("Overview");
	dashboards.state.dashboards = dashboards.state.dashboards.map((each) =>
		each.id === "default" ? { ...each, revision: "elsewhere" } : each,
	);

	// Act
	await renameTo("Overview", "Summary");

	// Assert
	expect(
		await screen.findByText("This dashboard changed elsewhere."),
	).toBeVisible();
	expect(dashboards.state.dashboards[0]?.name).toBe("Overview");
});

test("renaming to a name in use keeps the field open and says why", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await menu("Overview", "Rename");
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	await waitFor(() => expect(field).toHaveFocus());
	await userEvent.clear(field);
	await userEvent.type(field, "dispatch{Enter}");

	// Assert
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent("Another dashboard has this name");
	// The tabs scroll, and would clip it.
	expect(
		screen.getByRole("tablist", { name: "Dashboards" }).contains(alert),
	).toBe(false);
	const reopened = screen.getByRole("textbox", { name: "Dashboard name" });
	expect(reopened).toHaveAccessibleDescription(
		"Another dashboard has this name",
	);
	expect(reopened).toHaveValue("dispatch");
	expect(reopened).toBeInvalid();
	expect(dashboards.state.dashboards[0]?.name).toBe("Overview");
	await userEvent.keyboard("{Escape}");
	expect(await tab("Overview")).toBeVisible();
});

const title = () =>
	screen.findByRole("button", { description: /Edit Dashboard name/ });

test("the page title names the open dashboard, which a click renames: Enter saves, Escape cancels, and the tab follows", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	expect(await title()).toHaveAccessibleName("Overview");
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
		"Visualisation",
	);

	// Act
	await userEvent.click(await title());
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	await waitFor(() => expect(field).toHaveFocus());
	await userEvent.clear(field);
	await userEvent.type(field, "  Summary {Enter}");

	// Assert
	expect(await tab("Summary")).toBeVisible();
	expect(await title()).toHaveTextContent("Summary");
	await waitFor(() =>
		expect(dashboards.state.dashboards[0]?.name).toBe("Summary"),
	);

	// Act
	await userEvent.click(await title());
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Dashboard name" }),
		"x{Escape}",
	);

	// Assert
	expect(await title()).toHaveTextContent("Summary");
	expect(dashboards.state.requests).toHaveLength(1);
});

test("a tab renamed shows its new name in the page title", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await renameTo("Overview", "Summary");

	// Assert
	expect(await title()).toHaveTextContent("Summary");
});

test("a title renamed to a name in use keeps the field open and says why", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(await title());
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	await userEvent.clear(field);
	await userEvent.type(field, "dispatch{Enter}");

	// Assert
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent("Another dashboard has this name");
	// The tabs scroll, and would clip it.
	expect(
		screen.getByRole("tablist", { name: "Dashboards" }).contains(alert),
	).toBe(false);
	const reopened = screen.getByRole("textbox", { name: "Dashboard name" });
	expect(reopened).toHaveAccessibleDescription(
		"Another dashboard has this name",
	);
	expect(reopened).toHaveValue("dispatch");
	expect(reopened).toBeInvalid();
	expect(await tab("Overview")).toBeVisible();
});

test("a title rename the server refuses for another reason puts the old name back, with Try again", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	server.use(
		getWriteNetworkViewMockHandler(
			() => {
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Down",
						status: 503,
						detail: "The store is away.",
					},
					{
						status: 503,
						headers: { "content-type": "application/problem+json" },
					},
				);
			},
			{ once: true },
		),
	);

	// Act
	await userEvent.click(await title());
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	await userEvent.clear(field);
	await userEvent.type(field, "Summary{Enter}");

	// Assert
	expect(await screen.findByText("The dashboard was not saved")).toBeVisible();
	expect(await title()).toHaveTextContent("Overview");
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(await title()).toHaveTextContent("Summary");
	await waitFor(() =>
		expect(dashboards.state.dashboards[0]?.name).toBe("Summary"),
	);
});

test("Duplicate posts a copy named for the dashboard and opens it", async () => {
	// Arrange
	dashboards = dashboardsServer([
		{ id: "default", name: "Overview", cards: [OBJECTIVE_CARD] },
	]);
	server.use(...dashboards.handlers);
	const { router } = await renderWithRouter({ initialLocation: PAGE });

	// Act
	await menu("Overview", "Duplicate");

	// Assert
	expect(
		await screen.findByRole("tab", { name: "Overview copy", selected: true }),
	).toBeVisible();
	expect(dashboards.state.requests).toEqual([
		expect.objectContaining({
			method: "POST",
			body: {
				name: "Overview copy",
				cards: [OBJECTIVE_CARD],
				needs_results: false,
			},
		}),
	]);
	expect(router.state.location.pathname).toBe(`${PAGE}/d1`);
});

test("Move left and Move right reorder the tabs, and are off at the ends", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${PAGE}/saved-1` });

	// Act
	await menu("Dispatch", "Move left");

	// Assert
	await waitFor(() =>
		expect(tabNames()).toEqual(["Dispatch", "Overview", "Storage"]),
	);
	expect(dashboards.state.requests.at(-1)).toEqual(
		expect.objectContaining({
			method: "POST",
			body: { ids: ["saved-1", "default", "saved-2"] },
		}),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Dispatch dashboard menu" }),
	);
	expect(
		await screen.findByRole("menuitem", { name: "Move left" }),
	).toHaveAttribute("aria-disabled", "true");

	// Act
	await userEvent.click(screen.getByRole("menuitem", { name: "Move right" }));
	await menu("Dispatch", "Move right");

	// Assert
	await waitFor(() =>
		expect(tabNames()).toEqual(["Overview", "Storage", "Dispatch"]),
	);
	expect(dashboards.state.requests.at(-1)?.body).toEqual({
		ids: ["default", "saved-2", "saved-1"],
	});
	await userEvent.click(
		screen.getByRole("button", { name: "Dispatch dashboard menu" }),
	);
	expect(
		await screen.findByRole("menuitem", { name: "Move right" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("Delete removes the dashboard, moves to the tab on its left, and Undo brings it back in its place", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/saved-1`,
	});

	// Act
	await menu("Dispatch", "Delete");

	// Assert
	await waitFor(() => expect(tabNames()).toEqual(["Overview", "Storage"]));
	expect(router.state.location.pathname).toBe(`${PAGE}/default`);
	expect(dashboards.state.dashboards.map(({ name }) => name)).toEqual([
		"Overview",
		"Storage",
	]);
	expect(await screen.findByText("Deleted Dispatch")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(tabNames()).toEqual(["Overview", "Dispatch", "Storage"]),
	);
	expect(dashboards.state.dashboards.map(({ name }) => name)).toEqual([
		"Overview",
		"Dispatch",
		"Storage",
	]);
	expect(
		await screen.findByRole("tab", { name: "Dispatch", selected: true }),
	).toBeVisible();
});

test("the only dashboard cannot be deleted", async () => {
	// Arrange
	serve("Overview");
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Overview dashboard menu" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Delete" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("Restore default shows only on a starting view once its cards were edited, and puts them back", async () => {
	// Arrange
	dashboards = dashboardsServer([
		...DEFAULT_DASHBOARDS.map((each) => ({ ...each, cards: [] })),
		{ id: "saved-1", name: "Mine", cards: [] },
	]);
	server.use(...dashboards.handlers, getQueryNetworkValuesMockHandler());
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await menu("Overview", "Restore default");

	// Assert
	await waitFor(() =>
		expect(
			screen.getByText(`${OVERVIEW_CARDS.length} cards · Saved`),
		).toBeVisible(),
	);
	expect(dashboards.state.requests).toEqual([
		{
			method: "PUT",
			dashboard: "default",
			body: {
				name: "Overview",
				cards: OVERVIEW_CARDS,
				needs_results: false,
				layout: "default",
			},
			ifMatch: '"r1"',
		},
	]);
	await userEvent.click(
		screen.getByRole("button", { name: "Overview dashboard menu" }),
	);
	await screen.findByRole("menuitem", { name: "Rename" });
	expect(
		screen.queryByRole("menuitem", { name: "Restore default" }),
	).toBeNull();
	await userEvent.keyboard("{Escape}");
	await userEvent.click(await tab("Mine"));
	await userEvent.click(
		await screen.findByRole("button", { name: "Mine dashboard menu" }),
	);
	await screen.findByRole("menuitem", { name: "Rename" });
	expect(
		screen.queryByRole("menuitem", { name: "Restore default" }),
	).toBeNull();
});

test("Restore default on Results puts back its run facts, formula metrics and charts", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	dashboards = dashboardsServer(
		DEFAULT_DASHBOARDS.map((each) => ({ ...each, cards: [] })),
	);
	// The restored cards draw; what they read is not under test.
	server.use(
		...dashboards.handlers,
		getGetRunMockHandler(),
		getQueryNetworkValuesMockHandler(),
	);
	await renderWithRouter({ initialLocation: `${PAGE}/results` });

	// Act
	await menu("Results", "Restore default");

	// Assert
	await waitFor(() =>
		expect(
			dashboards.state.dashboards
				.find(({ id }) => id === "results")
				?.cards.map(({ id, kind }) => [id, kind]),
		).toEqual(RESULTS_CARDS.map(({ id, kind }) => [id, kind])),
	);
	expect(dashboards.state.requests.at(-1)?.body).toEqual(
		expect.objectContaining({ name: "Results" }),
	);
});

test("four buttons scroll the tabs once they do not fit", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const list = await screen.findByRole("tablist", { name: "Dashboards" });
	expect(screen.queryByRole("button", { name: "Next dashboard" })).toBeNull();
	const scrolled = vi.fn();
	list.scrollTo = scrolled as typeof list.scrollTo;
	Object.defineProperties(list, {
		scrollWidth: { value: 900, configurable: true },
		clientWidth: { value: 300, configurable: true },
		scrollLeft: { value: 200, configurable: true },
	});

	// Act
	await userEvent.click(screen.getByRole("button", { name: "New dashboard" }));

	// Assert
	for (const [name, left] of [
		["First dashboard", 0],
		["Previous dashboard", 50],
		["Next dashboard", 350],
		["Last dashboard", 900],
	] as const) {
		await userEvent.click(await screen.findByRole("button", { name }));
		expect(scrolled).toHaveBeenLastCalledWith(
			expect.objectContaining({ left }),
		);
	}
});

test("the bar says Saved with the dashboard's card count", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	// Drag and drop adds status regions of its own when it is ready.
	expect(await screen.findByText("0 cards · Saved")).toHaveAttribute(
		"role",
		"status",
	);
});

function serveWithResults(...names: string[]) {
	dashboards = dashboardsServer([
		{ id: "default", name: "Overview", cards: [] },
		{ id: "results", name: "Results", cards: [], needs_results: true },
		...names.map((name, index) => ({
			id: `saved-${index + 1}`,
			name,
			cards: [],
		})),
	]);
	// A solved version's run summary reads its run.
	server.use(...dashboards.handlers, getGetRunMockHandler());
}

test("on a version with no solve the Results tab is hidden, and shows once the version holds one", async () => {
	// Arrange
	serveWithResults();
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await tab("Overview");
	expect(tabNames()).toEqual(["Overview"]);

	// Act
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await waitFor(() => expect(tabNames()).toEqual(["Overview", "Results"]));
});

test("an address naming the hidden Results opens the first dashboard shown, and says nothing was deleted", async () => {
	// Arrange
	serveWithResults();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/results`,
	});

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	expect(screen.queryByText("That dashboard no longer exists")).toBeNull();
});

test("moving a tab on a version with no solve keeps the hidden Results where it was", async () => {
	// Arrange
	serveWithResults("Dispatch");
	await renderWithRouter({ initialLocation: `${PAGE}/saved-1` });
	await tab("Dispatch");

	// Act
	await menu("Dispatch", "Move left");

	// Assert
	await waitFor(() =>
		expect(dashboards.state.requests).toEqual([
			expect.objectContaining({
				method: "POST",
				body: { ids: ["saved-1", "results", "default"] },
			}),
		]),
	);
});

test("Duplicate and Undo after Delete keep a dashboard's need for results", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	serveWithResults();
	await renderWithRouter({ initialLocation: `${PAGE}/results` });
	await tab("Results");

	// Act
	await menu("Results", "Duplicate");
	await tab("Results copy");
	await menu("Results copy", "Delete");
	await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(
			dashboards.state.dashboards.map(({ name, needs_results }) => [
				name,
				needs_results,
			]),
		).toEqual([
			["Overview", false],
			["Results", true],
			["Results copy", true],
		]),
	);
	expect(
		dashboards.state.requests
			.filter(({ method }) => method === "POST")
			.map(({ body }) => body),
	).toEqual([
		{ name: "Results copy", cards: [], needs_results: true },
		{ name: "Results copy", cards: [], needs_results: true },
	]);
});

const KEEP_ONE = "Keep one dashboard that shows before a solve";

async function deleteItem(name: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: `${name} dashboard menu` }),
	);
	return screen.findByRole("menuitem", { name: "Delete" });
}

test("the last dashboard that shows before a solve cannot be deleted, and says why", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	serveWithResults();
	await renderWithRouter({ initialLocation: `${PAGE}/default` });

	// Act
	const overview = await deleteItem("Overview");

	// Assert
	expect(overview).toHaveAttribute("aria-disabled", "true");
	expect(overview).toHaveAccessibleDescription(KEEP_ONE);
	expect(within(overview).getByTitle(KEEP_ONE)).toBeVisible();
});

test("a dashboard that needs results can be deleted beside the last one shown before a solve", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	serveWithResults();
	await renderWithRouter({ initialLocation: `${PAGE}/results` });

	// Act
	const results = await deleteItem("Results");

	// Assert
	expect(results).not.toHaveAttribute("aria-disabled", "true");
	expect(results).not.toHaveAccessibleDescription(KEEP_ONE);
});

test("with two dashboards that show before a solve, either can be deleted", async () => {
	// Arrange
	serve("Overview", "Dispatch");
	await renderWithRouter({ initialLocation: `${PAGE}/default` });

	// Act
	const overview = await deleteItem("Overview");

	// Assert
	expect(overview).not.toHaveAttribute("aria-disabled", "true");
	await userEvent.keyboard("{Escape}");
	await userEvent.click(await tab("Dispatch"));
	expect(await deleteItem("Dispatch")).not.toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("a renamed last dashboard shown before a solve is still kept", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	dashboards = dashboardsServer([
		{ id: "default", name: "Summary", cards: [] },
		{ id: "results", name: "Results", cards: [], needs_results: true },
	]);
	server.use(...dashboards.handlers, getGetRunMockHandler());
	await renderWithRouter({ initialLocation: `${PAGE}/default` });

	// Act
	const summary = await deleteItem("Summary");

	// Assert
	expect(summary).toHaveAttribute("aria-disabled", "true");
	expect(summary).toHaveAccessibleDescription(KEEP_ONE);
});

const changes = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) =>
		[
			"dashboard_added",
			"dashboard_duplicated",
			"dashboard_renamed",
			"dashboard_reordered",
			"dashboard_deleted",
			"dashboard_delete_undone",
			"dashboard_defaults_restored",
		].includes(event),
	);

test("a click on a tab sends dashboard_opened, saying whether it is a starting view and how many there are", async () => {
	// Arrange
	const track = startUserpilot();
	dashboards = dashboardsServer([
		...DEFAULT_DASHBOARDS.map((each) => ({ ...each, cards: [] })),
		{ id: "saved-1", name: "Mine", cards: [] },
	]);
	server.use(...dashboards.handlers);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(await tab("Mine"));
	await userEvent.click(await tab("Overview"));

	// Assert
	expect(
		track.mock.calls.filter(([event]) => event === "dashboard_opened"),
	).toEqual([
		["dashboard_opened", { default: "no", dashboards: 2 }],
		["dashboard_opened", { default: "yes", dashboards: 2 }],
	]);
});

test("New dashboard sends dashboard_added, and a rename by double click says so", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "New dashboard" }),
	);
	await userEvent.keyboard("{Escape}");

	// Act
	await renameTo("Dispatch", "Flows");

	// Assert
	await waitFor(() =>
		expect(changes(track)).toEqual([
			["dashboard_added"],
			["dashboard_renamed", { via: "double_click" }],
		]),
	);
});

test("Rename from the menu sends dashboard_renamed from the menu, and a title rename from the title", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: PAGE });
	await menu("Overview", "Rename");
	const field = await screen.findByRole("textbox", { name: "Dashboard name" });
	await waitFor(() => expect(field).toHaveFocus());
	await userEvent.clear(field);
	await userEvent.type(field, "Summary{Enter}");
	await waitFor(() => expect(changes(track)).toHaveLength(1));

	// Act
	await userEvent.click(await title());
	const again = await screen.findByRole("textbox", { name: "Dashboard name" });
	await waitFor(() => expect(again).toHaveFocus());
	await userEvent.clear(again);
	await userEvent.type(again, "Totals{Enter}");

	// Assert
	await waitFor(() =>
		expect(changes(track)).toEqual([
			["dashboard_renamed", { via: "menu" }],
			["dashboard_renamed", { via: "title" }],
		]),
	);
});

test("a rename the server refuses sends no dashboard_renamed", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await renameTo("Overview", "Dispatch");

	// Assert
	expect(
		await screen.findByText("Another dashboard has this name"),
	).toBeVisible();
	expect(changes(track)).toEqual([]);
});

test("Move right, Duplicate, Delete and its Undo each send their own event", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: `${PAGE}/saved-1` });

	// Act
	await menu("Dispatch", "Move right");
	await waitFor(() =>
		expect(tabNames()).toEqual(["Overview", "Storage", "Dispatch"]),
	);
	await menu("Dispatch", "Duplicate");
	await screen.findByRole("tab", { name: "Dispatch copy", selected: true });
	await menu("Dispatch copy", "Delete");
	await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(changes(track)).toEqual([
			["dashboard_reordered", { via: "menu" }],
			["dashboard_duplicated"],
			["dashboard_deleted"],
			["dashboard_delete_undone"],
		]),
	);
});

test("Restore default sends dashboard_defaults_restored", async () => {
	// Arrange
	const track = startUserpilot();
	dashboards = dashboardsServer(
		DEFAULT_DASHBOARDS.map((each) => ({ ...each, cards: [] })),
	);
	server.use(...dashboards.handlers, getQueryNetworkValuesMockHandler());
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await menu("Overview", "Restore default");

	// Assert
	await waitFor(() =>
		expect(changes(track)).toEqual([["dashboard_defaults_restored"]]),
	);
});
