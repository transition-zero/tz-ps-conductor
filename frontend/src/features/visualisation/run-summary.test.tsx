import type {
	FigureDescription,
	Network,
	NetworkMetadata,
	Run,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkResponseMock } from "@tz-ps-conductor/sdk/generated/networks/networks.faker";
import { getGetFrameworkFiguresMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunResponseMock } from "@tz-ps-conductor/sdk/generated/runs/runs.faker";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import axe from "axe-core";
import { delay, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RunSummary } from "@/features/visualisation/run-summary";
import { renderWithQuery, screen, userEvent, waitFor } from "@/test/render";
import { figureHash, server, figures as serverFigures } from "@/test/server";

const CURTAILMENT = "sum(curtailment(Generator))";

let run: Run;
let asked: string[];

/** One figure as a version's metadata holds it (#2801, decision 12). */
function stored(
	name: string,
	value: number | null,
	heldCells = 24,
	hash = figureHash(name),
): string {
	return JSON.stringify({ value, held_cells: heldCells, hash });
}

function buildMetadata(): NetworkMetadata {
	return {
		"figure:co2_emissions": stored("co2_emissions", 221_640),
		"figure:curtailment": stored("curtailment", 1_204),
		"figure:peak_line_loading": stored("peak_line_loading", 0.981),
	};
}

function buildNetwork(metadata: NetworkMetadata = buildMetadata()): Network {
	return getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v8",
		results_run_id: "run-1",
		timesteps: Array.from({ length: 24 }, (_, hour) => `2011-01-01T${hour}:00`),
		component_counts: { generators: 12, lines: 4, storage_units: 2 },
		metadata,
	});
}

function describeFigure(held: Partial<FigureDescription>): FigureDescription {
	return {
		name: "curtailment",
		expression: CURTAILMENT,
		unit: "MWh",
		is_result_figure: true,
		group_by: null,
		aggregate: null,
		hash: figureHash("curtailment"),
		component_tokens: ["generators"],
		...held,
	};
}

let network: Network;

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
	network = buildNetwork();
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
	);
});

const figure = (label: string) => screen.findByRole("figure", { name: label });

test("a version with results shows its run and the figures it holds", async () => {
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
});

test("a figure the version does not hold yet shows a dash and says a job is filling it", async () => {
	// Arrange
	const { "figure:curtailment": _dropped, ...held } = buildMetadata();
	network = buildNetwork(held);
	renderWithQuery(<RunSummary runId="run-1" network={network} />);
	const dash = await screen.findByRole("button", {
		name: "Curtailment: This figure is not worked out yet. A background job is filling it.",
	});

	// Act
	await userEvent.hover(dash);

	// Assert
	expect(dash).toHaveTextContent("—");
	expect(
		await screen.findByText(
			"This figure is not worked out yet. A background job is filling it.",
		),
	).toBeInTheDocument();
	await waitFor(async () =>
		expect(await figure("CO₂")).toHaveTextContent("221,640 t"),
	);
});

test("a figure stored under another expression reads as one the version does not hold", async () => {
	// Arrange. A release that reworded the formula leaves the old number behind.
	network = buildNetwork({
		...buildMetadata(),
		"figure:curtailment": stored("curtailment", 1_204, 24, "another-hash"),
	});

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	expect(
		await screen.findByRole("button", {
			name: /not worked out yet/,
		}),
	).toHaveTextContent("—");
	expect(await figure("Curtailment")).not.toHaveTextContent("1,204");
});

test("a figure the write could not work out shows a dash and says so", async () => {
	// Arrange
	network = buildNetwork({
		...buildMetadata(),
		"figure:curtailment": stored("curtailment", null, 0),
	});

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Curtailment: This figure could not be worked out for this version.",
		}),
	).toHaveTextContent("—");
});

test("an empty sum shows a dash rather than a zero the network does not hold", async () => {
	// Arrange. 0 with no held cell is a sum of nothing (decision 7 of #2801).
	network = buildNetwork({
		...buildMetadata(),
		"figure:curtailment": stored("curtailment", 0, 0),
	});

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Curtailment: The network holds no values for this figure.",
		}),
	).toHaveTextContent("—");
});

test("a true zero shows as zero", async () => {
	// Arrange
	network = buildNetwork({
		...buildMetadata(),
		"figure:curtailment": stored("curtailment", 0, 24),
	});

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("Curtailment")).toHaveTextContent("0 MWh"),
	);
});

test("a figure over components the network holds none of draws no tile", async () => {
	// Arrange. The shipped PyPSA network models transmission as Links, so it has no Line.
	network = buildNetwork();
	network = { ...network, component_counts: { generators: 12 } };

	// Act
	renderWithQuery(<RunSummary runId="run-1" network={network} />);

	// Assert
	await waitFor(async () =>
		expect(await figure("CO₂")).toHaveTextContent("221,640 t"),
	);
	expect(
		screen.queryByRole("figure", { name: "Peak line loading" }),
	).toBeNull();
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

test("a run that cannot be read says so, with Try again, and the figures still show", async () => {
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
	// A name, a unit and a hash the app has never held, so a hardcoded client fails.
	network = buildNetwork({
		"figure:curtailment": stored("curtailment", 7.5, 3, "invented-hash"),
	});
	server.use(
		getGetFrameworkFiguresMockHandler({
			figures: [describeFigure({ unit: "GW", hash: "invented-hash" })],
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
});

test("a grouped figure and an input figure draw no tile here", async () => {
	// Arrange
	// Curtailment must draw, so the absence checks run after the list arrived.
	server.use(
		getGetFrameworkFiguresMockHandler({
			figures: [
				describeFigure({}),
				describeFigure({
					name: "co2_emissions",
					hash: figureHash("co2_emissions"),
					is_result_figure: false,
				}),
				describeFigure({
					name: "peak_line_loading",
					hash: figureHash("peak_line_loading"),
					group_by: "carrier",
					aggregate: "sum",
				}),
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
			return { figures: [describeFigure({})] };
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
});
