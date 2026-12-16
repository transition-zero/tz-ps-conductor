import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse } from "msw";
import { expect, test } from "vitest";
import { overviewReads } from "@/test/overview-reads";
import { renderWithRouter, screen, waitFor } from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

function networkFails(type?: string) {
	server.use(
		getGetNetworkMockHandler(() => {
			throw HttpResponse.json(
				{ type, title: "Service Unavailable", status: 503 },
				{
					status: 503,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
}

test("a page that fails with a problem sends error_shown with its slug", async () => {
	// Arrange
	overviewReads();
	networkFails("/problems/storage-unavailable");
	const track = startUserpilot();

	// Act
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Assert
	await screen.findByRole("heading", { name: "This page could not be loaded" });
	await waitFor(() =>
		expect(track.mock.calls).toEqual([
			["error_shown", { type: "storage-unavailable" }],
		]),
	);
});

test("a page that fails with no problem type sends nothing", async () => {
	// Arrange
	overviewReads();
	networkFails();
	const track = startUserpilot();

	// Act
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Assert
	await screen.findByRole("heading", { name: "This page could not be loaded" });
	expect(track).not.toHaveBeenCalled();
});
