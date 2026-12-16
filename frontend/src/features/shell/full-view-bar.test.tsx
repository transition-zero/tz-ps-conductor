import { expect, test } from "vitest";
import {
	NETWORK,
	networkMap,
	serveMap,
	serveNetwork,
} from "@/test/network-map";
import { overviewReads } from "@/test/overview-reads";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { startUserpilot } from "@/test/usage-events";

test.each([
	["Conductor", "home"],
	["gb", "project"],
	["zonal", "network"],
])(
	"in Full view, the %s crumb sends breadcrumb_used for %s",
	async (name, part) => {
		// Arrange
		serveNetwork();
		overviewReads();
		serveMap(networkMap({ buses: [{ name: "North", x: 10, y: 54 }] }));
		const track = startUserpilot();
		await renderWithRouter({ initialLocation: `${NETWORK}/map` });
		await userEvent.click(
			await screen.findByRole("button", { name: "Full view" }),
		);
		const bar = within(screen.getByRole("dialog", { name: "Map, full view" }));

		// Act
		await userEvent.click(bar.getByRole("link", { name }));

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Map, full view" }),
			).toBeNull(),
		);
		expect(
			track.mock.calls.filter(([event]) => event === "breadcrumb_used"),
		).toEqual([["breadcrumb_used", { part }]]);
	},
);
