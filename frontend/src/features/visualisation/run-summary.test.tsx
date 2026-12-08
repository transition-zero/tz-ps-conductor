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
import { HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RunSummary } from "@/features/visualisation/run-summary";
import { renderWithQuery, screen, userEvent } from "@/test/render";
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

test("a version with results shows its run's badges, and no figure of its own", async () => {
	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	expect(await screen.findByText("Succeeded")).toBeInTheDocument();
	expect(screen.getByText("highs")).toBeInTheDocument();
	expect(screen.getByText("Solved 5m ago")).toBeInTheDocument();
	expect(screen.getByText("Solve time 3m 26s")).toBeInTheDocument();
	expect(screen.getByText("24 snapshots")).toBeInTheDocument();
	expect(screen.queryByRole("figure")).toBeNull();
	expect(screen.queryByText("Objective")).toBeNull();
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
	await screen.findByText("Succeeded");

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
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
