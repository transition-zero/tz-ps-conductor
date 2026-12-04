import { QueryClient } from "@tanstack/react-query";
import type { ViewWrite } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkViewPresetsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListNetworkViewsQueryKey } from "@tz-ps-conductor/sdk/generated/views/views";
import { getWriteNetworkViewMockHandler } from "@tz-ps-conductor/sdk/generated/views/views.msw";
import { HttpResponse } from "msw";

import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { SAVE_PAUSE } from "@/features/visualisation/constants";
import {
	type DashboardList,
	dashboardsQueryOptions,
} from "@/features/visualisation/dashboards";
import type { Card } from "@/features/visualisation/model";
import {
	dashboardActions,
	useDashboardSaves,
} from "@/features/visualisation/use-dashboards";
import { readPanel } from "@/features/visualisation/views";

import {
	dashboardsServer,
	INPUT_CARDS,
	OVERVIEW_CARDS,
} from "@/test/dashboards";
import {
	renderWithQuery,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "@/test/render";
import { server } from "@/test/server";
import { Toaster } from "@/ui/toast";

const PAGE = "/projects/gb/networks/zonal/visualisation";

let dashboards: ReturnType<typeof dashboardsServer>;

beforeEach(() => {
	dashboards = dashboardsServer([
		{ id: "default", name: "Overview", cards: [] },
	]);
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({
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
			}),
		),
		// The starting cards draw; what they read is not under test.
		getQueryNetworkValuesMockHandler(),
		...dashboards.handlers,
	);
});

const writes = () =>
	dashboards.state.requests.filter(({ method }) => method === "PUT");

// The editor takes typing at its own selection once it has the focus; a click would
// measure the page.
async function writeMarkdown(text: string) {
	const box = await screen.findByRole("textbox", { name: "New Markdown" });
	await waitFor(() => expect(box).toHaveFocus());
	await userEvent.type(box, text, { skipClick: true });
}

async function addMarkdown(heading: string) {
	const [add] = await screen.findAllByRole("button", { name: "Add card" });
	await userEvent.click(add as HTMLElement);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /^Markdown/ }),
	);
	await writeMarkdown(`# ${heading}`);
	await userEvent.click(screen.getByRole("button", { name: /^Add to / }));
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: /^Add to / })).toBeNull(),
	);
}

async function addTwoCards() {
	await addMarkdown("First");
	await addMarkdown("Second");
}

/**
 * Holds every save pause until the returned call ends them, however long the test takes.
 * A faked clock would also stop the timers the testing library waits on.
 */
function holdSavePauses() {
	const { setTimeout: set, clearTimeout: clear } = globalThis;
	const pending = new Map<unknown, () => void>();
	const setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
		run: () => void,
		ms?: number,
	) => {
		if (ms !== SAVE_PAUSE) return set(run, ms);
		const handle = set(() => {}, 2 ** 30);
		pending.set(handle, run);
		return handle;
	}) as typeof setTimeout);
	const clearSpy = vi
		.spyOn(globalThis, "clearTimeout")
		.mockImplementation((handle) => {
			pending.delete(handle);
			clear(handle);
		});
	const end = () => {
		setSpy.mockRestore();
		clearSpy.mockRestore();
		for (const [handle, run] of pending) {
			clear(handle as ReturnType<typeof setTimeout>);
			run();
		}
		pending.clear();
	};
	onTestFinished(end);
	return end;
}

test("changes made together are saved once, on the revision last read, and the bar says so", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByText("0 cards · Saved");
	const endPauses = holdSavePauses();

	// Act
	await addTwoCards();
	expect(screen.getByText("Saving…")).toBeVisible();
	expect(writes()).toEqual([]);
	endPauses();

	// Assert
	expect(await screen.findByText("2 cards · Saved")).toBeVisible();
	expect(writes()).toEqual([
		expect.objectContaining({ dashboard: "default", ifMatch: '"r1"' }),
	]);
	expect(dashboards.state.dashboards[0]?.cards).toHaveLength(2);
});

test("a dashboard changed elsewhere stops saving until Reload shows the server's copy", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByText("0 cards · Saved");
	dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
		...each,
		revision: "elsewhere",
		cards: [],
		name: "Overview",
	}));

	// Act
	await addTwoCards();

	// Assert
	expect(
		await screen.findByText("This dashboard changed elsewhere."),
	).toBeVisible();
	await addMarkdown("Third");
	await new Promise((resolve) => setTimeout(resolve, 700));
	expect(writes()).toHaveLength(1);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Reload" }));

	// Assert
	expect(await screen.findByText("0 cards · Saved")).toBeVisible();
	expect(screen.queryByText("This dashboard changed elsewhere.")).toBeNull();
	expect(writes()).toHaveLength(1);
});

test("Overwrite with mine saves this browser's copy over the server's", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByText("0 cards · Saved");
	dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
		...each,
		revision: "elsewhere",
	}));
	await addTwoCards();
	await screen.findByText("This dashboard changed elsewhere.");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Overwrite with mine" }),
	);

	// Assert
	expect(await screen.findByText("2 cards · Saved")).toBeVisible();
	expect(writes().at(-1)).toEqual(
		expect.objectContaining({ ifMatch: '"elsewhere"' }),
	);
	expect(dashboards.state.dashboards[0]?.cards).toHaveLength(2);
	expect(screen.queryByText("This dashboard changed elsewhere.")).toBeNull();
});

test("a save refused for another reason keeps the change on screen and offers Retry", async () => {
	// Arrange
	server.use(
		getWriteNetworkViewMockHandler(() => {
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
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await addTwoCards();

	// Assert
	expect(await screen.findByText("The dashboard was not saved")).toBeVisible();
	expect(await screen.findByText("Not saved")).toBeVisible();
	server.use(...dashboards.handlers);
	await userEvent.click(screen.getByRole("button", { name: "Retry" }));
	await waitFor(() =>
		expect(dashboards.state.dashboards[0]?.cards).toHaveLength(2),
	);
	expect(await screen.findByText("2 cards · Saved")).toBeVisible();
});

const STARTING = {
	overview: { name: "Overview", needs_results: false, layout: "default" },
	results: { name: "Results", needs_results: true, layout: "results" },
};

test("a network that has saved nothing shows its starting views and writes nothing", async () => {
	// Arrange
	dashboards = dashboardsServer([]);
	server.use(...dashboards.handlers);

	// Act
	const { router } = await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByText(`${OVERVIEW_CARDS.length} cards · Saved`),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(`${PAGE}/default`);
	expect(
		screen.getByRole("tab", { name: "Overview", selected: true }),
	).toBeVisible();
	expect(dashboards.state.requests).toEqual([]);
});

test("the first change saves the starting views in order, then the change, and the address follows", async () => {
	// Arrange
	dashboards = dashboardsServer([]);
	server.use(...dashboards.handlers);
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByText(`${OVERVIEW_CARDS.length} cards · Saved`);
	const endPauses = holdSavePauses();

	// Act
	await addTwoCards();
	endPauses();

	// Assert
	expect(
		await screen.findByText(`${OVERVIEW_CARDS.length + 2} cards · Saved`),
	).toBeVisible();
	expect(dashboards.state.requests).toEqual([
		expect.objectContaining({
			method: "POST",
			body: { ...STARTING.overview, cards: OVERVIEW_CARDS },
		}),
		expect.objectContaining({
			method: "POST",
			body: expect.objectContaining(STARTING.results),
		}),
		expect.objectContaining({
			method: "PUT",
			dashboard: "d1",
			ifMatch: '"r1"',
		}),
	]);
	const [first] = dashboards.state.sent as ViewWrite[];
	expect(
		first?.panels.find(({ id }) => id === "capacity-by-bus")?.query?.group_by,
	).toEqual(["bus", "carrier"]);
	expect(dashboards.state.dashboards.map(({ id }) => id)).toEqual(["d1", "d2"]);
	expect(dashboards.state.dashboards[0]?.cards).toHaveLength(
		OVERVIEW_CARDS.length + 2,
	);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/d1`),
	);
	expect(screen.queryByText("That dashboard no longer exists")).toBeNull();
});

test("an encoded link to a card on a starting view opens the view saved from it", async () => {
	// Arrange
	dashboards = dashboardsServer([
		{ id: "d1", name: "Summary", cards: OVERVIEW_CARDS, layout: "default" },
	]);
	server.use(...dashboards.handlers);

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/%64efault/cards/demand-by-bus?tab=filters`,
	});

	// Assert
	await waitFor(() =>
		expect(router.state.location.href).toBe(
			`${PAGE}/d1/cards/demand-by-bus?tab=filters`,
		),
	);
});

test("the starting Results of an unsolved network opens Overview", async () => {
	// Arrange
	dashboards = dashboardsServer([]);
	server.use(...dashboards.handlers);

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/results`,
	});

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	expect(
		await screen.findByRole("tab", { name: "Overview", selected: true }),
	).toBeVisible();
});

test("a link to a starting view, and to a card on it, opens the view saved from it", async () => {
	// Arrange
	dashboards = dashboardsServer([
		{ id: "d1", name: "Summary", cards: INPUT_CARDS, layout: "default" },
		{ id: "d2", cards: [], ...STARTING.results },
	]);
	server.use(...dashboards.handlers);

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/default/cards/demand?tab=filters`,
	});

	// Assert
	await waitFor(() =>
		expect(router.state.location.href).toBe(
			`${PAGE}/d1/cards/demand?tab=filters`,
		),
	);
	// The editor is open over the dashboard, so its tabs are hidden from the tree.
	expect(
		await screen.findByRole("tab", {
			name: "Summary",
			selected: true,
			hidden: true,
		}),
	).toBeInTheDocument();
	expect(screen.queryByText("That dashboard no longer exists")).toBeNull();
});

test("a card this build cannot read keeps its place and is saved back as it came", async () => {
	// Arrange
	const later = {
		id: "later",
		query: null,
		display: { v: 2, kind: "map", cols: 6, rows: 3, title: "Buses" },
	};
	dashboards = dashboardsServer([
		{ id: "default", name: "Overview", cards: [readPanel(later)] },
	]);
	server.use(...dashboards.handlers);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await addMarkdown("First");

	// Assert
	expect(
		screen.getByText("This card needs a newer version of Conductor."),
	).toBeVisible();
	expect(screen.getByText("Buses")).toBeVisible();
	await waitFor(() => expect(writes()).toHaveLength(1));
	expect(
		dashboards.state.dashboards[0]?.cards.map((card) =>
			card.kind === "unreadable" ? card.panel : card.kind,
		),
	).toEqual([later, "markdown"]);
});

describe("writes to one dashboard", () => {
	const CARD = { ...(INPUT_CARDS[0] as Card), id: "added" };
	const addCard = (cards: readonly Card[]) => [...cards, CARD];

	async function actionsOn(items: Parameters<typeof dashboardsServer>[0]) {
		dashboards = dashboardsServer(items);
		server.use(...dashboards.handlers);
		useDashboardSaves.setState({ unsaved: {} });
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		await queryClient.fetchQuery(dashboardsQueryOptions("gb", "zonal"));
		await queryClient.fetchQuery(
			getListFrameworkViewPresetsQueryOptions("pypsa"),
		);
		const listed = () =>
			queryClient.getQueryData<DashboardList>(
				getListNetworkViewsQueryKey("gb", "zonal"),
			)?.items ?? [];
		return {
			actions: dashboardActions(queryClient, "gb", "zonal", "pypsa"),
			queryClient,
			listed,
		};
	}
	const settled = () =>
		waitFor(() => expect(useDashboardSaves.getState().unsaved).toEqual({}));
	const stored = (id: string) =>
		dashboards.state.dashboards.find((each) => each.id === id);

	test("a first save the server stops part way keeps the change, and creates only the views still missing", async () => {
		// Arrange
		const { actions, queryClient, listed } = await actionsOn([]);
		// The second and third: the change moved to Overview tries once more.
		dashboards.refuse("POST", 503, 1);
		dashboards.refuse("POST", 503);
		renderWithQuery(<Toaster />);

		// Act
		actions.change("default", addCard);
		expect(
			await screen.findByText("The dashboard was not saved"),
		).toBeVisible();
		expect(listed().map(({ id }) => id)).toEqual(["d1", "results"]);
		await queryClient.refetchQueries({
			queryKey: getListNetworkViewsQueryKey("gb", "zonal"),
		});
		expect(listed().map(({ id }) => id)).toEqual(["d1"]);
		await userEvent.click(screen.getByRole("button", { name: "Retry" }));

		// Assert
		await settled();
		expect(dashboards.state.requests.map(({ method }) => method)).toEqual([
			"POST",
			"POST",
			"POST",
			"POST",
			"PUT",
		]);
		expect(dashboards.state.requests.at(-1)).toEqual(
			expect.objectContaining({ dashboard: "d1", ifMatch: '"r1"' }),
		);
		expect(dashboards.state.dashboards.map(({ name }) => name)).toEqual([
			"Overview",
			"Results",
		]);
		expect(stored("d1")?.cards.at(-1)?.id).toBe("added");
		expect(listed().map(({ id }) => id)).toEqual(["d1", "d2"]);
	});

	test("Retry creates a starting view a list read since no longer holds, then saves its change", async () => {
		// Arrange
		const { actions, queryClient, listed } = await actionsOn([]);
		dashboards.refuse("POST", 503, 1);
		renderWithQuery(<Toaster />);
		actions.change("results", addCard);
		expect(
			await screen.findByText("The dashboard was not saved"),
		).toBeVisible();
		await queryClient.refetchQueries({
			queryKey: getListNetworkViewsQueryKey("gb", "zonal"),
		});
		expect(listed().map(({ id }) => id)).toEqual(["d1"]);

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Retry" }));

		// Assert
		await settled();
		expect(dashboards.state.requests.map(({ method }) => method)).toEqual([
			"POST",
			"POST",
			"POST",
			"PUT",
		]);
		expect(dashboards.state.requests.at(-1)).toEqual(
			expect.objectContaining({ dashboard: "d2", ifMatch: '"r2"' }),
		);
		expect(stored("d2")?.cards.at(-1)?.id).toBe("added");
	});

	test("a list read while the starting views are saved does not lose the change", async () => {
		// Arrange
		const { actions, queryClient } = await actionsOn([]);
		const first = dashboards.hold("POST");
		const second = dashboards.hold("POST");

		// Act
		actions.change("default", addCard);
		await first.arrived;
		first.release();
		await second.arrived;
		await queryClient.refetchQueries({
			queryKey: getListNetworkViewsQueryKey("gb", "zonal"),
		});
		second.release();

		// Assert
		await settled();
		expect(stored("d1")?.cards.at(-1)?.id).toBe("added");
	});

	test("a reorder the server refuses puts the order back and keeps a card save that landed meanwhile", async () => {
		// Arrange
		const { actions, listed } = await actionsOn([
			{ id: "a", name: "A", cards: [] },
			{ id: "b", name: "B", cards: [] },
		]);
		const moving = dashboards.hold("REORDER");
		dashboards.refuse("REORDER", 503);

		// Act
		const reordered = actions.reorder(["b", "a"]);
		await moving.arrived;
		actions.change("a", addCard);
		await settled();
		moving.release();
		await expect(reordered).rejects.toThrow();

		// Assert
		expect(listed().map(({ id }) => id)).toEqual(["a", "b"]);
		expect(listed()[0]?.revision).toBe(stored("a")?.revision);
		expect(listed()[0]?.cards.at(-1)?.id).toBe("added");
	});

	test("two quick reorders are saved in the order they were made", async () => {
		// Arrange
		const { actions } = await actionsOn([
			{ id: "a", name: "A", cards: [] },
			{ id: "b", name: "B", cards: [] },
		]);
		const first = dashboards.hold("REORDER");

		// Act
		const moved = actions.reorder(["b", "a"]);
		await first.arrived;
		const movedBack = actions.reorder(["a", "b"]);
		await settled();
		first.release();
		await Promise.all([moved, movedBack]);

		// Assert
		expect(dashboards.state.dashboards.map(({ id }) => id)).toEqual(["a", "b"]);
	});

	test("a metric switched to a formula is not sent until it has one", async () => {
		// Arrange
		const metric: Card = {
			id: "m",
			kind: "metric",
			cols: 3,
			rows: 2,
			label: "",
			trend: false,
			source: {
				kind: "formula",
				component_type: "Generator",
				value: { id: "", name: "", expression: "", unit: null },
				aggregate: "sum",
				filter: null,
			},
		};
		const { actions } = await actionsOn([{ id: "a", name: "A", cards: [] }]);

		// Act
		actions.change("a", (cards) => [...cards, metric]);
		await new Promise((resolve) => setTimeout(resolve, SAVE_PAUSE + 100));
		const puts = dashboards.state.requests.filter(
			({ method }) => method === "PUT",
		).length;
		actions.change("a", (cards) =>
			cards.map((card) =>
				card.kind === "metric" && card.source.kind === "formula"
					? {
							...card,
							source: {
								...card.source,
								value: {
									id: "attribute:Generator.p_nom",
									name: "p_nom",
									expression: "Generator.p_nom",
									unit: null,
								},
							},
						}
					: card,
			),
		);

		// Assert
		await settled();
		expect(puts).toBe(0);
		expect(stored("a")?.cards.at(-1)?.id).toBe("m");
	});

	test("a rename and a card change made while it saves are sent one after the other", async () => {
		// Arrange
		const { actions } = await actionsOn([{ id: "a", name: "A", cards: [] }]);
		const renaming = dashboards.hold("PUT");

		// Act
		const renamed = actions.rename("a", "Summary");
		await renaming.arrived;
		actions.change("a", addCard);
		await new Promise((resolve) => setTimeout(resolve, SAVE_PAUSE + 100));
		renaming.release();
		await renamed;

		// Assert
		await settled();
		expect(stored("a")?.name).toBe("Summary");
		expect(stored("a")?.cards.at(-1)?.id).toBe("added");
		expect(dashboards.state.requests.map(({ ifMatch }) => ifMatch)).toEqual([
			'"r1"',
			'"r2"',
		]);
	});

	test("Overwrite sends the change made while it read the revision", async () => {
		// Arrange
		const { actions } = await actionsOn([{ id: "a", name: "A", cards: [] }]);
		dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
			...each,
			revision: "elsewhere",
		}));
		actions.change("a", (cards) => [...cards]);
		await waitFor(() =>
			expect(useDashboardSaves.getState().unsaved).toEqual({
				[JSON.stringify(["gb", "zonal", "a"])]: expect.objectContaining({
					state: "conflict",
				}),
			}),
		);
		const reading = dashboards.hold("GET");

		// Act
		const overwritten = actions.overwrite("a");
		await reading.arrived;
		actions.change("a", addCard);
		reading.release();
		await overwritten;

		// Assert
		await settled();
		expect(stored("a")?.cards.at(-1)?.id).toBe("added");
	});

	test("Overwrite sends nothing once Reload has dropped the change", async () => {
		// Arrange
		const { actions } = await actionsOn([{ id: "a", name: "A", cards: [] }]);
		dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
			...each,
			revision: "elsewhere",
		}));
		actions.change("a", addCard);
		await waitFor(() => expect(dashboards.state.requests).toHaveLength(1));
		const reading = dashboards.hold("GET");

		// Act
		const overwritten = actions.overwrite("a");
		await reading.arrived;
		await actions.reload("a");
		reading.release();
		await overwritten;

		// Assert
		await new Promise((resolve) => setTimeout(resolve, SAVE_PAUSE + 100));
		expect(dashboards.state.requests).toHaveLength(1);
		expect(stored("a")?.cards).toEqual([]);
	});

	test("Overwrite sends nothing when a new conflict has replaced the one it was asked for", async () => {
		// Arrange
		const { actions } = await actionsOn([{ id: "a", name: "A", cards: [] }]);
		dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
			...each,
			revision: "elsewhere",
		}));
		actions.change("a", (cards) => [...cards]);
		await waitFor(() => expect(dashboards.state.requests).toHaveLength(1));
		const reading = dashboards.hold("GET");

		// Act
		const overwritten = actions.overwrite("a");
		await reading.arrived;
		await actions.reload("a");
		actions.change("a", addCard);
		await waitFor(() => expect(dashboards.state.requests).toHaveLength(2));
		await waitFor(() =>
			expect(
				useDashboardSaves.getState().unsaved[
					JSON.stringify(["gb", "zonal", "a"])
				]?.state,
			).toBe("conflict"),
		);
		reading.release();
		await overwritten;

		// Assert
		await new Promise((resolve) => setTimeout(resolve, SAVE_PAUSE + 100));
		expect(dashboards.state.requests).toHaveLength(2);
		expect(stored("a")?.cards).toEqual([]);
	});

	test("Overwrite whose read fails leaves a new conflict standing", async () => {
		// Arrange
		const { actions } = await actionsOn([{ id: "a", name: "A", cards: [] }]);
		const key = JSON.stringify(["gb", "zonal", "a"]);
		dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
			...each,
			revision: "elsewhere",
		}));
		actions.change("a", (cards) => [...cards]);
		await waitFor(() => expect(dashboards.state.requests).toHaveLength(1));
		const reading = dashboards.hold("GET");
		dashboards.refuse("GET", 503);

		// Act
		const overwritten = actions.overwrite("a");
		await reading.arrived;
		await actions.reload("a");
		actions.change("a", addCard);
		await waitFor(() => expect(dashboards.state.requests).toHaveLength(2));
		await waitFor(() =>
			expect(useDashboardSaves.getState().unsaved[key]?.state).toBe("conflict"),
		);
		reading.release();
		await overwritten;
		actions.change("a", (cards) => [...cards]);

		// Assert
		expect(useDashboardSaves.getState().unsaved[key]?.state).toBe("conflict");
		await new Promise((resolve) => setTimeout(resolve, SAVE_PAUSE + 100));
		expect(dashboards.state.requests).toHaveLength(2);
		expect(stored("a")?.cards).toEqual([]);
	});

	test("Overwrite whose read fails after Reload leaves a new waiting change alone", async () => {
		// Arrange
		const { actions, queryClient } = await actionsOn([
			{ id: "a", name: "A", cards: [] },
		]);
		const key = JSON.stringify(["gb", "zonal", "a"]);
		renderWithQuery(<Toaster />);
		dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
			...each,
			revision: "elsewhere",
		}));
		actions.change("a", (cards) => [...cards]);
		await waitFor(() =>
			expect(useDashboardSaves.getState().unsaved[key]?.state).toBe("conflict"),
		);
		const reading = dashboards.hold("GET");
		dashboards.refuse("GET", 503);

		// Act
		const overwritten = actions.overwrite("a");
		await reading.arrived;
		await actions.reload("a");
		// Nothing observes the list here, so Reload's invalidation does not read it again.
		await queryClient.refetchQueries({
			queryKey: getListNetworkViewsQueryKey("gb", "zonal"),
		});
		actions.change("a", addCard);
		reading.release();
		await overwritten;

		// Assert
		expect(useDashboardSaves.getState().unsaved[key]?.state).toBe("waiting");
		expect(screen.queryByText("The dashboard was not saved")).toBeNull();
		await settled();
		expect(stored("a")?.cards.at(-1)?.id).toBe("added");
		expect(screen.queryByText("The dashboard was not saved")).toBeNull();
	});

	test("a change waiting to save is saved after Restore default fails", async () => {
		// Arrange
		const { actions } = await actionsOn([
			{ id: "a", name: "A", cards: [], layout: "default" },
		]);
		dashboards.refuse("PUT", 503);

		// Act
		actions.change("a", addCard);
		await expect(actions.restoreDefault("a")).rejects.toThrow();

		// Assert
		await settled();
		expect(stored("a")?.cards.at(-1)?.id).toBe("added");
	});

	test("a change waiting to save is saved after a delete fails", async () => {
		// Arrange
		const { actions } = await actionsOn([
			{ id: "a", name: "A", cards: [] },
			{ id: "b", name: "B", cards: [] },
		]);
		dashboards.refuse("DELETE", 503);

		// Act
		actions.change("a", addCard);
		await expect(actions.remove("a")).rejects.toThrow();

		// Assert
		await settled();
		expect(stored("a")?.cards.at(-1)?.id).toBe("added");
	});

	test("a dashboard brought back whose place is refused stays, at the end", async () => {
		// Arrange
		const { actions, listed } = await actionsOn([
			{ id: "a", name: "A", cards: [] },
			{ id: "b", name: "B", cards: [] },
		]);
		dashboards.refuse("REORDER", 503);
		renderWithQuery(<Toaster />);

		// Act
		const created = await actions.add("C", [], { at: 0 });

		// Assert
		expect(listed().map(({ id }) => id)).toEqual(["a", "b", created.id]);
		expect(
			await screen.findByText("The dashboard was not put back in its place"),
		).toBeVisible();
	});
});
