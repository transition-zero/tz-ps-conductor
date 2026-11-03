import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { NetworkSeries } from "#/sdk/generated/model/networkSeries";
import type { NetworkSeriesIndex } from "#/sdk/generated/model/networkSeriesIndex";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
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
