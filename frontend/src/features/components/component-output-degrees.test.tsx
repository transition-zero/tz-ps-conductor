import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesItemMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { afterEach, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import {
	capabilities,
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	runPage,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { LABELS } from "#/test/series";
import { server } from "#/test/server";

const BUS = componentTypeDescription("Bus", "buses", {
	fields: [
		field("carrier", { display_name: "Carrier", value_type: "string" }),
		field("v_ang", {
			display_name: "V Ang",
			unit: "radians",
			is_output: true,
			series_support: "optional",
		}),
	],
});

const downloads = captureDownloads();

afterEach(() => {
	localStorage.clear();
});

test("a scalar angular output reads in degrees with its radians on hover, and exports in radians", async () => {
	// Arrange
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		timesteps: LABELS,
		component_counts: { buses: 1 },
	});
	const buses = [component("Bus", "ES1", { carrier: "AC" })];
	server.use(
		getGetCapabilitiesMockHandler(capabilities("kept")),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([componentTypeSummary("Bus", "buses")]),
		),
		getGetFrameworkComponentTypeMockHandler(BUS),
		getListComponentsMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("outputs") === "true"
				? componentPage(buses, {
						versionId: "v-8",
						outputs: {
							status: "succeeded",
							values: { ES1: { v_ang: -0.020992 } },
							series: {},
						},
					})
				: componentPage(buses, { versionId: "v-8" }),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getListRunsMockHandler(runPage([])),
	);
	localStorage.setItem(
		"conductor.columns.PyPSA/buses",
		JSON.stringify(["carrier", "v_ang"]),
	);
	await renderComponentGrid("buses");

	// Act
	const shown = await screen.findByTestId(gridTestId.cell("ES1", "v_ang"));

	// Assert
	await waitFor(() => expect(shown).toHaveTextContent("-1.202753"));
	await userEvent.hover(within(shown).getByText("-1.202753"));
	expect(await screen.findByText("-0.020992 radians")).toBeInTheDocument();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "CSV (selected columns)" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(await downloads[0]?.text).toContain("-0.020992");
});

test("selecting a range in an angular output's sheet leaves its chart as it was", async () => {
	// Arrange
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		timesteps: LABELS,
		component_counts: { buses: 1 },
	});
	const buses = [component("Bus", "ES1", { carrier: "AC" })];
	server.use(
		getGetCapabilitiesMockHandler(capabilities("kept")),
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([componentTypeSummary("Bus", "buses")]),
		),
		getGetFrameworkComponentTypeMockHandler(BUS),
		getListComponentsMockHandler(() =>
			componentPage(buses, {
				versionId: "v-8",
				outputs: {
					status: "succeeded",
					values: {},
					series: { ES1: { v_ang: 3 } },
				},
			}),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getListRunsMockHandler(runPage([])),
		getGetNetworkOutputSeriesItemMockHandler({
			version_id: "v-8",
			timesteps: LABELS,
			values: [-0.020992, 0.5, Math.PI],
		}),
	);
	localStorage.setItem(
		"conductor.columns.PyPSA/buses",
		JSON.stringify(["carrier", "v_ang"]),
	);
	await renderComponentGrid("buses");
	await userEvent.click(
		await screen.findByRole("button", { name: "Open the v_ang series of ES1" }),
	);
	const first = await screen.findByTestId(gridTestId.cell("0", "ES1"));
	await waitFor(() => expect(first).toHaveTextContent("-1.202753"));
	const chart = document.querySelector(".uplot");
	expect(chart).not.toBeNull();

	// Act
	const user = userEvent.setup();
	await user.click(first);
	await user.keyboard("{Shift>}");
	await user.click(await screen.findByTestId(gridTestId.cell("1", "ES1")));
	await user.keyboard("{/Shift}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("1", "ES1"))).toHaveClass(
			"data-grid-range",
		),
	);
	expect(document.querySelector(".uplot")).toBe(chart);
});
