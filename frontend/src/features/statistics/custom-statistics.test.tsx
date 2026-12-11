import { getGetCapabilitiesQueryKey } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	DerivedValue,
	DerivedValueResult,
	DerivedValueResults,
	MeasureQuery,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsQueryKey,
	getGetNetworkQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkDerivedValueResultsMockHandler,
	getGetNetworkMockHandler,
	getQueryNetworkMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { useDerivedValueResults } from "@/features/statistics/use-derived-value-results";
import { measuresQueryOptions } from "@/features/statistics/utils";
import { arrange, CALLIOPE, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { gridText } from "@/test/grid-text";
import {
	act,
	renderWithQuery,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";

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
			{
				component_type: "Generator",
				component: "East",
				total: -12.5,
				values: null,
			},
			{
				component_type: "Generator",
				component: "West",
				total: "-Infinity",
				values: null,
			},
			{
				component_type: "Generator",
				component: "Far",
				total: "Infinity",
				values: null,
			},
			{
				component_type: "Generator",
				component: "Unset",
				total: "NaN",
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
	unit: "%",
	description: "",
	value: null,
	problem: {
		severity: "error",
		message: "supply(Generator) is zero everywhere.",
		position: null,
		end: null,
	},
};

const PENDING_MEASURE: DerivedValueResult = {
	...WIND_SHARE,
	value: { dimensions: [], rows: [] },
};

const NO_VALUE_OVER_TIME: DerivedValueResult = {
	...OVER_TIME,
	name: "Quiet price",
	value: { dimensions: ["time"], rows: [] },
};

const COMPONENT_NAMED: DerivedValueResult = {
	...BY_COMPONENT,
	name: "component",
	unit: "",
};

const NO_COMPONENTS: DerivedValueResult = {
	...BOTH,
	name: "Unmatched dispatch",
	value: { dimensions: ["components", "time"], rows: [] },
};

const COST: DerivedValueResult = {
	...WIND_SHARE,
	name: "Cost / MWh",
	unit: "£/MWh",
};

const CALLIOPE_BOTH: DerivedValueResult = {
	...BOTH,
	name: "Flow",
	value: {
		dimensions: ["components", "time"],
		rows: [
			{
				component_type: "TechNode",
				component: "ccgt:region1",
				total: 30,
				values: [10, 20],
			},
			{
				component_type: null,
				component: "ccgt:region1",
				total: 12,
				values: [5, 7],
			},
		],
	},
};

const LOOKALIKE_BOTH: DerivedValueResult = {
	...BOTH,
	name: "Lookalike",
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
				component: "North (Store)",
				total: 1,
				values: [1, 2],
			},
		],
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

interface Run {
	computing: string[];
	// A read of the measures by component type, held until it is released.
	probeHold?: Promise<void>;
	// The next read of the derived values answers when this is released.
	derivedHold?: Promise<void>;
	// A read of the measures by component type answers with this refusal or failure.
	probeAnswers?: () => Response;
}

function setUp(
	statistics: DerivedValueResult[],
	{
		solved = true,
		calliope = false,
		unversioned = false,
		run = { computing: [] } as Run,
		answer = (): DerivedValueResult[] | Response => statistics,
	} = {},
) {
	const network = arrange({
		...(calliope && { framework: "calliope", types: CALLIOPE }),
		resultsRunId: solved ? "run-1" : null,
		derivedValues: statistics.map(listed),
	});
	if (unversioned)
		server.use(getGetNetworkMockHandler({ ...network, version_id: null }));
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: ["carrier"],
		}),
	);
	const reads = {
		derived: [] as (string | null)[],
		measures: [] as string[],
		events: [] as string[],
		network,
	};
	server.use(
		getQueryNetworkMeasuresMockHandler(async ({ request }) => {
			const query = (await request.json()) as MeasureQuery;
			reads.measures.push(
				new URL(request.url).searchParams.get("version") ?? "current",
			);
			// The server refuses a measures read of a version that holds no results.
			if (!solved)
				throw problem(
					409,
					"/problems/network-not-solved",
					"The network is not solved.",
				);
			const isProbe = query.group_by?.join() === "component_type";
			if (isProbe) {
				reads.events.push("probe:asked");
				await run.probeHold;
				if (run.probeAnswers) {
					reads.events.push("probe:refused");
					throw run.probeAnswers();
				}
				reads.events.push(
					run.computing.length > 0 ? "probe:computing" : "probe:empty",
				);
			}
			return {
				version_id: new URL(request.url).searchParams.get("version") ?? "v1",
				timesteps: [],
				group_by: query.group_by ?? [],
				measures: [],
				measures_computing: run.computing,
				measures_unavailable: [],
			};
		}),
		getGetNetworkDerivedValueResultsMockHandler(async ({ request }) => {
			reads.derived.push(new URL(request.url).searchParams.get("version"));
			reads.events.push("derived");
			// The server refuses a read of a version that holds no results.
			if (!solved)
				throw problem(
					409,
					"/problems/network-not-solved",
					"The network is not solved.",
				);
			const answered = answer();
			const hold = run.derivedHold;
			run.derivedHold = undefined;
			await hold;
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

function deferred() {
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	return { held, release };
}

function Computing({ network }: { network: Network }) {
	const { computing } = useDerivedValueResults(network);
	return <p>{computing ? "computing" : "done"}</p>;
}

// A read answers in real time, so a poll that follows one is due only once it has.
async function advanceUntil(done: () => boolean) {
	for (let at = 0; at < 30 && !done(); at++) {
		await advance(RUN_POLL_MS);
		await new Promise((settle) => setTimeout(settle, 50));
	}
}

const advance = (ms: number) =>
	act(async () => vi.advanceTimersByTimeAsync(ms));

async function open(location = `${NETWORK}/statistics`) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "Statistics" });
	return rendered;
}

const section = () => screen.getByRole("region", { name: "Custom statistics" });
const statistic = (name: string) =>
	within(section()).getByRole("article", { name });
const found = async (name: string) => {
	const article = await within(section()).findByRole("article", { name });
	await waitFor(() =>
		expect(
			within(section()).queryByRole("status", {
				name: "Loading custom statistics",
			}),
		).toBeNull(),
	);
	return article;
};
const gridOf = async (article: HTMLElement, name: string) =>
	gridText(await within(article).findByRole("grid", { name }));

test("a figure, a table by component, one over time and both show beside the built-in table, each with its expression, unit and description", async () => {
	// Arrange
	setUp([WIND_SHARE, BY_COMPONENT, OVER_TIME, BOTH]);

	// Act
	await open();

	// Assert
	const share = await found("Wind share");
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
		["Generator", "East", "-12.5"],
		["Generator", "West", "−∞"],
		["Generator", "Far", "∞"],
		["Generator", "Unset", "NaN"],
	]);
	expect(await gridOf(statistic("System price"), "System price")).toEqual([
		["Timestep", "Value (£/MWh)"],
		["2030-01-01 00:00", "40"],
		["2030-01-01 01:00", "50"],
	]);
	expect(
		await gridOf(statistic("Dispatch"), "Dispatch: North (Generator)"),
	).toEqual([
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
	const dispatch = await found("Dispatch");

	// Act
	await userEvent.click(
		within(dispatch).getByRole("combobox", { name: "Component for Dispatch" }),
	);
	const offered = (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);
	await userEvent.click(screen.getByRole("option", { name: "North (Store)" }));

	// Assert
	expect(offered).toEqual(["North (Generator)", "North (Store)", "South"]);
	await waitFor(async () =>
		expect(await gridOf(dispatch, "Dispatch: North (Store)")).toEqual([
			["Timestep", "Value (MW)"],
			["2030-01-01 00:00", "5"],
			["2030-01-01 01:00", "7"],
		]),
	);
	expect(
		within(dispatch).getByRole("combobox", { name: "Component for Dispatch" }),
	).toHaveTextContent("North (Store)");
});

test("a statistic that failed shows its problem, and the others still show", async () => {
	// Arrange
	setUp([FAILING, WIND_SHARE]);

	// Act
	await open();

	// Assert
	const failed = await found("Curtailment share");
	expect(
		within(failed).getByText("supply(Generator) is zero everywhere."),
	).toBeVisible();
	expect(within(failed).getByText("%")).toBeVisible();
	expect(within(failed).queryByRole("grid")).toBeNull();
	expect(
		within(failed).queryByRole("button", { name: /Export CSV/ }),
	).toBeNull();
	expect(within(statistic("Wind share")).getByText("42.5")).toBeVisible();
});

test("while the solve's measures are still worked out, the values are read again on each poll, and the section adds no notice of its own", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const run: Run = { computing: ["supply"] };
	const reads = setUp([WIND_SHARE], {
		run,
		answer: () => [PENDING_MEASURE],
	});
	await open();
	expect(await within(section()).findByText("—")).toBeVisible();
	const before = reads.derived.length;

	// Act
	await advance(RUN_POLL_MS + 1000);

	// Assert
	await waitFor(() => expect(reads.derived.length).toBeGreaterThan(before));
	expect(
		within(section()).queryByRole("status", { name: "Still being worked out" }),
	).toBeNull();
});

test("once the last measure is worked out, the values are read once more, after that answer, and then no more", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const probe = deferred();
	const run: Run = { computing: ["supply"] };
	let ready = false;
	const reads = setUp([WIND_SHARE], {
		run,
		answer: () => [ready ? WIND_SHARE : PENDING_MEASURE],
	});
	await open();
	await within(section()).findByText("—");
	run.computing = [];
	run.probeHold = probe.held;
	const before = reads.derived.length;
	await advance(RUN_POLL_MS + 1000);
	await waitFor(() => {
		expect(reads.events).toContain("probe:asked");
		expect(reads.derived.length).toBeGreaterThan(before);
	});

	// Act
	ready = true;
	probe.release();

	// Assert
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	const answered = reads.events.lastIndexOf("probe:empty");
	expect(reads.events.slice(answered + 1)).toContain("derived");
	const settled = reads.derived.length;
	await advance(RUN_POLL_MS * 2);
	expect(reads.derived).toHaveLength(settled);
});

test("the final read replaces a read still in flight that holds the pending answer", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const probe = deferred();
	const poll = deferred();
	const run: Run = { computing: ["supply"] };
	let ready = false;
	const reads = setUp([WIND_SHARE], {
		run,
		answer: () => [ready ? WIND_SHARE : PENDING_MEASURE],
	});
	await open();
	await within(section()).findByText("—");
	run.computing = [];
	run.probeHold = probe.held;
	run.derivedHold = poll.held;
	const before = reads.derived.length;
	await advance(RUN_POLL_MS + 1000);
	await waitFor(() => {
		expect(reads.events).toContain("probe:asked");
		expect(reads.derived).toHaveLength(before + 1);
	});

	// Act
	ready = true;
	probe.release();

	// Assert
	await waitFor(() => expect(reads.derived).toHaveLength(before + 2));
	poll.release();
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(within(section()).queryByText("—")).toBeNull();
});

test("the values are first read after the measures read has answered, so a read cannot start before the backfill state is known", async () => {
	// Arrange
	const probe = deferred();
	const reads = setUp([WIND_SHARE], {
		run: { computing: [], probeHold: probe.held },
	});
	await open();
	await waitFor(() => expect(reads.events).toContain("probe:asked"));

	// Act
	await new Promise((done) => setTimeout(done, 100));

	// Assert
	expect(reads.derived).toEqual([]);
	probe.release();
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
});

test("Export CSV writes one statistic: a figure, by component, over time, and both with a line for every component and timestep", async () => {
	// Arrange
	setUp([WIND_SHARE, BY_COMPONENT, OVER_TIME, BOTH]);
	await open();
	await found("Dispatch");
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
		"Generator,East,-12.5",
		"Generator,West,-Infinity",
		"Generator,Far,Infinity",
		"Generator,Unset,NaN",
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

test("a version that holds no results lists its statistics, with their units, and says once to solve", async () => {
	// Arrange
	const reads = setUp([WIND_SHARE, BY_COMPONENT], { solved: false });

	// Act
	await open();

	// Assert
	const share = await found("Wind share");
	expect(within(share).getByText(WIND_SHARE.expression)).toBeVisible();
	expect(within(share).getByText("%")).toBeVisible();
	expect(
		within(statistic("Capacity by component")).getByText("MW"),
	).toBeVisible();
	expect(
		within(section()).getAllByText("Solve the network to see its value."),
	).toHaveLength(1);
	// The server decides whether the version holds results, so each read asks it and is
	// refused: the values, and the measures the table draws. Each names the version the
	// page shows, so an edit that cleared this version's results cannot answer from an
	// earlier solve.
	expect(reads.derived).toHaveLength(1);
	expect(reads.measures).toEqual(["v7", "v7"]);
});

test("an earlier version that holds no results says so once", async () => {
	// Arrange
	setUp([WIND_SHARE], { solved: false });

	// Act
	await open(`${NETWORK}/versions/v3/statistics`);

	// Assert
	expect(
		await within(section()).findByText("This version holds no results."),
	).toBeVisible();
	expect(
		within(section()).queryByText("Solve the network to see its value."),
	).toBeNull();
});

test("the current version's statistics are read at that version", async () => {
	// Arrange
	const reads = setUp([WIND_SHARE]);

	// Act
	await open();

	// Assert
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(new Set(reads.derived)).toEqual(new Set(["v7"]));
});

test("an earlier version's statistics are read at that version", async () => {
	// Arrange
	const reads = setUp([WIND_SHARE]);

	// Act
	await open(`${NETWORK}/versions/v3/statistics`);

	// Assert
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(new Set(reads.derived)).toEqual(new Set(["v3"]));
});

test("a warehouse that keeps no versions is read with no version", async () => {
	// Arrange
	const reads = setUp([WIND_SHARE], { unversioned: true });

	// Act
	await open();

	// Assert
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(new Set(reads.derived)).toEqual(new Set([null]));
});

test("a Calliope statistic over components and time names a component by its type only when another of the same name has one", async () => {
	// Arrange
	setUp([CALLIOPE_BOTH], { calliope: true });
	await open();
	const flow = await found("Flow");

	// Act
	await userEvent.click(
		within(flow).getByRole("combobox", { name: "Component for Flow" }),
	);

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual(["ccgt:region1 (TechNode)", "ccgt:region1"]);
});

test("a component named like another's name with its type stays apart from it in the picker", async () => {
	// Arrange
	setUp([LOOKALIKE_BOTH]);
	await open();
	const lookalike = await found("Lookalike");

	// Act
	await userEvent.click(
		within(lookalike).getByRole("combobox", {
			name: "Component for Lookalike",
		}),
	);
	const offered = (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);

	// Assert
	expect(new Set(offered).size).toBe(3);
});

test("a statistic that matched no component says so, with no picker or grid", async () => {
	// Arrange
	setUp([NO_COMPONENTS]);

	// Act
	await open();

	// Assert
	const unmatched = await found("Unmatched dispatch");
	expect(within(unmatched).getByText("No component matched")).toBeVisible();
	expect(within(unmatched).getByText("MW")).toBeVisible();
	expect(within(unmatched).queryByRole("combobox")).toBeNull();
	expect(within(unmatched).queryByRole("grid")).toBeNull();
});

test("Export CSV names the file for the network and statistic, with no character a file name cannot hold", async () => {
	// Arrange
	setUp([COST]);
	await open();
	await found("Cost / MWh");

	// Act
	await userEvent.click(
		within(statistic("Cost / MWh")).getByRole("button", {
			name: "Export CSV for Cost / MWh",
		}),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("zonal-Cost - MWh.csv");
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
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		}),
	);

	// Act
	await open();

	// Assert
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(reads.measures).toEqual([]);
});

test("a read that finds the version unsolved shows the no-solve state", async () => {
	// Arrange
	setUp([WIND_SHARE], {
		answer: () =>
			problem(
				409,
				"/problems/network-not-solved",
				"The version carries no results.",
			),
	});

	// Act
	await open();

	// Assert
	expect(
		await within(section()).findByText("Solve the network to see its value."),
	).toBeVisible();
	expect(within(section()).queryByRole("alert")).toBeNull();
	expect(within(statistic("Wind share")).getByText("%")).toBeVisible();
});

test("a refresh that failed keeps the values shown, says so, and Try again reads again", async () => {
	// Arrange
	let failing = false;
	setUp([WIND_SHARE], {
		answer: () =>
			failing
				? problem(500, "/problems/internal", "The warehouse did not answer.")
				: [WIND_SHARE],
	});
	const { queryClient } = await open();
	await within(await found("Wind share")).findByText("42.5");
	failing = true;
	await act(async () => {
		await queryClient.invalidateQueries({
			queryKey: getGetNetworkDerivedValueResultsQueryKey("gb", "zonal"),
		});
	});
	const alert = await within(section()).findByRole("alert");
	expect(alert).toHaveTextContent("Couldn't read the custom statistics.");
	expect(alert).toHaveTextContent("The warehouse did not answer.");
	expect(within(statistic("Wind share")).getByText("42.5")).toBeVisible();

	// Act
	failing = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() =>
		expect(within(section()).queryByRole("alert")).toBeNull(),
	);
	expect(within(statistic("Wind share")).getByText("42.5")).toBeVisible();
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
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
});

test("a first read that outlasts the measures poll is replaced by a fresh one when the measures read says done", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const first = deferred();
	const run: Run = { computing: ["supply"], derivedHold: first.held };
	let ready = false;
	const reads = setUp([WIND_SHARE], {
		run,
		answer: () => [ready ? WIND_SHARE : PENDING_MEASURE],
	});
	await open();
	await waitFor(() => expect(reads.derived).toHaveLength(1));
	run.computing = [];
	ready = true;

	// Act
	await advance(RUN_POLL_MS + 1000);

	// Assert
	await waitFor(() => expect(reads.derived.length).toBeGreaterThan(1));
	first.release();
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(within(section()).queryByText("—")).toBeNull();
});

test("a cached answer that still holds a pending value is read again when its version is revisited after the measures read says done", async () => {
	// Arrange
	const run: Run = { computing: ["supply"] };
	let ready = false;
	const reads = setUp([WIND_SHARE], {
		run,
		answer: () => [ready ? WIND_SHARE : PENDING_MEASURE],
	});
	const { queryClient, router } = await open();
	await within(section()).findByText("—");
	ready = true;
	run.computing = [];
	queryClient.setQueryData(
		measuresQueryOptions(
			{ project: "gb", name: "zonal", version: "v7", results: "run-1" },
			{ group_by: ["component_type"], filters: {} },
		).queryKey,
		{
			version_id: "v7",
			timesteps: [],
			group_by: ["component_type"],
			measures: [],
			measures_computing: [],
			measures_unavailable: [],
		},
	);
	await act(async () =>
		router.history.push(`${NETWORK}/versions/v3/statistics`),
	);
	// The article is replaced once its value arrives, so the text is read from a fresh one.
	await found("Wind share");
	await waitFor(() =>
		expect(statistic("Wind share")).toHaveTextContent("42.5"),
	);
	const before = reads.derived.length;

	// Act
	await act(async () => router.history.push(`${NETWORK}/statistics`));

	// Assert
	await waitFor(() => expect(reads.derived.length).toBeGreaterThan(before));
	expect(within(section()).queryByText("—")).toBeNull();
});

test("a measures read that failed is read again while it has failed, and the values follow it once it answers", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const run: Run = {
		computing: [],
		probeAnswers: () =>
			problem(500, "/problems/internal", "The warehouse did not answer."),
	};
	let ready = false;
	const reads = setUp([WIND_SHARE], {
		run,
		answer: () => [ready ? WIND_SHARE : PENDING_MEASURE],
	});
	await open();
	await within(section()).findByText("—");
	const count = (event: string) =>
		reads.events.filter((each) => each === event).length;
	const asked = () => count("probe:refused");

	await advanceUntil(() => asked() > 1);
	expect(asked()).toBeGreaterThan(1);
	const probe = deferred();
	run.probeAnswers = undefined;
	run.probeHold = probe.held;
	const before = reads.derived.length;
	const askedBefore = count("probe:asked");
	await advanceUntil(
		() => count("probe:asked") > askedBefore && reads.derived.length > before,
	);
	expect(count("probe:asked")).toBeGreaterThan(askedBefore);
	expect(reads.derived.length).toBeGreaterThan(before);

	// Act
	ready = true;
	probe.release();

	// Assert
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
});

test("values read while the capabilities read had failed are read again once the capabilities recover and the measures read says done", async () => {
	// Arrange
	let ready = false;
	const reads = setUp([WIND_SHARE], {
		answer: () => [ready ? WIND_SHARE : PENDING_MEASURE],
	});
	server.use(
		getGetCapabilitiesMockHandler(() => {
			throw problem(500, "/problems/internal", "Capabilities are down.");
		}),
	);
	const { queryClient } = await open();
	await within(section()).findByText("—");
	expect(reads.measures).toEqual([]);
	ready = true;
	server.use(getGetCapabilitiesMockHandler(capabilities()));

	// Act
	await act(async () =>
		queryClient.invalidateQueries({ queryKey: getGetCapabilitiesQueryKey() }),
	);

	// Assert
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
	expect(within(section()).queryByText("—")).toBeNull();
});

test("while a measures read has failed, the values are read again on each poll, whatever they hold", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const run: Run = {
		computing: [],
		probeAnswers: () =>
			problem(500, "/problems/internal", "The warehouse did not answer."),
	};
	const reads = setUp([WIND_SHARE], { run });
	await open();
	await within(await found("Wind share")).findByText("42.5");
	const before = reads.derived.length;

	// Act
	await advanceUntil(() => reads.derived.length > before);

	// Assert
	expect(reads.derived.length).toBeGreaterThan(before);
});

test("a measures read refused for kept results shows the statistics, and nothing is read again even while a value is pending", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const run: Run = {
		computing: [],
		probeAnswers: () =>
			problem(
				409,
				"/problems/results-expired",
				"Run run-1's results are no longer available.",
			),
	};
	const reads = setUp([WIND_SHARE], { run, answer: () => [PENDING_MEASURE] });

	// Act
	await open();

	// Assert
	expect(await within(section()).findByText("—")).toBeVisible();
	const settled = {
		derived: reads.derived.length,
		events: reads.events.length,
	};
	await advance(RUN_POLL_MS * 3);
	expect(reads.derived).toHaveLength(settled.derived);
	expect(reads.events).toHaveLength(settled.events);
});

test("the hook says whether the run's measures are still being worked out", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const run: Run = { computing: ["supply"] };
	const { network } = setUp([WIND_SHARE], { run });
	renderWithQuery(<Computing network={network} />);
	expect(await screen.findByText("computing")).toBeVisible();

	// Act
	run.computing = [];
	await advance(RUN_POLL_MS + 1000);

	// Assert
	expect(await screen.findByText("done")).toBeVisible();
});

test("a statistic over time that holds no value says so without naming a component", async () => {
	// Arrange
	setUp([NO_VALUE_OVER_TIME]);

	// Act
	await open();

	// Assert
	const quiet = await found("Quiet price");
	expect(within(quiet).getByText("No value")).toBeVisible();
	expect(within(quiet).queryByText("No component matched")).toBeNull();
	expect(within(quiet).getByText("£/MWh")).toBeVisible();
});

test("a by-component CSV keeps its value header apart from the key headers, even for a statistic named component", async () => {
	// Arrange
	setUp([COMPONENT_NAMED]);
	await open();
	await found("component");

	// Act
	await userEvent.click(
		within(statistic("component")).getByRole("button", {
			name: "Export CSV for component",
		}),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(((await downloads[0]?.text) ?? "").split(/\r?\n/)[0]).toBe(
		"component_type,component,component (value)",
	);
});

test("a new solve on a warehouse that keeps no versions is read only after its own measures read answers", async () => {
	// Arrange
	const run: Run = { computing: [] };
	const reads = setUp([WIND_SHARE], { unversioned: true, run });
	const { queryClient } = await open();
	await within(await found("Wind share")).findByText("42.5");
	const before = reads.derived.length;
	const probed = reads.measures.length;
	const probe = deferred();
	run.probeHold = probe.held;

	// Act
	await act(async () => {
		queryClient.setQueryData(getGetNetworkQueryKey("gb", "zonal"), {
			...reads.network,
			version_id: null,
			results_run_id: "run-2",
		});
	});

	// Assert
	// The read names no version on this warehouse, so the new solve shows as a new read.
	await waitFor(() => expect(reads.measures.length).toBeGreaterThan(probed));
	expect(
		await within(section()).findByRole("status", {
			name: "Loading custom statistics",
		}),
	).toBeVisible();
	expect(reads.derived).toHaveLength(before);
	probe.release();
	await waitFor(() => expect(reads.derived.length).toBeGreaterThan(before));
	expect(
		await within(await found("Wind share")).findByText("42.5"),
	).toBeVisible();
});
