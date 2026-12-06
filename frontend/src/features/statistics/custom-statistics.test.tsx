import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	DerivedValue,
	DerivedValueResult,
	DerivedValueResults,
	MeasureQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkDerivedValueResultsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getQueryRunMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { arrange, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { gridText } from "@/test/grid-text";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const TIMESTEPS = ["2030-01-01 00:00", "2030-01-01 01:00"];

const figure = (total: number): DerivedValueResult["value"] => ({
	dimensions: [],
	rows: [{ component_type: null, component: null, total, values: null }],
});

const WIND_SHARE: DerivedValueResult = {
	name: "Wind share",
	expression: 'sum(supply(Generator[carrier="wind"])) / sum(supply(Generator))',
	unit: "%",
	description: "Share of supply from wind.",
	value: figure(42.5),
	problem: null,
};

const BY_COMPONENT: DerivedValueResult = {
	name: "Capacity by component",
	expression: "optimal_capacity(Generator) + optimal_capacity(Store)",
	unit: "MW",
	description: "",
	value: {
		dimensions: ["components"],
		rows: [
			{
				component_type: "Generator",
				component: "North",
				total: 1842.6,
				values: null,
			},
			{
				component_type: "Store",
				component: "North",
				total: 300,
				values: null,
			},
			{
				component_type: "Generator",
				component: "South",
				total: 850,
				values: null,
			},
		],
	},
	problem: null,
};

const OVER_TIME: DerivedValueResult = {
	name: "System price",
	expression: "mean(Bus.marginal_price)",
	unit: "£/MWh",
	description: "",
	value: {
		dimensions: ["time"],
		rows: [
			{
				component_type: null,
				component: null,
				total: 90,
				values: [40, 50],
			},
		],
	},
	problem: null,
};

const BOTH: DerivedValueResult = {
	name: "Dispatch",
	expression: "supply(Generator) + withdrawal(Store)",
	unit: "MW",
	description: "",
	value: {
		dimensions: ["components", "time"],
		rows: [
			{
				component_type: "Generator",
				component: "North",
				total: 30,
				values: [10, 20],
			},
			{
				component_type: "Store",
				component: "North",
				total: 12,
				values: [5, 7],
			},
			{
				component_type: "Generator",
				component: "South",
				total: 1,
				values: [1, null],
			},
		],
	},
	problem: null,
};

const FAILING: DerivedValueResult = {
	name: "Curtailment share",
	expression: "curtailment(Generator) / supply(Generator)",
	unit: "",
	description: "",
	value: null,
	problem: {
		severity: "error",
		message: "supply(Generator) is zero everywhere.",
		position: null,
		end: null,
	},
};

const listed = ({
	name,
	expression,
	unit,
	description,
}: DerivedValueResult): DerivedValue => ({
	name,
	expression,
	unit,
	description,
});

const downloads = captureDownloads();

afterEach(() => {
	vi.useRealTimers();
});

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

// Each statistic is answered as the server would for its version's results.
function setUp(
	statistics: DerivedValueResult[],
	{
		solved = true,
		computing = { measures: [] as string[] },
		answer = (): DerivedValueResult[] | Response => statistics,
	} = {},
) {
	arrange({
		resultsRunId: solved ? "run-1" : null,
		derivedValues: statistics.map(listed),
	});
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: ["carrier"],
		}),
	);
	const reads = { derived: [] as (string | null)[], measures: [] as string[] };
	server.use(
		getQueryRunMeasuresMockHandler(async ({ params, request }) => {
			const query = (await request.json()) as MeasureQuery;
			reads.measures.push(String(params.id));
			return {
				run_id: String(params.id),
				timesteps: [],
				group_by: query.group_by ?? [],
				measures: [],
				measures_computing: computing.measures,
				measures_unavailable: [],
			};
		}),
		getGetNetworkDerivedValueResultsMockHandler(({ request }) => {
			reads.derived.push(new URL(request.url).searchParams.get("version"));
			const answered = answer();
			if (answered instanceof Response) throw answered;
			return {
				version_id: "v7",
				authoring_run_id: "run-1",
				timesteps: TIMESTEPS,
				derived_values: answered,
				measures_computing: [],
				measures_unavailable: [],
				is_live: true,
			} satisfies DerivedValueResults;
		}),
	);
	return reads;
}

async function open(location = `${NETWORK}/statistics`) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "Statistics" });
	return rendered;
}

const section = () => screen.getByRole("region", { name: "Custom statistics" });
const statistic = (name: string) =>
	within(section()).getByRole("article", { name });
const gridOf = async (article: HTMLElement, name: string) =>
	gridText(await within(article).findByRole("grid", { name }));

test("a figure, a table by component, one over time and both show beside the built-in table, each with its expression, unit and description", async () => {
	// Arrange
	setUp([WIND_SHARE, BY_COMPONENT, OVER_TIME, BOTH]);

	// Act
	await open();

	// Assert
	const share = await within(section()).findByRole("article", {
		name: "Wind share",
	});
	expect(within(share).getByText("42.5")).toBeVisible();
	expect(within(share).getByText("%")).toBeVisible();
	expect(within(share).getByText(WIND_SHARE.expression)).toBeVisible();
	expect(within(share).getByText("Share of supply from wind.")).toBeVisible();
	expect(
		await gridOf(statistic("Capacity by component"), "Capacity by component"),
	).toEqual([
		["Component type", "Component", "Value (MW)"],
		["Generator", "North", "1,842.6"],
		["Store", "North", "300"],
		["Generator", "South", "850"],
	]);
	expect(await gridOf(statistic("System price"), "System price")).toEqual([
		["Timestep", "Value (£/MWh)"],
		["2030-01-01 00:00", "40"],
		["2030-01-01 01:00", "50"],
	]);
	expect(await gridOf(statistic("Dispatch"), "Dispatch")).toEqual([
		["Timestep", "Value (MW)"],
		["2030-01-01 00:00", "10"],
		["2030-01-01 01:00", "20"],
	]);
	expect(
		screen.getByRole("region", { name: "Built-in statistics" }),
	).toBeVisible();
});

test("a statistic over components and time shows the component picked over time, and two components of different types with one name stay apart", async () => {
	// Arrange
	setUp([BOTH]);
	await open();
	const dispatch = await within(section()).findByRole("article", {
		name: "Dispatch",
	});

	// Act
	await userEvent.click(
		within(dispatch).getByRole("combobox", { name: "Component" }),
	);
	const offered = (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);
	await userEvent.click(screen.getByRole("option", { name: "North (Store)" }));

	// Assert
	expect(offered).toEqual(["North (Generator)", "North (Store)", "South"]);
	await waitFor(async () =>
		expect(await gridOf(dispatch, "Dispatch")).toEqual([
			["Timestep", "Value (MW)"],
			["2030-01-01 00:00", "5"],
			["2030-01-01 01:00", "7"],
		]),
	);
	expect(
		within(dispatch).getByRole("combobox", { name: "Component" }),
	).toHaveTextContent("North (Store)");
});

test("a statistic that failed shows its problem, and the others still show", async () => {
	// Arrange
	setUp([FAILING, WIND_SHARE]);

	// Act
	await open();

	// Assert
	const failed = await within(section()).findByRole("article", {
		name: "Curtailment share",
	});
	expect(
		within(failed).getByText("supply(Generator) is zero everywhere."),
	).toBeVisible();
	expect(within(failed).queryByRole("grid")).toBeNull();
	expect(
		within(failed).queryByRole("button", { name: /Export CSV/ }),
	).toBeNull();
	expect(within(statistic("Wind share")).getByText("42.5")).toBeVisible();
});

test("while the solve's measures are still worked out, the section says so, and a statistic that reads one fills in once it is", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const run = { measures: ["supply"] };
	setUp([WIND_SHARE], {
		computing: run,
		answer: () => [
			run.measures.length > 0
				? {
						...WIND_SHARE,
						value: null,
						problem: {
							severity: "error",
							message: "supply has no rows yet.",
							position: null,
							end: null,
						},
					}
				: WIND_SHARE,
		],
	});
	await open();
	expect(
		await within(section()).findByRole("status", {
			name: "Still being worked out",
		}),
	).toHaveTextContent("Supply");
	expect(
		await within(section()).findByText("supply has no rows yet."),
	).toBeVisible();

	// Act
	run.measures = [];
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	await waitFor(() =>
		expect(within(statistic("Wind share")).getByText("42.5")).toBeVisible(),
	);
	expect(
		within(section()).queryByRole("status", { name: "Still being worked out" }),
	).toBeNull();
	expect(screen.queryByText("supply has no rows yet.")).toBeNull();
});

test("Export CSV writes one statistic: a figure, by component, over time, and both with a line for every component and timestep", async () => {
	// Arrange
	setUp([WIND_SHARE, BY_COMPONENT, OVER_TIME, BOTH]);
	await open();
	await within(section()).findByRole("article", { name: "Dispatch" });
	const exported = async (name: string) => {
		const before = downloads.length;
		await userEvent.click(
			within(statistic(name)).getByRole("button", {
				name: `Export CSV for ${name}`,
			}),
		);
		await waitFor(() => expect(downloads).toHaveLength(before + 1));
		return (await downloads.at(-1)?.text)?.split(/\r?\n/);
	};

	// Act
	const share = await exported("Wind share");
	const byComponent = await exported("Capacity by component");
	const overTime = await exported("System price");
	const both = await exported("Dispatch");

	// Assert
	expect(downloads.map(({ fileName }) => fileName)).toEqual([
		"zonal-Wind share.csv",
		"zonal-Capacity by component.csv",
		"zonal-System price.csv",
		"zonal-Dispatch.csv",
	]);
	expect(share).toEqual(["Wind share (%)", "42.5"]);
	expect(byComponent).toEqual([
		"component_type,component,Capacity by component (MW)",
		"Generator,North,1842.6",
		"Store,North,300",
		"Generator,South,850",
	]);
	expect(overTime).toEqual([
		"timestep,System price (£/MWh)",
		"2030-01-01 00:00,40",
		"2030-01-01 01:00,50",
	]);
	expect(both).toEqual([
		"component_type,component,timestep,Dispatch (MW)",
		"Generator,North,2030-01-01 00:00,10",
		"Generator,North,2030-01-01 01:00,20",
		"Store,North,2030-01-01 00:00,5",
		"Store,North,2030-01-01 01:00,7",
		"Generator,South,2030-01-01 00:00,1",
		"Generator,South,2030-01-01 01:00,",
	]);
});

test("a network with no custom statistics says so, and reads none", async () => {
	// Arrange
	const reads = setUp([]);

	// Act
	await open();

	// Assert
	expect(
		await within(section()).findByText("No custom statistics"),
	).toBeVisible();
	expect(reads.derived).toEqual([]);
});

test("a version no solve wrote lists its statistics and says to solve, and reads none", async () => {
	// Arrange
	const reads = setUp([WIND_SHARE], { solved: false });

	// Act
	await open();

	// Assert
	const share = await within(section()).findByRole("article", {
		name: "Wind share",
	});
	expect(within(share).getByText(WIND_SHARE.expression)).toBeVisible();
	expect(
		within(share).getByText("Solve the network to see its value."),
	).toBeVisible();
	expect(reads.derived).toEqual([]);
	expect(reads.measures).toEqual([]);
});

test("an earlier version's statistics are read at that version", async () => {
	// Arrange
	const reads = setUp([WIND_SHARE]);

	// Act
	await open(`${NETWORK}/versions/v3/statistics`);

	// Assert
	expect(
		await within(statistic("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(new Set(reads.derived)).toEqual(new Set(["v3"]));
});

test("a server that keeps no run measures still shows the statistics, and reads no measures", async () => {
	// Arrange
	const reads = setUp([WIND_SHARE]);
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This warehouse keeps no run measures.",
			},
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);

	// Act
	await open();

	// Assert
	expect(
		await within(statistic("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(reads.measures).toEqual([]);
});

test("a solve whose results are no longer kept says so in the section", async () => {
	// Arrange
	setUp([WIND_SHARE], {
		answer: () =>
			problem(
				409,
				"/problems/results-expired",
				"Run run-1's results are no longer available.",
			),
	});

	// Act
	await open();

	// Assert
	const expired = await within(section()).findByRole("alert");
	expect(expired).toHaveTextContent("This solve's results are no longer kept");
	expect(expired).toHaveTextContent(
		"Run run-1's results are no longer available.",
	);
	expect(within(section()).queryByRole("grid")).toBeNull();
});

test("a failed read says so, and Try again reads again", async () => {
	// Arrange
	let failing = true;
	setUp([WIND_SHARE], {
		answer: () =>
			failing
				? problem(500, "/problems/internal", "The warehouse did not answer.")
				: [WIND_SHARE],
	});
	await open();
	const alert = await within(section()).findByRole("alert");
	expect(alert).toHaveTextContent("Couldn't read the custom statistics.");
	expect(alert).toHaveTextContent("The warehouse did not answer.");

	// Act
	failing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(
		await within(statistic("Wind share")).findByText("42.5"),
	).toBeVisible();
});
