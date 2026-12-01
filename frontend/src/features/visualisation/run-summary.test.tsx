import type {
	GroupedValues,
	Network,
	Run,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkResponseMock,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkFiguresMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunResponseMock } from "@tz-ps-conductor/sdk/generated/runs/runs.faker";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import axe from "axe-core";
import { delay, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RunSummary } from "@/features/visualisation/run-summary";
import { renderWithQuery, screen, userEvent, waitFor } from "@/test/render";
import { server, figures as serverFigures } from "@/test/server";

const CO2 =
	"sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions))";
const CURTAILMENT = "sum(curtailment(Generator))";
const PEAK = "max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))";

let run: Run;
let figures: Record<string, number | "refused">;
let bodies: ValueQuery[];
let asked: string[];

const network: Network = getGetNetworkResponseMock({
	project: "gb",
	name: "zonal",
	framework: "pypsa",
	version_id: "v8",
	results_run_id: "run-1",
	timesteps: Array.from({ length: 24 }, (_, hour) => `2011-01-01T${hour}:00`),
});

function one(body: ValueQuery, value: number): GroupedValues {
	return {
		version_id: "v8",
		results_run_id: "run-1",
		expression: body.expression,
		unit: null,
		varies_over_time: false,
		component_types: ["Generator"],
		aggregate: "sum",
		time: null,
		keys: [],
		series: [{ groups: [], values: [value], negative: null }],
	};
}

const NOW = new Date("2026-11-26T12:00:00Z");

afterEach(() => {
	vi.useRealTimers();
});

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	run = getGetRunResponseMock({
		id: "run-1",
		status: "succeeded",
		solve_params: { solver: "highs" },
		finished_at: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
		solve_seconds: 206,
		objective: 4_716_000,
	});
	figures = { [CO2]: 221_640, [CURTAILMENT]: 1_204, [PEAK]: 0.981 };
	bodies = [];
	asked = [];
	server.use(
		getGetFrameworkFiguresMockHandler(({ params }) => {
			const framework = String(params.framework);
			asked.push(framework.toLowerCase());
			return framework.toLowerCase() === "pypsa"
				? serverFigures()
				: { figures: [] };
		}),
		getGetRunMockHandler(({ params }) => ({ ...run, id: String(params.id) })),
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			bodies.push(body);
			const figure = figures[body.expression];
			if (figure === "refused")
				throw HttpResponse.json(
					{
						type: "/problems/invalid-derived-values",
						title: "Refused",
						status: 422,
						detail: "This network has no curtailment to read.",
					},
					{
						status: 422,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return one(body, figure ?? 0);
		}),
	);
});

const figure = (label: string) => screen.findByRole("figure", { name: label });

test("a version with results shows its run and its four figures", async () => {
	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	expect(await screen.findByText("Succeeded")).toBeInTheDocument();
	expect(screen.getByText("highs")).toBeInTheDocument();
	expect(screen.getByText("Solved 5m ago")).toBeInTheDocument();
	expect(screen.getByText("Solve time 3m 26s")).toBeInTheDocument();
	expect(screen.getByText("24 snapshots")).toBeInTheDocument();
	expect(await figure("Objective")).toHaveTextContent("4.716 × 106");
	await waitFor(async () =>
		expect(await figure("CO₂")).toHaveTextContent("221,640 t"),
	);
	await waitFor(async () =>
		expect(await figure("Curtailment")).toHaveTextContent("1,204 MWh"),
	);
	await waitFor(async () =>
		expect(await figure("Peak line loading")).toHaveTextContent("98.1 %"),
	);
	expect(bodies).toEqual(
		expect.arrayContaining([
			{ expression: CO2, group_by: [] },
			{ expression: CURTAILMENT, group_by: [] },
			{ expression: PEAK, group_by: [] },
		]),
	);
});

test("a run that names no solver shows no solver", async () => {
	// Arrange
	run = { ...run, solve_params: {} };

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await screen.findByText("Succeeded");
	expect(screen.queryByText("highs")).not.toBeInTheDocument();
});

test("a figure whose formula is refused shows a dash and the reason on hover, and the others still show", async () => {
	// Arrange
	figures[CURTAILMENT] = "refused";
	renderWithQuery(<RunSummary runId="run-1" network={network} />);
	// The tile is drawn loading before the figures read answers, so query the whole screen
	// rather than inside the tile, which is replaced when the read lands.
	const dash = await screen.findByRole("button", {
		name: "Curtailment: This network has no curtailment to read.",
	});

	// Act
	await userEvent.hover(dash);

	// Assert
	expect(dash).toHaveTextContent("—");
	expect(
		await screen.findByText("This network has no curtailment to read."),
	).toBeInTheDocument();
	await waitFor(async () =>
		expect(await figure("CO₂")).toHaveTextContent("221,640 t"),
	);
	await waitFor(async () =>
		expect(await figure("Peak line loading")).toHaveTextContent("98.1 %"),
	);
});

test("the run summary has no accessibility violations", async () => {
	// Arrange
	const { container } = renderWithQuery(
		<RunSummary runId="run-1" network={network} />,
	);
	await waitFor(async () =>
		expect(await figure("CO₂")).toHaveTextContent("221,640 t"),
	);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});

test("a network not on PyPSA shows Objective but none of the formula figures", async () => {
	// Act
	renderWithQuery(
		<RunSummary
			runId="run-1"
			network={{ ...network, framework: "calliope" }}
		/>,
	);

	// Assert
	await waitFor(() => expect(asked).toContain("calliope"));
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent("4.716 × 106"),
	);
	expect(screen.queryByRole("figure", { name: "CO₂" })).toBeNull();
	expect(screen.queryByRole("figure", { name: "Curtailment" })).toBeNull();
	expect(
		screen.queryByRole("figure", { name: "Peak line loading" }),
	).toBeNull();
	expect(bodies).toEqual([]);
});

test("Objective shows loading, not a dash, while the run is read", async () => {
	// Arrange
	server.use(
		getGetRunMockHandler(async () => {
			await delay("infinite");
			return run;
		}),
	);

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	const objective = await figure("Objective");
	expect(objective.querySelector('[data-slot="skeleton"]')).not.toBeNull();
	expect(objective).not.toHaveTextContent("—");
});

test("an objective whose leading figure rounds up to ten moves to the next power", async () => {
	// Arrange
	run = { ...run, objective: 9_999_999 };

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent(/^Objective1 × 107$/),
	);
});

test("an objective is rounded once, so 9,999,500 never shows as ten", async () => {
	// Arrange
	run = { ...run, objective: 9_999_500 };

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent(
			/^Objective(9\.999 × 106|1 × 107)$/,
		),
	);
});

test("an objective too small for two decimals shows in powers of ten, not as zero", async () => {
	// Arrange
	run = { ...run, objective: 0.0012 };

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent(
			/^Objective1\.2 × 10-3$/,
		),
	);
});

test("an objective at the bottom of the number range shows in powers of ten, not as infinity", async () => {
	// Arrange
	run = { ...run, objective: Number.MIN_VALUE };

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent(
			/^Objective4\.941 × 10-324$/,
		),
	);
});

test("a run that cannot be read says so, with Try again, and the formula figures still show", async () => {
	// Arrange
	let refuse = true;
	server.use(
		getGetRunMockHandler(() => {
			if (refuse)
				throw HttpResponse.json(
					{
						type: "/problems/store-unavailable",
						title: "Unavailable",
						status: 503,
						detail: "The store is down.",
					},
					{
						status: 503,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return run;
		}),
	);
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Act
	expect(await screen.findByText("The store is down.")).toBeInTheDocument();
	await waitFor(async () =>
		expect(await figure("CO₂")).toHaveTextContent("221,640 t"),
	);
	refuse = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await screen.findByText("Succeeded")).toBeInTheDocument();
	expect(screen.queryByText("The store is down.")).not.toBeInTheDocument();
});

test("the tiles are the figures the server declares, not a list the app holds", async () => {
	// Arrange
	// A formula and a unit the app has never held, so a hardcoded client fails.
	const INVENTED = "sum(Generator.p_nom)";
	figures = { [INVENTED]: 7.5 };
	server.use(
		getGetFrameworkFiguresMockHandler({
			figures: [
				{
					name: "curtailment",
					expression: INVENTED,
					unit: "GW",
					is_result_figure: true,
					group_by: null,
					aggregate: null,
				},
			],
		}),
	);

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Curtailment")).toHaveTextContent("7.5 GW"),
	);
	expect(screen.queryByRole("figure", { name: "CO₂" })).toBeNull();
	expect(
		screen.queryByRole("figure", { name: "Peak line loading" }),
	).toBeNull();
	expect(bodies).toEqual([{ expression: INVENTED, group_by: [] }]);
});

test("a grouped figure and an input figure draw no tile here", async () => {
	// Arrange
	// Curtailment must draw, so the absence checks run after the list arrived.
	server.use(
		getGetFrameworkFiguresMockHandler({
			figures: [
				{
					name: "curtailment",
					expression: CURTAILMENT,
					unit: "MWh",
					is_result_figure: true,
					group_by: null,
					aggregate: null,
				},
				{
					name: "co2_emissions",
					expression: CO2,
					unit: "t",
					is_result_figure: false,
					group_by: null,
					aggregate: null,
				},
				{
					name: "peak_line_loading",
					expression: PEAK,
					unit: "p.u.",
					is_result_figure: true,
					group_by: "carrier",
					aggregate: "sum",
				},
			],
		}),
	);

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Curtailment")).toHaveTextContent("1,204 MWh"),
	);
	expect(screen.queryByRole("figure", { name: "CO₂" })).toBeNull();
	expect(
		screen.queryByRole("figure", { name: "Peak line loading" }),
	).toBeNull();
	expect(bodies).toEqual([{ expression: CURTAILMENT, group_by: [] }]);
});

test("a figure list that cannot be read says so and offers Try again", async () => {
	// Arrange
	let refuse = true;
	server.use(
		getGetFrameworkFiguresMockHandler(() => {
			if (refuse)
				throw HttpResponse.json(
					{
						type: "/problems/internal-error",
						title: "Unavailable",
						status: 503,
						detail: "The figures could not be read.",
					},
					{
						status: 503,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return {
				figures: [
					{
						name: "curtailment",
						expression: CURTAILMENT,
						unit: "MWh",
						is_result_figure: true,
						group_by: null,
						aggregate: null,
					},
				],
			};
		}),
	);
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Act
	expect(
		await screen.findByText("The figures could not be read."),
	).toBeInTheDocument();
	expect(screen.queryByRole("figure", { name: "Curtailment" })).toBeNull();
	refuse = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(async () =>
		expect(await figure("Curtailment")).toHaveTextContent("1,204 MWh"),
	);
	expect(
		screen.queryByText("The figures could not be read."),
	).not.toBeInTheDocument();
});

test("a framework this deployment has not installed shows no banner and no formula tile", async () => {
	// Arrange
	// The server keeps a network readable without its framework, and answers the figures
	// read a 404 that no retry can clear.
	server.use(
		getGetFrameworkFiguresMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/framework-not-found",
					title: "Framework not found",
					status: 404,
					detail: "This deployment has not installed calliope.",
				},
				{
					status: 404,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	renderWithQuery(
		<RunSummary
			runId="run-1"
			network={{ ...network, framework: "calliope" }}
		/>,
	);

	// Assert
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent("4.716 × 106"),
	);
	expect(
		screen.queryByRole("button", { name: "Try again" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByText("This deployment has not installed calliope."),
	).not.toBeInTheDocument();
	expect(screen.queryByRole("figure", { name: "CO₂" })).toBeNull();
	expect(bodies).toEqual([]);
});

test("the formula tiles are drawn, loading, before the figures read answers", async () => {
	// Arrange
	server.use(
		getGetFrameworkFiguresMockHandler(async () => {
			await delay("infinite");
			return serverFigures();
		}),
	);

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	expect(await figure("CO₂")).toBeInTheDocument();
	expect(await figure("Curtailment")).toBeInTheDocument();
	expect(await figure("Peak line loading")).toBeInTheDocument();
	expect(bodies).toEqual([]);
});
