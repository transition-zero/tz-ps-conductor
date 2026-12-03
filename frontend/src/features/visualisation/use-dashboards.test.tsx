import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getWriteNetworkViewMockHandler } from "@tz-ps-conductor/sdk/generated/views/views.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { readPanel } from "@/features/visualisation/views";
import { dashboardsServer, INPUT_CARDS } from "@/test/dashboards";
import { renderWithRouter, screen, userEvent, waitFor } from "@/test/render";
import { server } from "@/test/server";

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
		...dashboards.handlers,
	);
});

const writes = () =>
	dashboards.state.requests.filter(({ method }) => method === "PUT");

async function addText(heading: string) {
	const [add] = await screen.findAllByRole("button", { name: "Add card" });
	await userEvent.click(add as HTMLElement);
	await userEvent.click(await screen.findByRole("menuitem", { name: /^Text/ }));
	await userEvent.type(await screen.findByLabelText("Heading"), heading);
	await userEvent.click(screen.getByRole("button", { name: /^Add to / }));
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: /^Add to / })).toBeNull(),
	);
}

async function addTwoCards() {
	await addText("First");
	await addText("Second");
}

test("changes made together are saved once, on the revision last read, and the bar says so", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await addTwoCards();

	// Assert
	expect(await screen.findByText("Saving…")).toBeVisible();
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
	await addText("Third");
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
	expect(screen.getByText("Not saved")).toBeVisible();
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
		await screen.findByText(`${INPUT_CARDS.length} cards · Saved`),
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
	await screen.findByText(`${INPUT_CARDS.length} cards · Saved`);

	// Act
	await addTwoCards();

	// Assert
	expect(
		await screen.findByText(`${INPUT_CARDS.length + 2} cards · Saved`),
	).toBeVisible();
	expect(dashboards.state.requests).toEqual([
		expect.objectContaining({
			method: "POST",
			body: { ...STARTING.overview, cards: INPUT_CARDS },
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
	expect(dashboards.state.dashboards.map(({ id }) => id)).toEqual(["d1", "d2"]);
	expect(dashboards.state.dashboards[0]?.cards).toHaveLength(
		INPUT_CARDS.length + 2,
	);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/d1`),
	);
	expect(screen.queryByText("That dashboard no longer exists")).toBeNull();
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
	await addText("First");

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
	).toEqual([later, "text"]);
});
