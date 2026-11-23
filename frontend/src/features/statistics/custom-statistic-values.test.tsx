import type { DerivedValueResult } from "@tz-ps-conductor/sdk/generated/model/derivedValueResult";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { UnavailableMeasure } from "@tz-ps-conductor/sdk/generated/model/unavailableMeasure";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunDerivedValuesMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import { expressionOf } from "#/test/expression";
import { measureDescription, network, run, runPage } from "#/test/fixtures";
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
		http.post("*/runs/:id/measures\\:query", () =>
			HttpResponse.json({
				run_id: ID,
				timesteps: TIMESTEPS,
				group_by: ["component_type", "component"],
				measures: [],
				measures_computing: [],
				measures_unavailable: [],
			}),
		),
	);
}

async function renderPage() {
	const rendered = await renderWithRouter({
		initialLocation: `/projects/Iberia%202035/networks/iberia-base/statistics?run=${ID}`,
	});
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}

describe("Custom statistics", () => {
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
		arrangeRun({
			derived_values: values.map(({ name, expression, unit, description }) => ({
				name,
				expression,
				unit,
				description,
			})),
		});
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

	test("a number shows in the unit it was given", async () => {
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
		await renderPage();
		await screen.findByRole("region", { name: "Wind energy" });

		// Assert
		const wind = section("Wind energy");
		expect(
			wind.getByText(expressionOf('sum(supply(Generator[carrier="wind"]))')),
		).toBeVisible();
		expect(wind.getByText("1,234.5").parentElement).toHaveTextContent(
			"1,234.5MWh",
		);
		expect(wind.queryByRole("grid")).toBeNull();
	});

	test("a currency amount is not rescaled to thousands", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Congestion rent",
				unit: "currency",
				value: {
					dimensions: [],
					rows: [
						{
							component_type: null,
							component: null,
							total: 6400.008,
							values: null,
						},
					],
				},
			}),
		]);

		// Act
		await renderPage();
		await screen.findByRole("region", { name: "Congestion rent" });

		// Assert
		const rent = section("Congestion rent");
		expect(rent.getByText("6,400.008").parentElement).toHaveTextContent(
			"6,400.008currency",
		);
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
		await renderPage();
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
		await renderPage();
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
		await renderPage();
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
		await renderPage();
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
		expect(headersOf(table)).toEqual(["Timestep", "MW"]);
		expect(rowsOf(table)).toEqual([
			["t1", "1,000"],
			["t2", "2,000"],
			["t3", "3,000"],
		]);
	});

	test("each measure and built-in a custom statistic calls shows its unit", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Firm share",
				expression:
					'sum(supply(Generator)) / sum(supply(Generator[carrier="gas"])) * mean(capacity_factor(Generator)) / total_timestep_weight()',
			}),
		]);

		// Act
		await renderPage();
		await screen.findByRole("region", { name: "Firm share" });

		// Assert
		const units = await section("Firm share").findByRole("list", {
			name: "Units",
		});
		expect(
			within(units)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual([
			"supply MWh",
			"capacity_factor p.u.",
			"total_timestep_weight unitless",
		]);
	});

	test("a Calliope custom statistic shows the framework's own word for each unit", async () => {
		// Arrange
		arrangeRun();
		server.use(
			getGetFrameworkMeasuresMockHandler({
				measures: [
					measureDescription(
						"supply",
						"energy",
						["components", "time"],
						"Supply.",
					),
				],
				built_ins: [measureDescription("objective", "cost", [], "Objective.")],
			}),
		);
		arrangeDerived([
			derived({
				name: "Cost per energy",
				expression: "objective() / sum(supply(Generator))",
			}),
		]);

		// Act
		await renderPage();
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

	test("a custom statistic that cannot be worked out shows its problem", async () => {
		// Arrange
		arrangeRun();
		arrangeDerived([
			derived({
				name: "Broken",
				problem: {
					severity: "error",
					message: "`Generator.q` is not an attribute of Generator.",
					position: 10,
					end: 11,
				},
			}),
		]);

		// Act
		await renderPage();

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
		await renderPage();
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
		await renderPage();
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
		await renderPage();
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
		arrangeDerived([derived({ name: "Any" })], ["supply", "opex"]);

		// Act
		await renderPage();

		// Assert
		expect(
			await screen.findByText("supply and opex are still being computed."),
		).toBeVisible();
	});

	test("the poll of a value still being computed stops after an answer that the next poll cannot change", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		arrangeDerived(
			[
				derived({
					name: "Output",
					unit: "MW",
					value: { dimensions: ["components", "time"], rows: [] },
				}),
			],
			["supply"],
		);
		await renderPage();
		await screen.findByText("supply is still being computed.");
		let reads = 0;
		server.use(
			http.get("*/runs/:id/derived-values", () => {
				reads += 1;
				return problemResponse(
					409,
					"results-expired",
					"These results have expired.",
				);
			}),
		);

		// Act
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		await waitFor(() => expect(reads).toBe(1));
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(reads).toBe(1);
		expect(screen.getByText("These results have expired.")).toBeVisible();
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
		arrangeDerived(
			[derived({ name: "Any" })],
			[],
			[unavailable("supply"), unavailable("opex")],
		);
		await renderPage();
		await screen.findByText(
			`supply and opex are unavailable. ${OUT_OF_MEMORY}`,
		);

		// Act
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(reads).toHaveLength(1);
		server.events.removeAllListeners("request:start");
	});
});
