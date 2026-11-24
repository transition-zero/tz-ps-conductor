import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { ComparedMeasure } from "@tz-ps-conductor/sdk/generated/model/comparedMeasure";
import type { ComparedRun } from "@tz-ps-conductor/sdk/generated/model/comparedRun";
import type { DerivedValueResult } from "@tz-ps-conductor/sdk/generated/model/derivedValueResult";
import type { RunComparison } from "@tz-ps-conductor/sdk/generated/model/runComparison";
import type { RunComparisonQuery } from "@tz-ps-conductor/sdk/generated/model/runComparisonQuery";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkConstraintVocabularyMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	capabilities,
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
	pypsaConstraintVocabulary,
	run,
} from "#/test/fixtures";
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

const FIRST = "11111111-aaaa-4bbb-8ccc-000000000001";
const SECOND = "22222222-aaaa-4bbb-8ccc-000000000002";
const PAGE = `/runs/compare?runs=${FIRST},${SECOND}`;

function compared(id: string, name: string, framework = "pypsa"): ComparedRun {
	return {
		run: run(id, {
			status: "succeeded",
			network: { project: "Iberia 2035", name, version_id: "v-1" },
			output_version_id: `${name}-solved`,
			finished_at: "2026-10-07T14:06:40Z",
		}),
		framework,
		version_id: `${name}-solved`,
		measures_computing: [],
		measures_unavailable: [],
	};
}

const RUNS = [compared(FIRST, "iberia-base"), compared(SECOND, "iberia-high")];

function scalar(name: string, total: number): DerivedValueResult {
	return {
		name,
		expression: "sum(Generator.p)",
		unit: "MWh",
		description: "",
		value: {
			dimensions: [],
			rows: [{ component_type: null, component: null, total, values: null }],
		},
		problem: null,
	};
}

function overTime(
	name: string,
	values: number[] | null,
	total: number,
): DerivedValueResult {
	return {
		name,
		expression: "sum(Generator.p, over=components)",
		unit: "MW",
		description: "",
		value: {
			dimensions: ["time"],
			rows: [{ component_type: null, component: null, total, values }],
		},
		problem: null,
	};
}

function notComparable(name: string): DerivedValueResult {
	return {
		name,
		expression: "sum(Generator.p, over=components)",
		unit: "MW",
		description: "",
		value: null,
		problem: {
			severity: "warning",
			message: "Not comparable: the runs are on different time axes.",
			position: null,
			end: null,
		},
	};
}

function comparison(overrides: Partial<RunComparison> = {}): RunComparison {
	return {
		runs: RUNS,
		timesteps: ["t0", "t1"],
		group_by: [],
		measures: [],
		derived_values: [],
		...overrides,
	};
}

function answer(
	respond: (query: RunComparisonQuery) => RunComparison | Response,
) {
	const asked: RunComparisonQuery[] = [];
	server.use(
		getGetCapabilitiesMockHandler(capabilities()),
		getGetFrameworkConstraintVocabularyMockHandler(pypsaConstraintVocabulary()),
		http.post("*/runs\\:compare", async ({ request }) => {
			const query = (await request.json()) as RunComparisonQuery;
			asked.push(query);
			const body = respond(query);
			return body instanceof Response ? body : HttpResponse.json(body);
		}),
	);
	return asked;
}

// The grid's columns are the name, any group keys and the unit, then one per run.
function rowNamed(grid: HTMLElement, name: RegExp) {
	const row = rowsOf(grid).find((cells) => name.test(cells[0] ?? ""));
	expect(row).toBeDefined();
	return row ?? [];
}

function cellsOf(grid: HTMLElement, name: RegExp) {
	return rowNamed(grid, name).slice(-RUNS.length);
}

// The totals grid comes first in its section, before any value over time.
async function firstGrid(region: string) {
	const section = await screen.findByRole("region", { name: region });
	return waitFor(() => {
		const grid = within(section).getAllByRole("grid")[0];
		expect(grid?.querySelector("[row-id]")).not.toBeNull();
		expect(headersOf(grid)).not.toContain("");
		return grid as HTMLElement;
	});
}

afterEach(() => {
	vi.useRealTimers();
});

describe("Run comparison page", () => {
	test("two runs on different networks compare side by side, with a missing custom statistic as a gap", async () => {
		// Arrange
		const asked = answer(() =>
			comparison({
				derived_values: [
					{
						name: "total",
						results: [scalar("total", 80), scalar("total", 90)],
					},
					{ name: "wind", results: [scalar("wind", 40), null] },
				],
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		const table = await firstGrid("Custom statistics");
		expect(headersOf(table)).toEqual([
			"Custom statistic",
			"Unit",
			expect.stringContaining("iberia-base"),
			expect.stringContaining("iberia-high"),
		]);
		expect(
			within(table).getByRole("link", { name: "Open iberia-high" }),
		).toHaveAttribute("href", expect.stringContaining(`/runs/${SECOND}`));
		expect(cellsOf(table, /^total/)).toEqual(["80", "90"]);
		expect(cellsOf(table, /^wind/)).toEqual(["40", "—"]);
		expect(asked[0]?.runs).toEqual([FIRST, SECOND]);
	});

	test("a run's link opens its output version's components, read-only", async () => {
		// Arrange
		answer(() =>
			comparison({
				derived_values: [
					{
						name: "total",
						results: [scalar("total", 80), scalar("total", 90)],
					},
				],
			}),
		);
		server.use(
			getGetNetworkMockHandler(
				network("Iberia 2035", "iberia-high", {
					framework: "PyPSA",
					component_counts: { generators: 2 },
				}),
			),
			getListFrameworkComponentTypesMockHandler(
				componentTypeSummaryPage([
					componentTypeSummary("Generator", "generators"),
				]),
			),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		const table = await firstGrid("Custom statistics");
		await waitFor(() =>
			expect(
				within(table).getByRole("link", { name: "Open iberia-high" }),
			).toHaveAttribute(
				"href",
				"/projects/Iberia%202035/networks/iberia-high/components/generators?version=iberia-high-solved",
			),
		);
	});

	test("each measure row takes one scale across the runs", async () => {
		// Arrange
		const supply: ComparedMeasure = {
			name: "supply",
			units: ["MWh", "MWh"],
			dimensions: ["components", "time"],
			absent_from: [],
			rows: [
				{
					group: {},
					cells: [
						{ total: 400_000, values: null },
						{ total: 2_000_000, values: null },
					],
				},
			],
		};
		const capacity: ComparedMeasure = {
			name: "optimal_capacity",
			units: ["MW", "MW"],
			dimensions: ["components"],
			absent_from: [],
			rows: [
				{
					group: {},
					cells: [
						{ total: 300, values: null },
						{ total: 450, values: null },
					],
				},
			],
		};
		answer(() => comparison({ measures: [supply, capacity] }));

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		const table = await findGrid("Measures");
		expect(rowNamed(table, /^supply/)[1]).toBe("TWh · total over time");
		expect(cellsOf(table, /^supply/)).toEqual(["0.4", "2"]);
		expect(rowNamed(table, /^optimal_capacity/)[1]).toBe("MW");
		expect(cellsOf(table, /^optimal_capacity/)).toEqual(["300", "450"]);
	});

	test("a measure a run's framework does not provide reads as not provided", async () => {
		// Arrange
		const revenue: ComparedMeasure = {
			name: "revenue",
			units: ["currency", "currency"],
			dimensions: ["components", "time"],
			absent_from: [SECOND],
			rows: [{ group: {}, cells: [{ total: 120, values: null }, null] }],
		};
		answer(() =>
			comparison({
				runs: [
					RUNS[0] as ComparedRun,
					compared(SECOND, "iberia-c", "calliope"),
				],
				measures: [revenue],
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		const table = await findGrid("Measures");
		expect(cellsOf(table, /^revenue/)).toEqual(["120", "Not provided"]);
	});

	test("each run's measure shows its own unit, scaled only within that unit", async () => {
		// Arrange
		const capacity: ComparedMeasure = {
			name: "optimal_capacity",
			units: ["MW", "power"],
			dimensions: ["components"],
			absent_from: [],
			rows: [
				{
					group: {},
					cells: [
						{ total: 300_000, values: null },
						{ total: 2_000, values: null },
					],
				},
			],
		};
		answer(() =>
			comparison({
				runs: [
					RUNS[0] as ComparedRun,
					compared(SECOND, "iberia-c", "calliope"),
				],
				measures: [capacity],
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		const table = await findGrid("Measures");
		expect(rowNamed(table, /^optimal_capacity/)[1]).toBe("By run");
		expect(cellsOf(table, /^optimal_capacity/)).toEqual([
			"300 GW",
			"2,000 power",
		]);
	});

	test("measures are grouped as the group-by asks", async () => {
		// Arrange
		const asked = answer((query) =>
			comparison({
				group_by: query.group_by ?? [],
				measures: [
					{
						name: "optimal_capacity",
						units: ["MW", "MW"],
						dimensions: ["components"],
						absent_from: [],
						rows:
							(query.group_by ?? []).length === 0
								? [{ group: {}, cells: [{ total: 30, values: null }, null] }]
								: [
										{
											group: { carrier: "gas" },
											cells: [{ total: 20, values: null }, null],
										},
										{
											group: { carrier: "wind" },
											cells: [
												{ total: 10, values: null },
												{ total: 5, values: null },
											],
										},
									],
					},
				],
			}),
		);
		await renderWithRouter({ initialLocation: PAGE });
		await findGrid("Measures");

		// Act
		await userEvent.click(screen.getByRole("combobox", { name: "Group by" }));
		await userEvent.click(
			await screen.findByRole("option", { name: "Carrier" }),
		);

		// Assert
		const table = await findGrid("Measures");
		await waitFor(() =>
			expect(rowsOf(table)).toEqual([
				["optimal_capacity", "gas", "MW", "20", "—"],
				["optimal_capacity", "wind", "MW", "10", "5"],
			]),
		);
		expect(asked.at(-1)?.group_by).toEqual(["carrier"]);
	});

	test("on different time axes a value over time reads as not comparable, and a single number still compares", async () => {
		// Arrange
		answer(() =>
			comparison({
				timesteps: null,
				derived_values: [
					{
						name: "total",
						results: [scalar("total", 80), scalar("total", 120)],
					},
					{
						name: "hourly",
						results: [notComparable("hourly"), notComparable("hourly")],
					},
				],
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		expect(
			await screen.findByText(
				"hourly: Not comparable: the runs are on different time axes.",
			),
		).toBeVisible();
		const table = await firstGrid("Custom statistics");
		expect(rowsOf(table).map((cells) => cells[0])).toEqual(["total"]);
		expect(cellsOf(table, /^total/)).toEqual(["80", "120"]);
		expect(
			screen.queryByRole("region", { name: "hourly over time" }),
		).toBeNull();
	});

	test("a value over time is left out of the totals and shown by timestep", async () => {
		// Arrange
		answer(() =>
			comparison({
				derived_values: [
					{
						name: "total",
						results: [scalar("total", 80), scalar("total", 80)],
					},
					{
						name: "hourly",
						results: [
							overTime("hourly", [40, 40], 80),
							overTime("hourly", [30, 50], 80),
						],
					},
				],
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		await findGrid("hourly over time");
		const table = await firstGrid("Custom statistics");
		expect(rowsOf(table).map((cells) => cells[0])).toEqual(["total"]);
	});

	test("runs on one time axis show a value over time by timestep", async () => {
		// Arrange
		answer(() =>
			comparison({
				derived_values: [
					{
						name: "hourly",
						results: [
							overTime("hourly", [40, 40], 80),
							overTime("hourly", [30, 50], 80),
						],
					},
				],
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		const table = await findGrid("hourly over time");
		expect(rowsOf(table)).toEqual([
			["t0", "40", "30"],
			["t1", "40", "50"],
		]);
		expect(
			screen.queryByText(
				"The runs are on different time axes, so values per timestep are left out.",
			),
		).toBeNull();
	});

	test("the poll of a run whose measures are still being computed stops after an answer that the next poll cannot change", async () => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const computing = {
			...compared(FIRST, "iberia-base"),
			measures_computing: ["supply"],
		};
		const asked = answer(() =>
			asked.length === 1
				? comparison({ runs: [computing, compared(SECOND, "iberia-high")] })
				: problemResponse(
						409,
						"results-expired",
						"These results have expired.",
					),
		);
		await renderWithRouter({ initialLocation: PAGE });
		await waitFor(() => expect(asked).toHaveLength(1));

		// Act
		await act(() => vi.advanceTimersByTimeAsync(5_000));
		await waitFor(() => expect(asked).toHaveLength(2));
		await act(() => vi.advanceTimersByTimeAsync(15_000));

		// Assert
		expect(asked).toHaveLength(2);
		expect(screen.getByText("These results have expired.")).toBeVisible();
	});

	test("a run that cannot be compared says why", async () => {
		// Arrange
		answer(() =>
			problemResponse(409, "run-unfinished", "The run has not finished yet."),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		expect(
			await screen.findByText("The run has not finished yet."),
		).toBeVisible();
	});
});
