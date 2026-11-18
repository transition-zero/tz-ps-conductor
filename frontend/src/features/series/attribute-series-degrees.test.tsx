import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { componentTypeDescription, field, network } from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { arrangeSeries, LABELS } from "#/test/series";
import { server } from "#/test/server";

const OUTPUT =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series?attribute=v_ang&version=v-10";

const RADIANS = [-0.020992, 0.5, Math.PI];

function arrangeAngles() {
	arrangeSeries({ version: "v-10" });
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-10",
				timesteps: LABELS,
				component_counts: { generators: 2 },
			}),
		),
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Generator", "generators", {
				fields: [
					field("bus", { display_name: "Bus", value_type: "string" }),
					field("v_ang", {
						display_name: "V Ang",
						unit: "radians",
						is_output: true,
						series_support: "optional",
					}),
				],
			}),
		),
		http.get("*/projects/:project/networks/:name/results/series\\:index", () =>
			HttpResponse.json({
				version_id: "v-10",
				series: { generators: { v_ang: { "ES1-solar": 3 } } },
			}),
		),
		http.get("*/projects/:project/networks/:name/results/series", () =>
			HttpResponse.json({
				version_id: "v-10",
				timesteps: LABELS,
				series: { generators: { v_ang: { "ES1-solar": RADIANS } } },
			}),
		),
	);
}

test("a voltage angle output reads in degrees, with its radians on hover", async () => {
	// Arrange
	arrangeAngles();

	// Act
	await renderWithRouter({ initialLocation: OUTPUT });

	// Assert
	const first = await screen.findByTestId(gridTestId.cell("0", "ES1-solar"));
	expect(first).toHaveTextContent("-1.202753");
	await userEvent.hover(within(first).getByText("-1.202753"));
	expect(await screen.findByText("-0.020992 radians")).toBeInTheDocument();
	expect(
		await screen.findByTestId(gridTestId.cell("2", "ES1-solar")),
	).toHaveTextContent("180");
	expect(screen.getByText(/^degrees ·/)).toBeInTheDocument();
});
