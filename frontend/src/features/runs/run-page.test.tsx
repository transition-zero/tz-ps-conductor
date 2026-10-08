import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { Network } from "#/sdk/generated/model/network";
import type { Run } from "#/sdk/generated/model/run";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	run,
	version,
} from "#/test/fixtures";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const ID = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
const PAGE = `/runs/${ID}`;
const SOLVED = {
	project: "Iberia 2035",
	name: "iberia-base",
	version_id: "v-9",
};

const QUEUED = run(ID, {
	network: SOLVED,
	submitted_at: "2026-10-07T14:02:11Z",
});
const RUNNING: Run = {
	...QUEUED,
	status: "running",
	started_at: "2026-10-07T14:02:12Z",
};
const FAILED: Run = {
	...RUNNING,
	status: "failed",
	finished_at: "2026-10-07T14:06:40Z",
	failure_reason: "infeasible",
	error:
		"pypsa solve warning: infeasible\nTermination condition: infeasible\nModel status        : Infeasible",
};
const SUCCEEDED: Run = {
	...RUNNING,
	status: "succeeded",
	finished_at: "2026-10-07T14:06:40Z",
	objective: 1_234_567_890.12,
	solve_seconds: 268,
	output_version_id: "v-10",
};

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("marginal_cost", { display_name: "Marginal Cost", default: 0 }),
		field("p_nom_opt", {
			display_name: "P Nom Opt",
			unit: "MW",
			is_output: true,
		}),
		field("p_max_out", { display_name: "P Max Out", is_output: true }),
	],
});
const BUS = componentTypeDescription("Bus", "buses", {
	fields: [field("v_nom", { display_name: "V Nom", unit: "kV" })],
});

const ROWS: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-solar", {
			bus: "ES1",
			p_nom: 4200,
			p_nom_opt: 6912,
		}),
		component("Generator", "ES1-ccgt", {
			bus: "ES1",
			p_nom: 3600,
			p_nom_opt: 3600,
		}),
	],
	buses: [component("Bus", "ES1", { v_nom: 380 })],
};

afterEach(() => {
	vi.useRealTimers();
});

function arrangeRun(...answers: Run[]) {
	const reads: string[] = [];
	server.use(
		http.get("*/runs/:id", ({ params }) => {
			reads.push(String(params.id));
			const answer = answers[Math.min(reads.length - 1, answers.length - 1)];
			return HttpResponse.json(answer);
		}),
	);
	return reads;
}

function arrangeNetwork({
	counts = { generators: 2, buses: 1 },
}: {
	counts?: Record<string, number>;
} = {}) {
	const atVersion = (versionId: string | null): Network =>
		network("Iberia 2035", "iberia-base", {
			version_id: versionId ?? "v-10",
			timesteps: ["t1", "t2", "t3"],
			component_counts: counts,
		});
	const networkReads: (string | null)[] = [];
	const componentReads: URL[] = [];
	const versionReads: number[] = [];
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const versionId = new URL(request.url).searchParams.get("version");
			networkReads.push(versionId);
			return atVersion(versionId);
		}),
		getListNetworksMockHandler(networkPage([atVersion(null)])),
		getListNetworkVersionsMockHandler(() => {
			versionReads.push(1);
			return {
				items: [
					version(10, "Results of run 3f2a91c4", {
						version_id: "v-10",
						authoring_run_id: ID,
					}),
					version(9, "Edit 3 generators", { version_id: "v-9" }),
				],
			};
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Carrier", "carriers"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			params.type === "buses" ? BUS : GENERATOR,
		),
		getListComponentsMockHandler(({ params, request }) => {
			componentReads.push(new URL(request.url));
			return componentPage(ROWS[String(params.type)] ?? [], {
				versionId: "v-10",
			});
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-10", series: {} }),
	);
	return { networkReads, componentReads, versionReads };
}

async function renderRun(location = PAGE) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}

function header() {
	const heading = screen.getByRole("heading", { level: 1 });
	const header = heading.closest<HTMLElement>("[data-slot=page-header]");
	if (header === null) {
		throw new Error("The heading is outside the page header.");
	}
	return within(header);
}

function timeline() {
	return within(screen.getByRole("list", { name: "Timeline" }))
		.getAllByRole("listitem")
		.map((item) => item.textContent);
}

function tab(name: "Log" | "Results") {
	return screen.getByRole("tab", { name });
}

test("a queued run names itself, its status, the network and version it solves, and when it was submitted", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	const heading = screen.getByRole("heading", { level: 1 });
	expect(heading).toHaveTextContent("Run 3f2a91c4");
	expect(within(heading).getByTitle(ID)).toBeInTheDocument();
	expect(header().getByText("Queued")).toBeInTheDocument();
	expect(
		screen.getByRole("link", { name: "Iberia 2035 / iberia-base" }),
	).toHaveAttribute("href", "/projects/Iberia%202035/networks/iberia-base");
	expect(await screen.findByText("Edit 3 generators")).toBeInTheDocument();
	expect(screen.getByText("v9")).toBeInTheDocument();
	expect(screen.getByText("submitted 7 Oct 2026 14:02:11")).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: /Run again/ })).toBeNull();
});

test("a run whose version is not listed shows the version's id", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun({ ...QUEUED, network: { ...SOLVED, version_id: "v-gone" } });

	// Act
	await renderRun();

	// Assert
	expect(await screen.findByText("v-gone")).toBeInTheDocument();
});

test("a run whose network names no version reads no versions", async () => {
	// Arrange
	const { versionReads } = arrangeNetwork();
	arrangeRun({ ...QUEUED, network: { ...SOLVED, version_id: null } });

	// Act
	await renderRun();
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(
		screen.getByRole("link", { name: "Iberia 2035 / iberia-base" }),
	).toBeInTheDocument();
	expect(versionReads).toEqual([]);
});

test("a queued run opens on its Log, with Results disabled, the queue step current, and where solver output will go", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(QUEUED);

	// Act
	await renderRun();

	// Assert
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(tab("Results")).toHaveAttribute("aria-disabled", "true");
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		expect.stringMatching(/^Queued.*so far$/),
		"Started",
		"Finished",
	]);
	expect(
		screen.getByText(/Solver output isn't captured yet\./),
	).toBeInTheDocument();
});

test("a running run polls every 5 seconds, shows its elapsed time, stops polling once it succeeds, and re-reads the network's versions", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.setSystemTime(new Date("2026-10-07T14:04:26Z"));
	const { versionReads } = arrangeNetwork();
	const reads = arrangeRun(RUNNING, RUNNING, SUCCEEDED);
	await renderRun();
	expect(screen.getByText("Running · 2m 14s")).toBeInTheDocument();
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"Started14:02:12",
		"Running2m 14s so far",
		"Finished",
	]);

	// Act
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(reads).toHaveLength(3));
	await act(() => vi.advanceTimersByTimeAsync(15_000));

	// Assert
	expect(reads).toHaveLength(3);
	expect(await screen.findByText(/^Succeeded · objective/)).toBeInTheDocument();
	await waitFor(() => expect(versionReads).toHaveLength(2));
});

test("a failed run shows its reason in words and its error verbatim, which Copy puts on the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeNetwork();
	arrangeRun(FAILED);
	await renderRun();

	// Act
	await user.click(screen.getByRole("button", { name: "Copy" }));

	// Assert
	expect(screen.getByText("Failed · infeasible")).toBeInTheDocument();
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(tab("Results")).toHaveAttribute("aria-disabled", "true");
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"Started14:02:12",
		"Failed14:06:40 · 4m 28s",
	]);
	expect(
		screen.getByRole("heading", { level: 2, name: "Infeasible" }),
	).toBeInTheDocument();
	expect(screen.getByTestId("run-error").textContent).toBe(FAILED.error);
	expect(await navigator.clipboard.readText()).toBe(FAILED.error);
	expect(await screen.findByText("Copied.")).toBeInTheDocument();
});

test("a run that failed before it started times its duration from submission", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun({
		...FAILED,
		started_at: null,
		failure_reason: "solver_not_provisioned",
		finished_at: "2026-10-07T14:02:16Z",
	});

	// Act
	await renderRun();

	// Assert
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"StartedDid not start",
		"Failed14:02:16 · 5s",
	]);
	expect(
		screen.getByRole("heading", { level: 2, name: "Solver not provisioned" }),
	).toBeInTheDocument();
});

test("a succeeded run opens on its Results, and ?tab=log opens its Log", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const { router } = await renderRun();
	expect(tab("Results")).toHaveAttribute("aria-selected", "true");

	// Act
	await act(() =>
		router.navigate({
			to: "/runs/$id",
			params: { id: ID },
			search: { tab: "log" },
		}),
	);

	// Assert
	expect(tab("Log")).toHaveAttribute("aria-selected", "true");
	expect(timeline()).toEqual([
		"Submitted14:02:11",
		"Started14:02:12",
		"Finished14:06:40 · 4m 28s",
	]);
});

test("choosing a tab records it in the URL", async () => {
	// Arrange
	arrangeNetwork();
	arrangeRun(SUCCEEDED);
	const { router } = await renderRun();

	// Act
	await userEvent.click(tab("Log"));

	// Assert
	expect(router.state.location.search).toEqual({ tab: "log" });
});
