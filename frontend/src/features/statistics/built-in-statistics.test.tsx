import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { MeasureQuery } from "@tz-ps-conductor/sdk/generated/model/measureQuery";
import type { MeasureValues } from "@tz-ps-conductor/sdk/generated/model/measureValues";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { RunMeasures } from "@tz-ps-conductor/sdk/generated/model/runMeasures";
import type { UnavailableMeasure } from "@tz-ps-conductor/sdk/generated/model/unavailableMeasure";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { RUN_POLL_MS } from "#/features/runs/run-status";
import { captureDownloads } from "#/test/download";
import { capabilities, network, run, runPage } from "#/test/fixtures";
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

function arrangeRun(overrides: Partial<Network> = {}) {
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-10",
				results_run_id: ID,
				timesteps: TIMESTEPS,
				component_counts: { generators: 2 },
				...overrides,
			}),
		),
		getListRunsMockHandler(runPage([SUCCEEDED])),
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

async function renderPage() {
	const rendered = await renderWithRouter({
		initialLocation: `/projects/Iberia%202035/networks/iberia-base/statistics?run=${ID}`,
	});
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}

describe("Built-in statistics", () => {
	const downloads = captureDownloads();

	test("the built-in statistics show each measure's total by component, its unit scaled per column, and whether it is a total over time", async () => {
		// Arrange
		arrangeRun();
		const queries = arrangeMeasures();

		// Act
		await renderPage();
		const table = await findGrid();

		// Assert
		expect(queries[0]).toEqual({
			group_by: ["component_type", "component"],
			filters: {},
		});
		expect(headersOf(table)).toEqual([
			"Component type",
			"Component",
			"Optimal CapacityGW",
			"SupplyTWh",
		]);
		expect(
			table
				.querySelector("[col-id='measure:supply'] [title]")
				?.getAttribute("title"),
		).toBe("Total over time");
		expect(rowsOf(table)).toEqual([
			["Generator", "ES1-ccgt", "3.6", "1.5"],
			["Generator", "ES1-solar", "6.912", "2.25"],
		]);
	});

	test("a measure with no value in any row is left out of the table", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures(() =>
			measures({}, [
				OPTIMAL_CAPACITY,
				{ ...SUPPLY, name: "optimal_energy_capacity", rows: [] },
				SUPPLY,
			]),
		);

		// Act
		await renderPage();
		const table = await findGrid();

		// Assert
		expect(headersOf(table)).toEqual([
			"Component type",
			"Component",
			"Optimal CapacityGW",
			"SupplyTWh",
		]);
	});

	test("the key columns are narrow enough for eleven measures to fit at 1440 px, and a measure's name wraps rather than being cut", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures();

		// Act
		await renderPage();
		const table = await findGrid();

		// Assert
		const width = (colId: string) =>
			table.querySelector<HTMLElement>(`[role=columnheader][col-id='${colId}']`)
				?.style.width;
		expect(width("group:component_type")).toBe("120px");
		expect(width("group:component")).toBe("120px");
		const name = within(
			table.querySelector<HTMLElement>("[col-id='measure:optimal_capacity']") ??
				table,
		).getByText("Optimal Capacity");
		expect(name).not.toHaveClass("truncate");
	});

	test("the grid is shaded at its right edge while more columns are to the right, and not at the end of the scroll", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures();
		await renderPage();
		await findGrid();
		const scroller = document.querySelector<HTMLElement>(
			".ag-body-horizontal-scroll-viewport",
		);
		if (scroller === null) {
			throw new Error("the grid has no horizontal scroller");
		}
		let left = 0;
		Object.defineProperties(scroller, {
			scrollWidth: { value: 2000 },
			clientWidth: { value: 800 },
			scrollLeft: { get: () => left, set: () => {} },
		});
		const shadow = () => document.querySelector("[data-grid-more-right]");

		// Act
		act(() => {
			scroller.dispatchEvent(new Event("scroll"));
		});

		// Assert
		expect(shadow()).not.toBeNull();

		// Act
		left = 1200;
		act(() => {
			scroller.dispatchEvent(new Event("scroll"));
		});

		// Assert
		expect(shadow()).toBeNull();
	});

	test("a column shows every row in one unit, the one its largest value takes", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures(() =>
			measures({}, [
				{
					...OPTIMAL_CAPACITY,
					rows: [
						{ group: CCGT, total: 900, values: null },
						{ group: SOLAR, total: 6912, values: null },
					],
				},
			]),
		);

		// Act
		await renderPage();
		const table = await findGrid();

		// Assert
		expect(headersOf(table)).toEqual([
			"Component type",
			"Component",
			"Optimal CapacityGW",
		]);
		expect(rowsOf(table)).toEqual([
			["Generator", "ES1-ccgt", "0.9"],
			["Generator", "ES1-solar", "6.912"],
		]);
	});

	test("measures in one unit share one scale, the one the largest of their values takes", async () => {
		// Arrange
		arrangeRun();
		arrangeMeasures(() =>
			measures({}, [
				{
					name: "optimal_energy_capacity",
					unit: "MWh",
					dimensions: ["components"],
					rows: [{ group: CCGT, total: 3_000_000, values: null }],
				},
				{
					name: "installed_energy_capacity",
					unit: "MWh",
					dimensions: ["components"],
					rows: [{ group: CCGT, total: 900, values: null }],
				},
			]),
		);

		// Act
		await renderPage();
		const table = await findGrid();

		// Assert
		expect(headersOf(table)).toEqual([
			"Component type",
			"Component",
			"Optimal Energy CapacityTWh",
			"Installed Energy CapacityTWh",
		]);
		expect(rowsOf(table)).toEqual([["Generator", "ES1-ccgt", "3", "0.0009"]]);
	});

	test("a measure with a very large number of groups still tabulates", async () => {
		// Arrange
		arrangeRun();
		// More totals than a spread can pass as arguments on V8's default stack.
		const groups = 200_000;
		arrangeMeasures(() =>
			measures({}, [
				{
					name: "optimal_capacity",
					unit: "MW",
					dimensions: ["components"],
					rows: Array.from({ length: groups }, (_, index) => ({
						group: { component_type: "Generator", component: `g${index}` },
						total: 3_000_000,
						values: null,
					})),
				},
			]),
		);

		// Act
		await renderPage();
		const table = await findGrid();

		// Assert
		expect(headersOf(table)).toContain("Optimal CapacityTW");
	}, 30_000);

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
		await renderPage();
		const table = await findGrid();

		// Assert
		expect(headersOf(table)).toContain("Flow Cappower");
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
		await renderPage();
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
				"Optimal CapacityGW",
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
		await renderPage();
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
		await renderPage();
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
		await renderPage();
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
		await renderPage();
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
		await renderPage();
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

	test("the poll of a measure still being computed stops after an answer that the next poll cannot change", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		arrangeRun();
		const queries = arrangeMeasures(() =>
			queries.length === 1
				? measures({ measures_computing: ["supply"] }, [
						{ ...SUPPLY, rows: [] },
					])
				: problemResponse(
						409,
						"results-expired",
						"These results have expired.",
					),
		);
		await renderPage();
		await screen.findByText("supply is still being computed.");

		// Act
		await act(() => vi.advanceTimersByTimeAsync(RUN_POLL_MS));
		await waitFor(() => expect(queries).toHaveLength(2));
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(queries).toHaveLength(2);
		expect(screen.getByText("These results have expired.")).toBeVisible();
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
		await renderPage();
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

	test("on storage that keeps no measures the page says why and asks for none", async () => {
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
		await renderPage();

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
		await renderPage();

		// Assert
		expect(
			await screen.findByText("These results have expired."),
		).toBeVisible();
	});
});
