import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	portFamily,
} from "#/test/fixtures";
import { renderWithRouter, screen } from "#/test/render";
import { LABELS } from "#/test/series";
import { server } from "#/test/server";

const BASE = "/projects/Iberia%202035/networks/iberia-base/components";

test("PyPSA Link efficiency2 opens in the set view and pages from the series read", async () => {
	// Arrange
	const reads: string[][] = [];
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-10",
				timesteps: LABELS,
				component_counts: { links: 2 },
			}),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-10",
			series: { links: { efficiency2: { a: 3 } } },
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([componentTypeSummary("Link", "links")]),
		),
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Link", "links", {
				fields: [
					field("efficiency", {
						display_name: "Efficiency",
						series_support: "optional",
					}),
				],
				port_families: [portFamily("efficiency", "efficiency")],
			}),
		),
		getListComponentsMockHandler(
			componentPage([component("Link", "a"), component("Link", "b")]),
		),
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			reads.push(new URL(request.url).searchParams.getAll("attribute"));
			return HttpResponse.json({
				version_id: "v-10",
				timesteps: LABELS,
				series: { links: { efficiency2: { a: [5, 6, 7] } } },
			});
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${BASE}/links/series?attribute=efficiency2&version=v-10`,
	});

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("1", "a")),
	).toHaveTextContent("6");
	expect(screen.queryByText(/not found/i)).toBeNull();
	expect(reads).toContainEqual(["efficiency2"]);
});
