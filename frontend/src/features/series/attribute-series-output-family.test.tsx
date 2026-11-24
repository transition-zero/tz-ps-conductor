import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { NetworkSeries } from "@tz-ps-conductor/sdk/generated/model/networkSeries";
import type { NetworkSeriesIndex } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndex";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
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
import { renderWithRouter, screen, userEvent, waitFor } from "#/test/render";
import { LABELS } from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const BASE = "/projects/Iberia%202035/networks/iberia-base/components";

const CASES = [
	{
		framework: "PyPSA Link",
		type: "links",
		name: "Link",
		attribute: "p2",
		base: "p1",
		family: portFamily("p", "p1", { input: false }),
	},
	{
		framework: "Calliope technology",
		type: "techs",
		name: "Tech",
		attribute: "flow_out[carriers=power]",
		base: "flow_out",
		family: portFamily("flow_out", "flow_out", {
			input: false,
			pattern: "^flow_out\\[[^\\[\\]]+\\](?![\\s\\S])",
		}),
	},
];

test.each(CASES)(
	"$framework output $attribute opens in the set view and pages from its output index",
	async ({ type, name, attribute, base, family }) => {
		// Arrange
		const reads = { index: [] as string[][], pages: [] as string[][] };
		server.use(
			getGetNetworkMockHandler(
				network("Iberia 2035", "iberia-base", {
					version_id: "v-10",
					timesteps: LABELS,
					component_counts: { [type]: 2 },
				}),
			),
			getGetNetworkSeriesIndexMockHandler({ version_id: "v-10", series: {} }),
			getListFrameworkComponentTypesMockHandler(
				componentTypeSummaryPage([componentTypeSummary(name, type)]),
			),
			getGetFrameworkComponentTypeMockHandler(
				componentTypeDescription(name, type, {
					fields: [
						field(base, {
							display_name: base,
							is_output: true,
							series_support: "optional",
						}),
					],
					port_families: [family],
				}),
			),
			getListComponentsMockHandler(
				componentPage([component(name, "a"), component(name, "b")]),
			),
			http.get(
				"*/projects/:project/networks/:name/results/series\\:index",
				({ request }) => {
					reads.index.push(
						new URL(request.url).searchParams.getAll("attribute"),
					);
					return HttpResponse.json<NetworkSeriesIndex>({
						version_id: "v-10",
						series: { [type]: { [attribute]: { a: 3 } } },
					});
				},
			),
			http.get(
				"*/projects/:project/networks/:name/results/series",
				({ request }) => {
					reads.pages.push(
						new URL(request.url).searchParams.getAll("attribute"),
					);
					return HttpResponse.json<NetworkSeries>({
						version_id: "v-10",
						timesteps: LABELS,
						series: { [type]: { [attribute]: { a: [5, 6, 7] } } },
					});
				},
			),
		);

		// Act
		await renderWithRouter({
			initialLocation: `${BASE}/${type}/series?attribute=${encodeURIComponent(attribute)}&version=v-10`,
		});

		// Assert
		expect(
			await screen.findByTestId(gridTestId.cell("1", "a")),
		).toHaveTextContent("6");
		expect(screen.queryByText(/not found/i)).toBeNull();
		expect(reads.index).toContainEqual([attribute]);
		expect(reads.pages).toContainEqual([attribute]);
	},
);

describe("usage events", () => {
	const downloads = captureDownloads();

	test("a CSV download of a family output sends results_downloaded with the family base, not its dimensions", async () => {
		// Arrange
		const track = startUserpilot();
		const attribute = "flow_out[carriers=power]";
		server.use(
			getGetNetworkMockHandler(
				network("Iberia 2035", "iberia-base", {
					version_id: "v-10",
					timesteps: LABELS,
					component_counts: { techs: 2 },
				}),
			),
			getGetNetworkSeriesIndexMockHandler({ version_id: "v-10", series: {} }),
			getListFrameworkComponentTypesMockHandler(
				componentTypeSummaryPage([componentTypeSummary("Tech", "techs")]),
			),
			getGetFrameworkComponentTypeMockHandler(
				componentTypeDescription("Tech", "techs", {
					fields: [
						field("flow_out", {
							display_name: "flow_out",
							is_output: true,
							series_support: "optional",
						}),
					],
					port_families: [
						portFamily("flow_out", "flow_out", {
							input: false,
							pattern: "^flow_out\\[[^\\[\\]]+\\](?![\\s\\S])",
						}),
					],
				}),
			),
			getListComponentsMockHandler(
				componentPage([component("Tech", "a"), component("Tech", "b")]),
			),
			http.get(
				"*/projects/:project/networks/:name/results/series\\:index",
				() =>
					HttpResponse.json<NetworkSeriesIndex>({
						version_id: "v-10",
						series: { techs: { [attribute]: { a: 3 } } },
					}),
			),
			http.get("*/projects/:project/networks/:name/results/series", () =>
				HttpResponse.json<NetworkSeries>({
					version_id: "v-10",
					timesteps: LABELS,
					series: { techs: { [attribute]: { a: [5, 6, 7] } } },
				}),
			),
			http.post(
				"*/projects/:project/networks/:name/results/series\\:csv",
				() =>
					new HttpResponse("timestep,a\n", {
						headers: { "Content-Type": "text/csv" },
					}),
			),
		);
		await renderWithRouter({
			initialLocation: `${BASE}/techs/series?attribute=${encodeURIComponent(attribute)}&version=v-10`,
		});
		await screen.findByTestId(gridTestId.cell("1", "a"));

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: /^Download CSV of the/ }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(
			track.mock.calls.filter(([event]) => event === "results_downloaded"),
		).toEqual([["results_downloaded", { table: "techs.flow_out" }]]);
	});
});
