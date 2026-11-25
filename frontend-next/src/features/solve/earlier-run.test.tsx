import type {
	Run,
	RunMethod,
	SolveOptionGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const SOLVE = "/projects/gb/networks/zonal/solve";
const PYPSA: SolveOptionGroup = { slug: "pypsa", label: "PyPSA" };

const METHODS = [
	{
		name: "optimize",
		label: "Optimise",
		description: "Optimise the network.",
		preconditions: [],
		writes: "results",
		has_objective: true,
		options: [
			{
				name: "solver",
				label: "Solver",
				value_type: "string",
				default: "highs",
				allowed_values: ["highs", "gurobi"],
				group: PYPSA,
			},
		],
	},
] as RunMethod[];

function run(id: string, version: string, extra: Partial<Run> = {}): Run {
	return getGetRunResponseMock({
		id,
		status: "succeeded",
		method: "optimize",
		solve_params: {},
		objective: null,
		solve_seconds: null,
		error: null,
		failure_reason: null,
		output_version_id: null,
		warnings: [],
		network: { project: "gb", name: "zonal", version_id: version },
		...extra,
	}) as Run;
}

const EARLIER = run("earlier-run", "id4", {
	status: "failed",
	failure_reason: "infeasible",
});
const LATEST = run("latest-run", "id5");

let listed: Run[];
let posted: boolean;

beforeEach(() => {
	listed = [LATEST, EARLIER];
	posted = false;
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				framework: "PyPSA",
				version_id: "id6",
				results_run_id: null,
				metadata: {},
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getListRunsMockHandler(() => ({
			items: listed,
			total: listed.length,
			limit: listed.length,
			offset: 0,
		})),
		getGetRunMockHandler(({ params }) => {
			const found = listed.find((each) => each.id === params.id);
			if (found === undefined) throw new Error(`No run ${params.id}`);
			return found;
		}),
		getListFrameworkMethodsMockHandler({ items: METHODS }),
		getListNetworkMethodsMockHandler({
			version_id: "id6",
			items: [
				{
					name: "optimize",
					is_available: true,
					reason: null,
					detail: "This method can run on this version.",
				},
			],
		}),
		http.post("*/projects/:project/networks/:name/runs", () => {
			posted = true;
			const started = run("started-run", "id6", {
				status: "queued",
				started_at: null,
				finished_at: null,
			});
			listed = [started, ...listed];
			return HttpResponse.json(started, { status: 202 });
		}),
	);
});

const runCard = () => screen.getByRole("region", { name: "Run" });

async function openRun(id: string) {
	const rendered = await renderWithRouter({
		initialLocation: `${SOLVE}?run=${id}`,
	});
	const card = await screen.findByRole("region", { name: "Run" });
	await waitFor(() => expect(card).not.toHaveAttribute("aria-busy"));
	return rendered;
}

test("?run= shows that run, under a note naming its version and the latest run's", async () => {
	// Act
	await openRun("earlier-run");

	// Assert
	expect(runCard()).toHaveAccessibleDescription("Failed · infeasible");
	expect(
		await screen.findByText("An earlier run, of v4. The latest run is of v5."),
	).toBeVisible();
	expect(
		screen.getByRole("link", { name: "Show the latest run" }),
	).toHaveAttribute("href", SOLVE);
});

test("Show the latest run clears ?run= and shows the latest run, with no note", async () => {
	// Arrange
	const { router } = await openRun("earlier-run");

	// Act
	await userEvent.click(
		await screen.findByRole("link", { name: "Show the latest run" }),
	);

	// Assert
	await waitFor(() =>
		expect(runCard()).toHaveAccessibleDescription("Succeeded"),
	);
	expect(router.state.location.href).toBe(SOLVE);
	expect(screen.queryByText(/^An earlier run/)).toBeNull();
});

test("?run= of the run the page would show anyway draws no note", async () => {
	// Act
	await openRun("latest-run");

	// Assert
	expect(runCard()).toHaveAccessibleDescription("Succeeded");
	await screen.findByRole("combobox", { name: "Method" });
	expect(screen.queryByText(/^An earlier run/)).toBeNull();
	expect(
		screen.queryByRole("link", { name: "Show the latest run" }),
	).toBeNull();
});

test("?run= of another network's run is not found", async () => {
	// Arrange
	server.use(
		getGetRunMockHandler(
			run("elsewhere", "id1", {
				network: { project: "gb", name: "nodal", version_id: "id1" },
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${SOLVE}?run=elsewhere` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("?run= of a run the server does not know is not found", async () => {
	// Arrange
	server.use(
		http.get("*/runs/:id", () =>
			HttpResponse.json(
				{ title: "Not Found", status: 404, detail: "No such run." },
				{ status: 404 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${SOLVE}?run=gone` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("an earlier run's next step is the one the card and the Solver panel both use", async () => {
	// Arrange
	listed = [LATEST, run("earlier-run", "id4", { output_version_id: "id5" })];

	// Act
	await openRun("earlier-run");

	// Assert
	expect(
		await within(runCard()).findByRole("link", { name: "View results" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/id5/components",
	);
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	await waitFor(() =>
		expect(panel.getByRole("button", { name: "Solve" })).not.toHaveClass(
			"bg-primary",
		),
	);
});

test("Solve on an earlier run's page shows the run it started, as the page with no run would", async () => {
	// Arrange
	const { router } = await openRun("earlier-run");
	const panel = within(screen.getByRole("region", { name: "Solver" }));
	await panel.findByRole("combobox", { name: "Method" });

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Solve" }));

	// Assert
	expect(posted).toBe(true);
	await waitFor(() => expect(runCard()).toHaveAccessibleDescription("Queued"));
	expect(router.state.location.href).toBe(SOLVE);
});
