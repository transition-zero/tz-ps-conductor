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
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { RunSummary } from "@/features/visualisation/run-summary";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const CO2 =
	"sum(supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)";
const CURTAILMENT = "sum(curtailment(Generator))";
const PEAK = "max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))";

let run: Run;
let figures: Record<string, number | "refused">;
let bodies: ValueQuery[];

const network: Network = getGetNetworkResponseMock({
	project: "gb",
	name: "zonal",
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

beforeEach(() => {
	run = getGetRunResponseMock({
		id: "run-1",
		status: "succeeded",
		solve_params: { solver: "highs" },
		finished_at: new Date(Date.now() - 5 * 60_000).toISOString(),
		solve_seconds: 206,
		objective: 4_716_000,
	});
	figures = { [CO2]: 221_640, [CURTAILMENT]: 1_204, [PEAK]: 0.981 };
	bodies = [];
	server.use(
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
	renderWithQuery(<RunSummary network={network} />);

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
	renderWithQuery(<RunSummary network={network} />);

	// Assert
	await screen.findByText("Succeeded");
	expect(screen.queryByText("highs")).not.toBeInTheDocument();
});

test("a figure whose formula is refused shows a dash and the reason on hover, and the others still show", async () => {
	// Arrange
	figures[CURTAILMENT] = "refused";
	renderWithQuery(<RunSummary network={network} />);
	const curtailment = await figure("Curtailment");
	const dash = await within(curtailment).findByRole("button", {
		name: "Curtailment could not be worked out",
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
	expect(await figure("Peak line loading")).toHaveTextContent("98.1 %");
});

test("the run summary has no accessibility violations", async () => {
	// Arrange
	const { container } = renderWithQuery(<RunSummary network={network} />);
	await waitFor(async () =>
		expect(await figure("CO₂")).toHaveTextContent("221,640 t"),
	);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});
