import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import type { NetworkSeriesIndexSeries } from "#/sdk/generated/model/networkSeriesIndexSeries";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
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
	networkPage,
} from "#/test/fixtures";
import { renderWithRouter, screen, within } from "#/test/render";
import { server } from "#/test/server";

const PYPSA_TYPES = componentTypeSummaryPage([
	componentTypeSummary("Bus", "buses"),
	componentTypeSummary("Carrier", "carriers"),
	componentTypeSummary("Generator", "generators"),
	componentTypeSummary("Link", "links"),
]);

function componentReference(componentType: string): FieldReference {
	return {
		kind: "component",
		component_types: [componentType],
		type_from_field: null,
		component_type: null,
		strength: "required",
		also_catalogue: false,
	};
}

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", {
			display_name: "Bus",
			value_type: "string",
			required: true,
			references: componentReference("Bus"),
		}),
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("marginal_cost", {
			display_name: "Marginal Cost",
			unit: "currency/MWh",
			default: 0,
		}),
		field("p_max_pu", {
			display_name: "P Max Pu",
			unit: "p.u.",
			default: 1,
			series_support: "optional",
		}),
		field("location", { display_name: "Location", value_type: "string" }),
		field("capital_cost", {
			display_name: "Capital Cost",
			unit: "currency/MW",
			default: 0,
		}),
		field("p", { display_name: "P", unit: "MW", is_output: true }),
	],
});

const GENERATORS = [
	component("Generator", "ES1-solar", {
		bus: "ES1",
		p_nom: 4200,
		location: "Iberia",
	}),
	component("Generator", "ES1-ccgt", {
		bus: "ES1",
		p_nom: 3450,
		marginal_cost: 61,
		capital_cost: 0,
	}),
];

const SOLAR_SERIES: NetworkSeriesIndexSeries = {
	generators: { p_max_pu: { "ES1-solar": 8760 } },
};

interface Arrangement {
	description?: ComponentTypeDescription;
	rows?: ComponentBody[];
	series?: NetworkSeriesIndexSeries;
}

function arrange({
	description = GENERATOR,
	rows = GENERATORS,
	series = SOLAR_SERIES,
}: Arrangement = {}) {
	const iberia = network("Iberia 2035", "iberia-base", {
		component_counts: { [description.url_token]: rows.length },
	});
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(PYPSA_TYPES),
		getGetFrameworkComponentTypeMockHandler(description),
		getListComponentsMockHandler(componentPage(rows)),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-1", series }),
	);
}

async function renderGrid(urlToken = "generators") {
	const rendered = await renderWithRouter({
		initialLocation: `/projects/Iberia%202035/networks/iberia-base/components/${urlToken}`,
	});
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

test("a type's route deep-links to its grid under the network", async () => {
	// Arrange
	arrange();

	// Act
	await renderGrid();

	// Assert
	expect(
		screen.getByRole("heading", { level: 1, name: /Generator/ }),
	).toHaveTextContent("Generator2");
	expect(
		await screen.findByTestId(gridTestId.rowNode("ES1-ccgt")),
	).toBeInTheDocument();
	expect(cell("ES1-solar", "name")).toHaveTextContent("ES1-solar");
	const main = screen.getByRole("main");
	expect(
		within(main).getByRole("link", { name: "iberia-base" }),
	).toHaveAttribute("href", "/projects/Iberia%202035/networks/iberia-base");
	expect(within(main).getByText("generators")).toBeInTheDocument();
	expect(
		within(screen.getByRole("navigation", { name: "breadcrumb" })).getByText(
			"Generator",
		),
	).toBeInTheDocument();
});

test("a type larger than one page is read whole, every page at the first page's version", async () => {
	// Arrange
	arrange();
	const requests: URLSearchParams[] = [];
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/generators",
			({ request }) => {
				const params = new URL(request.url).searchParams;
				requests.push(params);
				const offset = Number(params.get("offset"));
				return HttpResponse.json(
					componentPage(
						[component("Generator", `G-${offset}`, { bus: "ES1" })],
						{ total: 401, offset, versionId: "v-9" },
					),
				);
			},
		),
	);

	// Act
	await renderGrid();

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("G-400")),
	).toBeInTheDocument();
	expect(screen.getByTestId(gridTestId.rowNode("G-0"))).toBeInTheDocument();
	expect(screen.getByTestId(gridTestId.rowNode("G-200"))).toBeInTheDocument();
	expect(requests.map((params) => params.get("offset")).sort()).toEqual([
		"0",
		"200",
		"400",
	]);
	expect(requests.map((params) => params.get("limit"))).toEqual([
		"200",
		"200",
		"200",
	]);
	expect(
		requests
			.filter((params) => params.get("offset") !== "0")
			.map((params) => params.get("version")),
	).toEqual(["v-9", "v-9"]);
});

test("a type of many pages is read a few pages at a time", async () => {
	// Arrange
	arrange();
	let inFlight = 0;
	let mostInFlight = 0;
	const offsets: number[] = [];
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/generators",
			async ({ request }) => {
				const offset = Number(new URL(request.url).searchParams.get("offset"));
				offsets.push(offset);
				inFlight += 1;
				mostInFlight = Math.max(mostInFlight, inFlight);
				await delay(5);
				inFlight -= 1;
				return HttpResponse.json(
					componentPage(
						[component("Generator", `G-${offset}`, { bus: "ES1" })],
						{ total: 4001, offset, versionId: "v-9" },
					),
				);
			},
		),
	);

	// Act
	await renderGrid();

	// Assert
	expect(
		await screen.findByTestId(gridTestId.rowNode("G-4000")),
	).toBeInTheDocument();
	expect(offsets).toHaveLength(21);
	expect(mostInFlight).toBeLessThanOrEqual(8);
});

test("a slow page does not hold back the pages after it", async () => {
	// Arrange
	arrange();
	let inFlight = 0;
	let mostInFlight = 0;
	const requestedWhileSlow: number[] = [];
	let slowPending = false;
	let lastRequested: () => void = () => {};
	const lastPage = new Promise<void>((resolve) => {
		lastRequested = resolve;
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/generators",
			async ({ request }) => {
				const offset = Number(new URL(request.url).searchParams.get("offset"));
				if (slowPending) requestedWhileSlow.push(offset);
				if (offset === 4000) lastRequested();
				inFlight += 1;
				mostInFlight = Math.max(mostInFlight, inFlight);
				if (offset === 200) {
					slowPending = true;
					await Promise.race([lastPage, delay(300)]);
					slowPending = false;
				} else {
					await delay(5);
				}
				inFlight -= 1;
				return HttpResponse.json(
					componentPage(
						[component("Generator", `G-${offset}`, { bus: "ES1" })],
						{ total: 4001, offset, versionId: "v-9" },
					),
				);
			},
		),
	);

	// Act
	await renderGrid();

	// Assert
	const rowIndex = async (name: string) =>
		(await screen.findByTestId(gridTestId.rowNode(name))).getAttribute(
			"row-index",
		);
	expect(await rowIndex("G-4000")).toBe("20");
	expect(await rowIndex("G-0")).toBe("0");
	expect(requestedWhileSlow).toContain(4000);
	expect(mostInFlight).toBeLessThanOrEqual(8);
});

test("a type with no components says so", async () => {
	// Arrange
	arrange({ rows: [] });

	// Act
	await renderGrid();

	// Assert
	expect(await screen.findByText("No generators yet.")).toBeInTheDocument();
});

test("a type the framework does not declare is not found", async () => {
	// Arrange
	arrange();

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/widgets",
	});

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
});
