import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentOutputs } from "@tz-ps-conductor/sdk/generated/model/componentOutputs";
import type { DerivedValueResults } from "@tz-ps-conductor/sdk/generated/model/derivedValueResults";
import type { MeasureQuery } from "@tz-ps-conductor/sdk/generated/model/measureQuery";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunDerivedValuesMockHandler,
	getListRunsMockHandler,
	getQueryRunMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { afterEach, describe, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft } from "#/test/draft";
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
	version,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { LABELS } from "#/test/series";
import { server } from "#/test/server";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", {
			display_name: "P Nom",
			unit: "MW",
			default: 0,
			group: "capacity",
			default_rank: 1,
		}),
		field("p_nom_opt", {
			display_name: "P Nom Opt",
			unit: "MW",
			is_output: true,
			group: "capacity",
			paired_input: "p_nom",
			default_rank: 2,
		}),
	],
});

const GENERATORS = [
	component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
	component("Generator", "ES1-ccgt", { bus: "ES1", p_nom: 3450 }),
];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: {
		"ES1-solar": { p_nom_opt: 4800 },
		"ES1-ccgt": { p_nom_opt: 3600 },
	},
	series: {},
};

const UNSOLVED: ComponentOutputs = {
	status: "not_run",
	values: {},
	series: {},
};

const CCGT = { component_type: "Generator", component: "ES1-ccgt" };
const SOLAR = { component_type: "Generator", component: "ES1-solar" };
const BUS = { component_type: "Bus", component: "ES1" };

const STATISTICS = [
	{ name: "Capacity factor", expression: "1", unit: "p.u." },
	{ name: "Wind energy", expression: "2", unit: "MWh" },
];

const COLUMNS_KEY = "conductor.columns.PyPSA/generators";
const FACTOR = "statistic:Capacity factor";
const WIND = "statistic:Wind energy";
const CAPACITY = "measure:optimal_capacity";

function derivedValues(
	factors: Record<string, number>,
	overrides: Partial<DerivedValueResults> = {},
): DerivedValueResults {
	return {
		version_id: "v-8",
		authoring_run_id: "run-1",
		timesteps: LABELS,
		derived_values: [
			{
				name: "Capacity factor",
				expression: "1",
				unit: "p.u.",
				description: "",
				problem: null,
				value: {
					dimensions: ["components"],
					rows: [
						{ ...CCGT, total: factors["ES1-ccgt"] ?? null, values: null },
						{ ...SOLAR, total: factors["ES1-solar"] ?? null, values: null },
						{ ...BUS, total: 9, values: null },
					],
				},
			},
			{
				name: "Wind energy",
				expression: "2",
				unit: "MWh",
				description: "",
				problem: null,
				value: {
					dimensions: [],
					rows: [
						{ component_type: null, component: null, total: 7, values: null },
					],
				},
			},
		],
		measures_computing: [],
		measures_unavailable: [],
		is_live: true,
		...overrides,
	};
}

interface Arrangement {
	outputs?: ComponentOutputs;
	solved?: boolean;
	shown?: string[] | null;
}

function arrange({
	outputs = SOLVED,
	solved = true,
	shown = ["bus", "p_nom", "p_nom_opt"],
}: Arrangement = {}) {
	const asked: { run: string; query: MeasureQuery }[] = [];
	const reads: string[] = [];
	const iberia = (versionId: string, run: string | null): Network =>
		network("Iberia 2035", "iberia-base", {
			version_id: versionId,
			timesteps: LABELS,
			component_counts: { generators: GENERATORS.length },
			derived_values: STATISTICS,
			status: solved ? "succeeded" : "not_run",
			results_run_id: run,
		});
	server.use(
		getGetCapabilitiesMockHandler(capabilities("kept")),
		getGetNetworkMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === "v-5"
				? iberia("v-5", "run-5")
				: iberia("v-8", solved ? "run-1" : null),
		),
		getListNetworksMockHandler(networkPage([iberia("v-8", "run-1")])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(({ request }) => {
			const older = new URL(request.url).searchParams.get("version") === "v-5";
			return componentPage(GENERATORS, {
				versionId: older ? "v-5" : "v-8",
				outputs,
			});
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getListRunsMockHandler(runPage([])),
		getGetNetworkVersionMockHandler(version(5, "Solved")),
		getGetRunDerivedValuesMockHandler(({ params }) => {
			reads.push(`run ${params.id}`);
			return params.id === "run-5"
				? derivedValues({ "ES1-ccgt": 0.9, "ES1-solar": 0.8 })
				: derivedValues({ "ES1-ccgt": 0.5, "ES1-solar": 0.25 });
		}),
		getGetNetworkDerivedValueResultsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			reads.push(`version ${version}`);
			return derivedValues({ "ES1-ccgt": 0.1, "ES1-solar": 0.2 });
		}),
		getQueryRunMeasuresMockHandler(async ({ request, params }) => {
			const query = (await request.json()) as MeasureQuery;
			asked.push({ run: String(params.id), query });
			return {
				run_id: String(params.id),
				timesteps: LABELS,
				group_by: ["component_type", "component"],
				measures: [
					{
						name: "optimal_capacity",
						unit: "MW",
						dimensions: ["components"],
						rows: [
							{ group: CCGT, total: 3600, values: null },
							{ group: SOLAR, total: 4800, values: null },
						],
					},
				],
				measures_computing: [],
				measures_unavailable: [],
			};
		}),
	);
	if (shown !== null) {
		localStorage.setItem(COLUMNS_KEY, JSON.stringify(shown));
	}
	return { asked, reads };
}

const cell = (row: string, column: string) =>
	screen.findByTestId(gridTestId.cell(row, column));

const header = (column: string) =>
	screen.queryByTestId(gridTestId.headerCell(column));

const stored = (): string[] =>
	JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "[]");

async function openPicker() {
	await userEvent.click(
		await screen.findByRole("button", { name: /^Columns/ }),
	);
	return within(await screen.findByRole("dialog", { name: "Columns" }));
}

afterEach(() => {
	localStorage.clear();
});

describe("a pinned statistic in the editable grid", () => {
	test("pinning a per-component custom statistic shows one value per component", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const picker = await openPicker();

		// Act
		await userEvent.click(
			await picker.findByRole("checkbox", { name: "Show Capacity factor" }),
		);

		// Assert
		expect(await cell("ES1-ccgt", FACTOR)).toHaveTextContent("0.5");
		expect(await cell("ES1-solar", FACTOR)).toHaveTextContent("0.25");
		expect(stored()).toContain(FACTOR);
		await waitFor(() =>
			expect(header(FACTOR)).toHaveTextContent("Capacity factor"),
		);
	});

	test("a statistic with no component dimension pins to blank cells", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", WIND] });

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", WIND)).toHaveTextContent("—");
		expect(await cell("ES1-solar", WIND)).toHaveTextContent("—");
	});

	test("unticking a pinned statistic unpins it", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", FACTOR] });
		await renderComponentGrid();
		await cell("ES1-ccgt", FACTOR);
		const picker = await openPicker();

		// Act
		await userEvent.click(
			await picker.findByRole("checkbox", { name: "Show Capacity factor" }),
		);

		// Assert
		await waitFor(() => expect(header(FACTOR)).not.toBeInTheDocument());
		expect(stored()).not.toContain(FACTOR);
	});

	test("a pin kept in the column choice shows on the next visit", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", FACTOR] });

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-solar", FACTOR)).toHaveTextContent("0.25");
	});

	test("pinning a built-in statistic reads it for this type against the version's run", async () => {
		// Arrange
		const { asked } = arrange();
		await renderComponentGrid();
		const picker = await openPicker();

		// Act
		await userEvent.click(
			await picker.findByRole("checkbox", { name: "Show optimal_capacity" }),
		);

		// Assert
		expect(await cell("ES1-ccgt", CAPACITY)).toHaveTextContent("3,600");
		expect(await cell("ES1-solar", CAPACITY)).toHaveTextContent("4,800");
		expect(stored()).toContain(CAPACITY);
		expect(asked.at(-1)).toEqual({
			run: "run-1",
			query: {
				group_by: ["component_type", "component"],
				filters: { component_type: ["Generator"] },
			},
		});
	});

	test("the picker leaves out a built-in statistic another type alone has", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		const picker = await openPicker();

		// Assert
		expect(
			await picker.findByRole("checkbox", { name: "Show optimal_capacity" }),
		).toBeInTheDocument();
		expect(
			picker.queryByRole("checkbox", { name: "Show load_weighted_price" }),
		).not.toBeInTheDocument();
	});

	test("without a solve the pin is hidden and the picker still lists the statistics", async () => {
		// Arrange
		const { reads } = arrange({
			outputs: UNSOLVED,
			solved: false,
			shown: ["bus", "p_nom", FACTOR, CAPACITY],
		});

		// Act
		await renderComponentGrid();
		await cell("ES1-ccgt", "p_nom");
		const picker = await openPicker();

		// Assert
		expect(header(FACTOR)).not.toBeInTheDocument();
		expect(header(CAPACITY)).not.toBeInTheDocument();
		expect(
			await picker.findByRole("checkbox", { name: "Show Capacity factor" }),
		).toBeInTheDocument();
		expect(
			picker.getByRole("checkbox", { name: "Show optimal_capacity" }),
		).toBeInTheDocument();
		expect(reads).toEqual([]);
	});

	test("a solved grid with no statistic pinned reads no derived values, and pinning one reads them once", async () => {
		// Arrange
		const { reads } = arrange();
		await renderComponentGrid();
		const picker = await openPicker();
		await picker.findByRole("checkbox", { name: "Show Capacity factor" });

		// Assert
		expect(reads).toEqual([]);

		// Act
		await userEvent.click(
			await picker.findByRole("checkbox", { name: "Show Capacity factor" }),
		);

		// Assert
		expect(await cell("ES1-ccgt", FACTOR)).toHaveTextContent("0.5");
		expect(reads).toEqual(["run run-1"]);
	});

	test("the Results switch hides a pinned statistic and shows it again", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", "p_nom_opt", FACTOR] });
		await renderComponentGrid();
		await cell("ES1-ccgt", FACTOR);
		const results = await screen.findByRole("switch", { name: "Results" });

		// Act
		await userEvent.click(results);

		// Assert
		await waitFor(() => expect(header(FACTOR)).not.toBeInTheDocument());
		expect(header("p_nom_opt")).not.toBeInTheDocument();

		// Act
		await userEvent.click(results);

		// Assert
		expect(await cell("ES1-ccgt", FACTOR)).toHaveTextContent("0.5");
	});

	test("a pinned built-in statistic is empty once the version loses its results, with the Results switch on", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", "p_nom_opt", CAPACITY] });
		const { queryClient } = await renderComponentGrid();
		expect(await cell("ES1-ccgt", CAPACITY)).toHaveTextContent("3,600");
		server.use(
			getGetNetworkMockHandler(() =>
				network("Iberia 2035", "iberia-base", {
					version_id: "v-9",
					timesteps: LABELS,
					component_counts: { generators: GENERATORS.length },
					derived_values: STATISTICS,
					status: "not_run",
					results_run_id: null,
				}),
			),
			getListComponentsMockHandler(() =>
				componentPage(GENERATORS, { versionId: "v-9", outputs: UNSOLVED }),
			),
		);
		await queryClient.invalidateQueries();
		await waitFor(() => expect(header(CAPACITY)).not.toBeInTheDocument());

		// Act
		await userEvent.click(
			await screen.findByRole("switch", { name: "Results" }),
		);

		// Assert
		expect(await cell("ES1-ccgt", CAPACITY)).toHaveTextContent("—");
		expect(await cell("ES1-solar", CAPACITY)).toHaveTextContent("—");
	});

	test("an edited row's statistic is blank and the others keep theirs", async () => {
		// Arrange
		arrange({ shown: ["bus", "p_nom", FACTOR] });
		storeDraft([
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 4000 },
				before: { p_nom: 3450 },
			},
		]);

		// Act
		await renderComponentGrid();

		// Assert
		expect(await cell("ES1-ccgt", FACTOR)).toHaveTextContent("—");
		expect(await cell("ES1-solar", FACTOR)).toHaveTextContent("0.25");
	});
});

describe("a pinned statistic in an older version", () => {
	test("shows that version's statistic worked out with its own definitions, read-only", async () => {
		// Arrange
		const { reads } = arrange({ shown: ["bus", "p_nom", FACTOR, CAPACITY] });

		// Act
		await renderWithRouter({
			initialLocation:
				"/projects/Iberia%202035/networks/iberia-base/components/generators?version=v-5",
		});

		// Assert
		expect(await cell("ES1-ccgt", FACTOR)).toHaveTextContent("0.1");
		expect(await cell("ES1-solar", FACTOR)).toHaveTextContent("0.2");
		expect(await cell("ES1-ccgt", CAPACITY)).toHaveTextContent("3,600");
		expect(screen.getByText("Read-only")).toBeInTheDocument();
		expect(reads).toEqual(["version v-5"]);
	});
});

describe("the default statistics of a storage grid", () => {
	const OPTIMAL_ENERGY = "measure:optimal_energy_capacity";
	const INSTALLED_ENERGY = "measure:installed_energy_capacity";
	const INSTALLED = "measure:installed_capacity";

	function arrangeStorage(type: string, plural: string, name: string) {
		const members = [component(type, name, { bus: "ES1" })];
		const group = { component_type: type, component: name };
		const solvedNetwork = network("Iberia 2035", "iberia-base", {
			version_id: "v-8",
			timesteps: LABELS,
			component_counts: { [plural]: members.length },
			status: "succeeded",
			results_run_id: "run-1",
		});
		server.use(
			getGetCapabilitiesMockHandler(capabilities("kept")),
			getGetNetworkMockHandler(solvedNetwork),
			getListNetworksMockHandler(networkPage([solvedNetwork])),
			getListFrameworkComponentTypesMockHandler(
				componentTypeSummaryPage([componentTypeSummary(type, plural)]),
			),
			getGetFrameworkComponentTypeMockHandler(
				componentTypeDescription(type, plural, {
					fields: [
						field("bus", {
							display_name: "Bus",
							value_type: "string",
							required: true,
						}),
					],
				}),
			),
			getListComponentsMockHandler(
				componentPage(members, { versionId: "v-8", outputs: SOLVED }),
			),
			getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
			getListRunsMockHandler(runPage([])),
			getGetRunDerivedValuesMockHandler(derivedValues({})),
			getQueryRunMeasuresMockHandler({
				run_id: "run-1",
				timesteps: LABELS,
				group_by: ["component_type", "component"],
				measures: [OPTIMAL_ENERGY, INSTALLED_ENERGY].map((id) => ({
					name: id.replace("measure:", ""),
					unit: "MWh",
					dimensions: ["components"],
					rows: [{ group, total: 88.889, values: null }],
				})),
				measures_computing: [],
				measures_unavailable: [],
			}),
		);
	}

	test("the Store grid shows the energy capacities and none of the MW capacities", async () => {
		// Arrange
		arrangeStorage("Store", "stores", "battery");

		// Act
		await renderComponentGrid("stores");

		// Assert
		expect(await cell("battery", OPTIMAL_ENERGY)).toHaveTextContent("88.889");
		expect(await cell("battery", INSTALLED_ENERGY)).toHaveTextContent("88.889");
		expect(header(CAPACITY)).not.toBeInTheDocument();
		expect(header(INSTALLED)).not.toBeInTheDocument();
		const picker = await openPicker();
		expect(
			picker.queryByRole("checkbox", { name: "Show optimal_capacity" }),
		).not.toBeInTheDocument();
	});

	test("the StorageUnit grid shows the energy capacities and offers the MW capacities", async () => {
		// Arrange
		arrangeStorage("StorageUnit", "storage_units", "hydro");

		// Act
		await renderComponentGrid("storage_units");

		// Assert
		expect(await cell("hydro", OPTIMAL_ENERGY)).toHaveTextContent("88.889");
		expect(header(INSTALLED_ENERGY)).toBeInTheDocument();
		const picker = await openPicker();
		expect(
			picker.getByRole("checkbox", { name: "Show optimal_capacity" }),
		).toBeInTheDocument();
	});

	test("the Generator grid offers neither energy capacity", async () => {
		// Arrange
		arrange();

		// Act
		await renderComponentGrid();
		const picker = await openPicker();

		// Assert
		expect(
			picker.queryByRole("checkbox", { name: "Show optimal_energy_capacity" }),
		).not.toBeInTheDocument();
	});
});
