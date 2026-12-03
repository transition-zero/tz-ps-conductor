import { getWriteNetworkDashboardMockHandler } from "@tz-ps-conductor/sdk/generated/dashboards/dashboards.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { dashboardsServer } from "@/test/dashboards";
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
		getWriteNetworkDashboardMockHandler(() => {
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
