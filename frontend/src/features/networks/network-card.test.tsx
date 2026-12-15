import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { expect, test, vi } from "vitest";
import { NETWORK, networkMap, serveMap } from "@/test/network-map";
import { overviewReads } from "@/test/overview-reads";
import { renderWithRouter, screen, within } from "@/test/render";
import { server } from "@/test/server";

// React.lazy caches the first import's outcome, so the failing chunk needs its own file.
vi.mock("@/features/map/map-canvas", () => {
	throw new Error("Failed to fetch dynamically imported module");
});

test("a map chunk that fails to load leaves the Network card its counts, and the rest of the Overview", async () => {
	// Arrange
	overviewReads();
	serveMap(networkMap({ buses: [{ name: "North", x: 10, y: 54 }] }));
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				component_counts: { buses: 1, lines: 2 },
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const title = await screen.findByRole("heading", { name: "Network" });
	const card = within(title.closest("section") as HTMLElement);
	expect(await card.findByText("1 bus · 2 branches")).toBeVisible();
	expect(card.queryByRole("link", { name: "Open the map" })).toBeNull();
	expect(
		screen.getByRole("complementary", { name: "Network at a glance" }),
	).toBeVisible();
});
