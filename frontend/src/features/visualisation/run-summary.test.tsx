import type {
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
import { delay, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RunSummary } from "@/features/visualisation/run-summary";
import { renderWithQuery, screen, userEvent, waitFor } from "@/test/render";
import { server } from "@/test/server";

let run: Run;
let bodies: ValueQuery[];

const network: Network = getGetNetworkResponseMock({
	project: "gb",
	name: "zonal",
	framework: "pypsa",
	version_id: "v8",
	results_run_id: "run-1",
	timesteps: Array.from({ length: 24 }, (_, hour) => `2011-01-01T${hour}:00`),
});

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
	bodies = [];
	server.use(
		getGetRunMockHandler(({ params }) => ({ ...run, id: String(params.id) })),
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			bodies.push((await request.clone().json()) as ValueQuery);
			throw HttpResponse.json(null, { status: 500 });
		}),
	);
});

const figure = (label: string) => screen.findByRole("figure", { name: label });

test("a version with results shows its run and its objective", async () => {
	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	expect(await screen.findByText("Succeeded")).toBeInTheDocument();
	expect(screen.getByText("highs")).toBeInTheDocument();
	expect(screen.getByText("Solved 5m ago")).toBeInTheDocument();
	expect(screen.getByText("Solve time 3m 26s")).toBeInTheDocument();
	expect(screen.getByText("24 snapshots")).toBeInTheDocument();
	expect(await figure("Objective")).toHaveTextContent("4.716 × 106");
	expect(screen.queryByRole("figure", { name: "CO₂" })).toBeNull();
	expect(bodies).toEqual([]);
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

test("the run summary has no accessibility violations", async () => {
	// Arrange
	const { container } = renderWithQuery(
		<RunSummary runId="run-1" network={network} />,
	);
	await waitFor(async () =>
		expect(await figure("Objective")).toHaveTextContent("4.716 × 106"),
	);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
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

test("a run that cannot be read says so, with Try again", async () => {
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
	refuse = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await screen.findByText("Succeeded")).toBeInTheDocument();
	expect(screen.queryByText("The store is down.")).not.toBeInTheDocument();
});

test("Objective has an ⓘ that says what it is", async () => {
	// Arrange
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "About Objective" }),
	);

	// Assert
	expect(await screen.findByText("Total system cost")).toBeInTheDocument();
});
