import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getGetCapabilitiesMockHandler } from "#/sdk/generated/capabilities/capabilities.msw";
import type { DerivedValueResult } from "#/sdk/generated/model/derivedValueResult";
import type { MeasureQuery } from "#/sdk/generated/model/measureQuery";
import type { MeasureValues } from "#/sdk/generated/model/measureValues";
import type { RunMeasures } from "#/sdk/generated/model/runMeasures";
import type { UnavailableMeasure } from "#/sdk/generated/model/unavailableMeasure";
import {
	getGetNetworkMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMeasuresMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import {
	getGetRunDerivedValuesMockHandler,
	getGetRunMockHandler,
} from "#/sdk/generated/runs/runs.msw";
import { captureDownloads } from "#/test/download";
import { capabilities, network, run, version } from "#/test/fixtures";
import { findGrid, headersOf, rowsOf } from "#/test/grid-text";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { RUN_POLL_MS } from "./run-status";

const ID = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
const TIMESTEPS = ["t1", "t2", "t3"];

const SUCCEEDED = run(ID, {
	network: { project: "Iberia 2035", name: "iberia-base", version_id: "v-9" },
	status: "succeeded",
	started_at: "2026-10-07T14:02:12Z",
	finished_at: "2026-10-07T14:06:40Z",
	objective: 1_234_567_890.12,
	solve_seconds: 268,
	output_version_id: "v-10",
});

const CCGT = { component_type: "Generator", component: "ES1-ccgt" };
const SOLAR = { component_type: "Generator", component: "ES1-solar" };

const OPTIMAL_CAPACITY: MeasureValues = {
	name: "optimal_capacity",
	unit: "MW",
	dimensions: ["components"],
	rows: [
		{ group: CCGT, total: 3600, values: null },
		{ group: SOLAR, total: 6912, values: null },
	],
};
const SUPPLY: MeasureValues = {
	name: "supply",
	unit: "MWh",
	dimensions: ["components", "time"],
	rows: [
		{ group: CCGT, total: 1_500_000, values: null },
		{ group: SOLAR, total: 2_250_000, values: null },
	],
};

function measures(
	overrides: Partial<RunMeasures> = {},
	answer: MeasureValues[] = [OPTIMAL_CAPACITY, SUPPLY],
): RunMeasures {
	return {
		run_id: ID,
		timesteps: TIMESTEPS,
		group_by: ["component_type", "component"],
		measures: answer,
		measures_computing: [],
		measures_unavailable: [],
		...overrides,
	};
}

const OUT_OF_MEMORY =
	"Working it out from the run's results failed: RuntimeError: out of memory";

function unavailable(name: string): UnavailableMeasure {
	return { name, reason: "backfill-failed", detail: OUT_OF_MEMORY };
}

afterEach(() => {
	vi.useRealTimers();
});

function arrangeRun() {
	server.use(
		getGetRunMockHandler(SUCCEEDED),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-10",
				timesteps: TIMESTEPS,
				component_counts: { generators: 2 },
			}),
		),
		getListNetworkVersionsMockHandler({
			items: [version(10, "Results of run 3f2a91c4", { version_id: "v-10" })],
		}),
		getGetNetworkVersionMockHandler(
			version(10, "Results of run 3f2a91c4", { version_id: "v-10" }),
		),
	);
}

function arrangeMeasures(
	answer: (query: MeasureQuery) => RunMeasures | Response = () => measures(),
) {
	const queries: MeasureQuery[] = [];
	server.use(
		http.post("*/runs/:id/measures\\:query", async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			queries.push(query);
			const answered = answer(query);
			return answered instanceof Response
				? answered
				: HttpResponse.json(answered);
		}),
	);
	return queries;
}

async function renderTab(tab: "measures" | "derived-values") {
	const rendered = await renderWithRouter({
		initialLocation: `/runs/${ID}?tab=${tab}`,
	});
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}

describe("Measures", () => {
	const downloads = captureDownloads();

	test("the Measures tab shows each measure's total by component, its unit scaled per column, and whether it is a total over time", async () => {
		// Arrange
		arrangeRun();
		const queries = arrangeMeasures();

		// Act
		await renderTab("measures");
		const table = await findGrid();

		// Assert
		expect(queries[0]).toEqual({
			group_by: ["component_type", "component"],
			filters: {},
		});
		expect(headersOf(table)).toEqual([
			"Component type",
			"Component",
			"optimal_capacityGW",
			"supplyTWh · total over time",
		]);
		expect(rowsOf(table)).toEqual([
			["Generator", "ES1-ccgt", "3.6", "1.5"],
			["Generator", "ES1-solar", "6.912", "2.25"],
		]);
	});

	test("a measure in a word unit shows it as it is, unscaled", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures(() =>
			measures({}, [
				{
					name: "flow_cap",
					unit: "power",
					dimensions: ["components"],
					rows: [{ group: CCGT, total: 5_000_000, values: null }],
				},
			]),
		);

		// Act
		await renderTab("measures");
		const table = await findGrid();

		// Assert
		expect(headersOf(table)).toContain("flow_cappower");
		expect(rowsOf(table)).toEqual([["Generator", "ES1-ccgt", "5,000,000"]]);
	});

	test("grouping by carrier asks for it and shows a row per carrier", async () => {
		// Arrange
		arrangeRun();
		const queries = arrangeMeasures((query) =>
			query.group_by?.[0] === "carrier"
				? measures({ group_by: ["carrier"] }, [
						{
							...OPTIMAL_CAPACITY,
							rows: [
								{ group: { carrier: null }, total: 10, values: null },
								{ group: { carrier: "gas" }, total: 3600, values: null },
							],
						},
					])
				: measures(),
		);
		await renderTab("measures");
		await findGrid();

		// Act
		await userEvent.click(screen.getByRole("combobox", { name: "Group by" }));
		await userEvent.click(
			await screen.findByRole("option", { name: "Carrier" }),
		);

		// Assert
		await waitFor(() =>
			expect(headersOf(screen.getByRole("grid"))).toEqual([
				"Carrier",
				"optimal_capacityGW",
			]),
		);
		expect(queries.at(-1)).toEqual({ group_by: ["carrier"], filters: {} });
		await waitFor(() =>
			expect(rowsOf(screen.getByRole("grid"))).toEqual([
				["—", "0.01"],
				["gas", "3.6"],
			]),
		);
	});

	test("on a Calliope network the keys are the measure keys, with no carriers", async () => {
		// Arrange
		arrangeRun();
		server.use(
			getGetNetworkMockHandler(
				network("Iberia 2035", "iberia-base", {
					framework: "Calliope",
					version_id: "v-10",
					timesteps: TIMESTEPS,
				}),
			),
			getGetFrameworkConstraintVocabularyMockHandler({
				quantities: [],
				filter_keys: ["name", "nodes", "techs", "carriers"],
				measure_keys: ["nodes", "techs"],
			}),
		);
		arrangeMeasures();
		await renderTab("measures");
		await findGrid();

		// Act
		await userEvent.click(screen.getByRole("combobox", { name: "Group by" }));

		// Assert
		const options = await screen.findAllByRole("option");
		expect(options.map((option) => option.textContent)).toEqual([
			"Component",
			"Component type",
			"Nodes",
			"Techs",
		]);
		expect(
			screen.queryByRole("combobox", { name: "Carriers" }),
		).not.toBeInTheDocument();
	});

	test("a filter offers the values a key takes and keeps the ones chosen", async () => {
		// Arrange
		arrangeRun();
		const queries = arrangeMeasures((query) =>
			query.group_by?.length === 1 && query.group_by[0] === "carrier"
				? measures({ group_by: ["carrier"] }, [
						{
							...OPTIMAL_CAPACITY,
							rows: [
								{ group: { carrier: "gas" }, total: 3600, values: null },
								{ group: { carrier: "solar" }, total: 6912, values: null },
							],
						},
					])
				: measures(),
		);
		await renderTab("measures");
		await findGrid();

		// Act
		await userEvent.click(screen.getByRole("combobox", { name: "Carrier" }));
		await userEvent.click(await screen.findByRole("option", { name: "gas" }));

		// Assert
		await waitFor(() =>
			expect(queries.at(-1)).toEqual({
				group_by: ["component_type", "component"],
				filters: { carrier: ["gas"] },
			}),
		);
	});

	test("Download CSV holds every value in its base unit", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures();
		await renderTab("measures");
		await findGrid();

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Download CSV" }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe(`run-${ID}-measures.csv`);
		expect(await downloads[0]?.text).toBe(
			[
				"component_type,component,optimal_capacity [MW],supply [MWh]",
				"Generator,ES1-ccgt,3600,1500000",
				"Generator,ES1-solar,6912,2250000",
			].join("\r\n"),
		);
	});

	test("a measure still being computed says so", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures(() =>
			measures({ measures_computing: ["supply"] }, [
				OPTIMAL_CAPACITY,
				{ ...SUPPLY, rows: [] },
			]),
		);

		// Act
		await renderTab("measures");
		const table = await findGrid();

		// Assert
		expect(screen.getByText("supply is still being computed.")).toBeVisible();
		expect(rowsOf(table)).toEqual([
			["Generator", "ES1-ccgt", "3.6", "—"],
			["Generator", "ES1-solar", "6.912", "—"],
		]);
	});

	test("a measure still being computed is read again until its rows arrive, then not again", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		arrangeRun();
		let isComputing = true;
		const queries = arrangeMeasures(() =>
			isComputing
				? measures({ measures_computing: ["supply"] }, [
						{ ...SUPPLY, rows: [] },
					])
				: measures({}, [SUPPLY]),
		);
		await renderTab("measures");
		await screen.findByText("supply is still being computed.");
		isComputing = false;

		// Act
		await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

		// Assert
		await waitFor(() =>
			expect(screen.queryByText(/still being computed/)).toBeNull(),
		);
		expect(rowsOf(await findGrid())).toEqual([
			["Generator", "ES1-ccgt", "1.5"],
			["Generator", "ES1-solar", "2.25"],
		]);
		await act(() => vi.advanceTimersByTimeAsync(15_000));
		expect(queries).toHaveLength(2);
	});

	test("measures the backfill could not work out say they are unavailable and why, and are not asked for again", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		arrangeRun();
		const queries = arrangeMeasures(() =>
			measures({ measures_unavailable: [unavailable("supply")] }, [
				OPTIMAL_CAPACITY,
				{ ...SUPPLY, rows: [] },
			]),
		);
		await renderTab("measures");
		await findGrid();

		// Act
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(
			screen.getByText(`supply is unavailable. ${OUT_OF_MEMORY}`),
		).toBeVisible();
		expect(screen.queryByText(/still being computed/)).toBeNull();
		expect(queries).toHaveLength(1);
	});

	test("on storage that keeps no measures the tab says why and asks for none", async () => {
		// Arrange
		arrangeRun();
		const queries = arrangeMeasures();
		server.use(
			getGetCapabilitiesMockHandler({
				...capabilities(),
				run_measures: {
					is_available: false,
					reason: "storage-keeps-no-measures",
					detail: "This storage keeps no measures.",
				},
			}),
		);

		// Act
		await renderTab("measures");

		// Assert
		expect(
			await screen.findByText("This storage keeps no measures."),
		).toBeVisible();
		expect(screen.queryByRole("grid")).toBeNull();
		expect(queries).toEqual([]);
	});

	test("a query the server refuses shows its problem", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures(() =>
			problemResponse(409, "results-expired", "These results have expired."),
		);

		// Act
		await renderTab("measures");

		// Assert
		expect(
			await screen.findByText("These results have expired."),
		).toBeVisible();
	});
});

describe("Derived values", () => {
	const downloads = captureDownloads();

	function derived(
		overrides: Partial<DerivedValueResult> & Pick<DerivedValueResult, "name">,
	): DerivedValueResult {
		return {
			expression: "1",
			unit: "",
			description: "",
			value: null,
			problem: null,
			...overrides,
		};
	}

	function arrangeDerived(
		values: DerivedValueResult[],
		computing: string[] = [],
		unavailableMeasures: UnavailableMeasure[] = [],
	) {
		server.use(
			getGetRunDerivedValuesMockHandler({
				version_id: "v-10",
				authoring_run_id: ID,
				timesteps: TIMESTEPS,
				derived_values: values,
				measures_computing: computing,
				measures_unavailable: unavailableMeasures,
				is_live: true,
			}),
		);
	}

	function section(name: string) {
		return within(screen.getByRole("region", { name }));
	}

	test("a number shows with its unit, scaled", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Wind energy",
				expression: 'sum(supply(Generator[carrier="wind"]))',
				unit: "MWh",
				value: {
					dimensions: [],
					rows: [
						{
							component_type: null,
							component: null,
							total: 1234.5,
							values: null,
						},
					],
				},
			}),
		]);

		// Act
		await renderTab("derived-values");
		await screen.findByRole("region", { name: "Wind energy" });

		// Assert
		const wind = section("Wind energy");
		expect(
			wind.getByText('sum(supply(Generator[carrier="wind"]))'),
		).toBeVisible();
		expect(wind.getByText("1.2345")).toBeVisible();
		expect(wind.getByText("GWh")).toBeVisible();
		expect(wind.queryByRole("grid")).toBeNull();
	});

	test("a value per component shows a table by component", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Capacity factor",
				unit: "p.u.",
				value: {
					dimensions: ["components"],
					rows: [
						{ ...CCGT, total: 0.5, values: null },
						{ ...SOLAR, total: "NaN", values: null },
					],
				},
			}),
		]);

		// Act
		await renderTab("derived-values");
		const table = await findGrid("Capacity factor");

		// Assert
		expect(headersOf(table)).toEqual(["Component", "p.u."]);
		expect(rowsOf(table)).toEqual([
			["ES1-ccgt", "0.5"],
			["ES1-solar", "NaN"],
		]);
	});

	test("a value per timestep shows a row per timestep, a gap as a dash and an infinity as ∞", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Price",
				unit: "currency/MWh",
				value: {
					dimensions: ["time"],
					rows: [
						{
							component_type: null,
							component: null,
							total: 12,
							values: [12, null, "Infinity"],
						},
					],
				},
			}),
		]);

		// Act
		await renderTab("derived-values");
		const table = await findGrid("Price");

		// Assert
		expect(headersOf(table)).toEqual(["Timestep", "currency/MWh"]);
		expect(rowsOf(table)).toEqual([
			["t1", "12"],
			["t2", "—"],
			["t3", "∞"],
		]);
	});

	test("sorting a value orders it by number, not as text", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Price",
				unit: "currency/MWh",
				value: {
					dimensions: ["time"],
					rows: [
						{
							component_type: null,
							component: null,
							total: 12,
							values: [9, 12, "-Infinity"],
						},
					],
				},
			}),
		]);
		await renderTab("derived-values");
		const table = await findGrid("Price");

		// Act
		await userEvent.click(
			within(
				within(table).getByTestId(gridTestId.headerCell("value")),
			).getByText("currency/MWh"),
		);

		// Assert
		await waitFor(() =>
			expect(rowsOf(table)).toEqual([
				["t3", "−∞"],
				["t1", "9"],
				["t2", "12"],
			]),
		);
	});

	test("a value per component and timestep shows the chosen component's series", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Output",
				unit: "MW",
				value: {
					dimensions: ["components", "time"],
					rows: [
						{ ...CCGT, total: 6, values: [1, 2, 3] },
						{ ...SOLAR, total: 6000, values: [1000, 2000, 3000] },
					],
				},
			}),
		]);
		await renderTab("derived-values");
		await findGrid("Output");

		// Act
		await userEvent.click(screen.getByRole("combobox", { name: "Component" }));
		await userEvent.click(
			await screen.findByRole("option", { name: "ES1-solar" }),
		);

		// Assert
		const table = within(
			screen.getByRole("region", { name: "Output" }),
		).getByRole("grid");
		expect(headersOf(table)).toEqual(["Timestep", "GW"]);
		expect(rowsOf(table)).toEqual([
			["t1", "1"],
			["t2", "2"],
			["t3", "3"],
		]);
	});

	test("each measure and built-in a derived value calls shows its unit", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Firm share",
				expression:
					'sum(supply(Generator)) / sum(supply(Generator[carrier="gas"])) * mean(capacity_factor(Generator)) / hours()',
			}),
		]);

		// Act
		await renderTab("derived-values");
		await screen.findByRole("region", { name: "Firm share" });

		// Assert
		const units = await section("Firm share").findByRole("list", {
			name: "Units",
		});
		expect(
			within(units)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["supply MWh", "capacity_factor p.u.", "hours h"]);
	});

	test("a Calliope derived value shows the framework's own word for each unit", async () => {
		// Arrange
		arrangeRun();
		server.use(
			getGetFrameworkMeasuresMockHandler({
				measures: [
					{
						name: "supply",
						unit: "energy",
						dimensions: ["components", "time"],
					},
				],
				built_ins: [{ name: "objective", unit: "cost", dimensions: [] }],
			}),
		);
		arrangeDerived([
			derived({
				name: "Cost per energy",
				expression: "objective() / sum(supply(Generator))",
			}),
		]);

		// Act
		await renderTab("derived-values");
		await screen.findByRole("region", { name: "Cost per energy" });

		// Assert
		const units = await section("Cost per energy").findByRole("list", {
			name: "Units",
		});
		expect(
			within(units)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["objective cost", "supply energy"]);
	});

	test("a derived value that cannot be worked out shows its problem", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Broken",
				problem: {
					severity: "error",
					message: "`Generator.q` is not an attribute of Generator.",
					position: 10,
				},
			}),
		]);

		// Act
		await renderTab("derived-values");

		// Assert
		expect(
			await screen.findByText(
				"`Generator.q` is not an attribute of Generator.",
			),
		).toBeVisible();
	});

	test("Download CSV of a value per component and timestep holds every component in its base unit", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Output",
				unit: "MW",
				value: {
					dimensions: ["components", "time"],
					rows: [
						{ ...CCGT, total: 6, values: [1, 2, 3] },
						{ ...SOLAR, total: 6000, values: [1000, null, 3000] },
					],
				},
			}),
		]);
		await renderTab("derived-values");
		await findGrid("Output");

		// Act
		await userEvent.click(
			section("Output").getByRole("button", { name: "Download CSV" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe(`run-${ID}-Output.csv`);
		expect(await downloads[0]?.text).toBe(
			[
				"timestep,ES1-ccgt [MW],ES1-solar [MW]",
				"t1,1,1000",
				"t2,2,",
				"t3,3,3000",
			].join("\r\n"),
		);
	});

	test("Download CSV writes a negative infinity as the number, not as text", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Price",
				unit: "currency/MWh",
				value: {
					dimensions: ["time"],
					rows: [
						{
							component_type: null,
							component: null,
							total: 12,
							values: [12, "-Infinity", "Infinity"],
						},
					],
				},
			}),
		]);
		await renderTab("derived-values");
		await findGrid("Price");

		// Act
		await userEvent.click(
			section("Price").getByRole("button", { name: "Download CSV" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(await downloads[0]?.text).toBe(
			[
				"timestep,Price [currency/MWh]",
				"t1,12",
				"t2,-Infinity",
				"t3,Infinity",
			].join("\r\n"),
		);
	});

	test("a value per component and timestep shows the first component once its rows arrive", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		arrangeRun();
		const output = (value: DerivedValueResult["value"]) =>
			derived({ name: "Output", unit: "MW", value });
		arrangeDerived(
			[
				output({
					dimensions: ["components", "time"],
					rows: [],
				}),
			],
			["supply"],
		);
		await renderTab("derived-values");
		await screen.findByText("supply is still being computed.");
		arrangeDerived([
			output({
				dimensions: ["components", "time"],
				rows: [{ ...CCGT, total: 6, values: [1, 2, 3] }],
			}),
		]);

		// Act
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByText("supply is still being computed."),
			).not.toBeInTheDocument(),
		);
		const table = within(
			screen.getByRole("region", { name: "Output" }),
		).getByRole("grid");
		expect(rowsOf(table)).toEqual([
			["t1", "1"],
			["t2", "2"],
			["t3", "3"],
		]);
	});

	test("measures still being computed say so", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([], ["supply", "opex"]);

		// Act
		await renderTab("derived-values");

		// Assert
		expect(
			await screen.findByText("supply and opex are still being computed."),
		).toBeVisible();
	});

	test("measures the backfill could not work out say they are unavailable and why, and are not read again", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		arrangeRun();
		const reads: string[] = [];
		server.events.on("request:start", ({ request }) => {
			if (new URL(request.url).pathname.endsWith("/derived-values")) {
				reads.push(request.url);
			}
		});
		arrangeDerived([], [], [unavailable("supply"), unavailable("opex")]);
		await renderTab("derived-values");
		await screen.findByText(
			`supply and opex are unavailable. ${OUT_OF_MEMORY}`,
		);

		// Act
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(reads).toHaveLength(1);
		server.events.removeAllListeners("request:start");
	});

	test("a network with no derived values says so, linking to the network", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([]);

		// Act
		await renderTab("derived-values");

		// Assert
		expect(await screen.findByText("No derived values.")).toBeVisible();
		expect(
			screen.getByRole("link", { name: "Add one on the network page" }),
		).toHaveAttribute("href", "/projects/Iberia%202035/networks/iberia-base");
	});
});
