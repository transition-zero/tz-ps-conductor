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
import { getGetRunResponseMock } from "@tz-ps-conductor/sdk/generated/runs/runs.faker";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import axe from "axe-core";
import { delay } from "msw";
import { beforeEach, expect, test } from "vitest";
import { AREA_OPACITY } from "@/components/chart";
import { MetricCard } from "@/features/visualisation/metric-card";
import type { MetricCard as MetricCardContent } from "@/features/visualisation/model";
import { OBJECTIVE_CARD } from "@/test/dashboards";
import { renderWithQuery, screen, userEvent, waitFor } from "@/test/render";
import { server } from "@/test/server";

let run: Run;
let bodies: ValueQuery[];

const HOURS = Array.from(
	{ length: 24 * 14 },
	(_, hour) =>
		`2019-01-${String(1 + Math.floor(hour / 24)).padStart(2, "0")}T${String(hour % 24).padStart(2, "0")}:00`,
);

const network: Network = getGetNetworkResponseMock({
	project: "gb",
	name: "zonal",
	framework: "pypsa",
	version_id: "v8",
	results_run_id: "run-1",
	timesteps: HOURS,
});

const CURTAILMENT: MetricCardContent = {
	kind: "metric",
	id: "curtailment",
	cols: 3,
	rows: 2,
	label: "Total curtailment",
	source: {
		kind: "formula",
		component_type: "Generator",
		value: {
			id: "measure:curtailment(Generator)",
			name: "curtailment",
			expression: "curtailment(Generator)",
			unit: null,
		},
		aggregate: "sum",
		filter: null,
	},
	trend: false,
};

function answer(body: ValueQuery): GroupedValues {
	const overTime = body.group_by?.[0] === "time";
	const length = overTime ? (body.time?.bucket_starts?.length ?? 2) : 1;
	return {
		version_id: "v8",
		results_run_id: "run-1",
		expression: body.expression ?? "",
		unit: "MWh",
		varies_over_time: true,
		component_types: ["Generator"],
		aggregate: "sum",
		time: null,
		keys: [],
		series: [
			{
				groups: [],
				values: Array.from({ length }, (_, at) => 113_113_213.9 + at),
				negative: null,
			},
		],
		ignored_page_keys: [],
		columns: [],
	};
}

beforeEach(() => {
	run = getGetRunResponseMock({
		id: "run-1",
		status: "succeeded",
		solve_params: {},
		facts: [
			{
				name: "objective",
				label: "Objective",
				value: 4_716_000,
				unit: null,
				description: "Total system cost",
			},
		],
	});
	bodies = [];
	server.use(
		getGetRunMockHandler(({ params }) => ({ ...run, id: String(params.id) })),
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			bodies.push(body);
			return answer(body);
		}),
	);
});

const figure = (label: string) => screen.findByRole("figure", { name: label });

const withObjective = (value: number) => {
	run = {
		...run,
		facts: run.facts.map((fact) => ({ ...fact, value })),
	};
};

test("a run fact shows its value from the run, with no values:query", async () => {
	// Act
	renderWithQuery(<MetricCard network={network} card={OBJECTIVE_CARD} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent("4.716 × 106"),
	);
	expect(bodies).toEqual([]);
});

test("a run fact shows loading, not a dash, while the run is read", async () => {
	// Arrange
	server.use(
		getGetRunMockHandler(async () => {
			await delay("infinite");
			return run;
		}),
	);

	// Act
	renderWithQuery(<MetricCard network={network} card={OBJECTIVE_CARD} />);

	// Assert
	const objective = await figure("Objective");
	expect(objective.querySelector('[data-slot="skeleton"]')).not.toBeNull();
	expect(objective).not.toHaveTextContent("—");
});

test.each([
	[9_999_999, /^Objective1 × 107$/],
	[9_999_500, /^Objective(9\.999 × 106|1 × 107)$/],
	[0.0012, /^Objective1\.2 × 10-3$/],
	[Number.MIN_VALUE, /^Objective4\.941 × 10-324$/],
	[1234.567, /^Objective1,234\.57$/],
])("%d is shown in the run summary's form", async (value, shown) => {
	// Arrange
	withObjective(value);

	// Act
	renderWithQuery(<MetricCard network={network} card={OBJECTIVE_CARD} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent(shown),
	);
});

test("a fact's ⓘ says what it is", async () => {
	// Arrange
	renderWithQuery(<MetricCard network={network} card={OBJECTIVE_CARD} />);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "About Objective" }),
	);

	// Assert
	expect(await screen.findByText("Total system cost")).toBeInTheDocument();
});

test("a fact the run does not list shows a dash, and says the run did not record it", async () => {
	// Arrange
	run = { ...run, facts: [] };
	renderWithQuery(<MetricCard network={network} card={OBJECTIVE_CARD} />);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "About Objective" }),
	);

	// Assert
	expect(await figure("Objective")).toHaveTextContent(/^Objective—$/);
	expect(
		await screen.findByText("This run did not record Objective"),
	).toBeInTheDocument();
});

test("on a version with no solve a run fact shows a dash, and says to solve", async () => {
	// Arrange
	renderWithQuery(
		<MetricCard
			network={{ ...network, results_run_id: null }}
			card={OBJECTIVE_CARD}
		/>,
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "About Objective" }),
	);

	// Assert
	expect(await figure("Objective")).toHaveTextContent(/^Objective—$/);
	expect(
		await screen.findByText("Solve this version to see it"),
	).toBeInTheDocument();
});

test("a formula shows one number with its unit, from one request with no grouping", async () => {
	// Act
	renderWithQuery(<MetricCard network={network} card={CURTAILMENT} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Total curtailment")).toHaveTextContent(
			"1.131 × 108MWh",
		),
	);
	expect(bodies).toEqual([
		{
			expression: "curtailment(Generator)",
			group_by: [],
			aggregate: "sum",
		},
	]);
	expect(screen.queryByRole("img", { name: "Trend over time" })).toBeNull();
});

test("a formula with a trend draws a sparkline over a filled area from a second request, over time at the finest resolution of 60 points or fewer", async () => {
	// Act
	renderWithQuery(
		<MetricCard
			network={network}
			card={{ ...CURTAILMENT, trend: true, rows: 3 }}
		/>,
	);

	// Assert
	const sparkline = await screen.findByRole("img", { name: "Trend over time" });
	const area = sparkline.querySelector("polygon");
	expect(area).toHaveAttribute("fill", "currentColor");
	expect(area).toHaveAttribute("fill-opacity", String(AREA_OPACITY));
	expect(area?.getAttribute("points")).toMatch(/^0,100 .* 100,100$/);
	expect(bodies).toHaveLength(2);
	const trend = bodies.find(({ group_by }) => group_by?.[0] === "time");
	expect(trend).toMatchObject({
		expression: "curtailment(Generator)",
		group_by: ["time"],
		time: { offset: 0, limit: HOURS.length },
	});
	// Two weeks of hours: daily gives 14 points, where hourly would give 336.
	expect(trend?.time?.bucket_starts).toHaveLength(14);
});

test("a metric card has no accessibility violations", async () => {
	// Arrange
	const { container } = renderWithQuery(
		<MetricCard network={network} card={OBJECTIVE_CARD} />,
	);
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent("4.716 × 106"),
	);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});
