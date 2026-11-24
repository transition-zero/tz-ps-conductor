import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { DerivedValueResult } from "@tz-ps-conductor/sdk/generated/model/derivedValueResult";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { expressionOf } from "#/test/expression";
import { capabilities, network, run, runPage } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const PAGE = "/projects/Iberia%202035/networks/iberia-base/statistics";
const NEWER = "9c1b4d7e-0000-4000-8000-000000000001";
const OLDER = "2a7f3e5d-0000-4000-8000-000000000002";
const FAILED = "5e8d6c4b-0000-4000-8000-000000000003";

const SOLVED = { project: "Iberia 2035", name: "iberia-base" };

function finished(id: string, finishedAt: string, status: Run["status"]) {
	return run(id, {
		status,
		network: { ...SOLVED, version_id: "v-1" },
		submitted_at: finishedAt,
		finished_at: finishedAt,
	});
}

const RUNS = [
	finished(NEWER, "2026-11-06T21:14:00Z", "succeeded"),
	finished(FAILED, "2026-11-05T10:00:00Z", "failed"),
	finished(OLDER, "2026-11-01T09:30:00Z", "succeeded"),
];

const WIND = {
	name: "Wind share",
	expression: "sum(supply(Generator))",
	unit: "MWh",
	description: "",
};

function worked(
	overrides: Partial<DerivedValueResult> = {},
): DerivedValueResult {
	return {
		...WIND,
		value: {
			dimensions: [],
			rows: [
				{ component_type: null, component: null, total: 50, values: null },
			],
		},
		problem: null,
		...overrides,
	};
}

function arrange(overrides: Partial<Network> = {}) {
	const reads = { measures: [] as string[], derived: [] as string[] };
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				results_run_id: NEWER,
				derived_values: [WIND],
				...overrides,
			}),
		),
		getListRunsMockHandler(runPage(RUNS)),
		http.post("*/runs/:id/measures\\:query", ({ params }) => {
			reads.measures.push(String(params.id));
			return HttpResponse.json({
				run_id: String(params.id),
				timesteps: [],
				group_by: ["component_type", "component"],
				measures: [],
				measures_computing: [],
				measures_unavailable: [],
			});
		}),
		http.get("*/runs/:id/derived-values", ({ params }) => {
			reads.derived.push(String(params.id));
			return HttpResponse.json({
				version_id: "v-2",
				authoring_run_id: String(params.id),
				timesteps: [],
				derived_values: [worked()],
				measures_computing: [],
				measures_unavailable: [],
				is_live: true,
			});
		}),
	);
	return reads;
}

async function open(location = PAGE) {
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("heading", { level: 1, name: "Statistics" });
	return rendered;
}

test("the page reads both kinds of statistic against the run the network's results came from", async () => {
	// Arrange
	const reads = arrange();

	// Act
	await open();

	// Assert
	const custom = within(
		await screen.findByRole("region", { name: "Custom statistics" }),
	);
	expect(await custom.findByText("Wind share")).toBeVisible();
	expect(await custom.findByText("50")).toBeVisible();
	expect(
		await screen.findByRole("region", { name: "Built-in statistics" }),
	).toBeVisible();
	await screen.findByRole("combobox", { name: "Group by" });
	expect(reads.measures).toEqual([NEWER]);
	expect(reads.derived).toEqual([NEWER]);
	expect(screen.getByRole("combobox", { name: "Run" })).toHaveTextContent(
		`Run ${NEWER.slice(0, 8)}`,
	);
});

test("a run named in the address is read in place of the network's results", async () => {
	// Arrange
	const reads = arrange();

	// Act
	await open(`${PAGE}?run=${OLDER}`);
	await screen.findByRole("combobox", { name: "Group by" });

	// Assert
	expect(reads.measures).toEqual([OLDER]);
	expect(reads.derived).toEqual([OLDER]);
	expect(screen.getByRole("combobox", { name: "Run" })).toHaveTextContent(
		`Run ${OLDER.slice(0, 8)}`,
	);
});

test("choosing another run in the picker reads it, records it in the address, and offers only runs that succeeded", async () => {
	// Arrange
	const reads = arrange();
	const { router } = await open();
	await screen.findByRole("combobox", { name: "Group by" });

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Run" }));
	const options = await screen.findAllByRole("option");
	await userEvent.click(
		await screen.findByRole("option", {
			name: new RegExp(`^Run ${OLDER.slice(0, 8)}`),
		}),
	);

	// Assert
	expect(options.map((option) => option.textContent)).toEqual([
		expect.stringContaining(NEWER.slice(0, 8)),
		expect.stringContaining(OLDER.slice(0, 8)),
	]);
	expect(router.state.location.search).toEqual({ run: OLDER });
	await screen.findByText("Wind share");
	expect(reads.measures.at(-1)).toBe(OLDER);
	expect(reads.derived.at(-1)).toBe(OLDER);
});

test("a network that holds no results says it is not solved, reads no run, and still lists its custom statistics", async () => {
	// Arrange
	const reads = arrange({ results_run_id: null });

	// Act
	await open();

	// Assert
	expect(await screen.findByText("Network not solved.")).toBeVisible();
	const custom = within(
		screen.getByRole("region", { name: "Custom statistics" }),
	);
	expect(custom.getByText("Wind share")).toBeVisible();
	expect(custom.getByText(expressionOf(WIND.expression))).toBeVisible();
	expect(screen.queryByRole("grid")).toBeNull();
	expect(reads).toEqual({ measures: [], derived: [] });
});

test("a custom statistic that works says so, and one that cannot be worked out shows its error in its row", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/runs/:id/derived-values", () =>
			HttpResponse.json({
				version_id: "v-2",
				authoring_run_id: NEWER,
				timesteps: [],
				derived_values: [
					worked(),
					worked({
						name: "Firm margin",
						expression: "sum(Generator.p_nom_opt) - max(supply(Load))",
						value: null,
						problem: {
							severity: "error",
							message: "Cannot subtract MWh from MW.",
							position: 10,
							end: 24,
						},
					}),
				],
				measures_computing: [],
				measures_unavailable: [],
				is_live: true,
			}),
		),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				results_run_id: NEWER,
				derived_values: [
					WIND,
					{
						name: "Firm margin",
						expression: "sum(Generator.p_nom_opt) - max(supply(Load))",
						unit: "",
						description: "",
					},
				],
			}),
		),
	);

	// Act
	await open();

	// Assert
	const rows = [
		...(await screen.findByRole("list", { name: "Custom statistics" }))
			.children,
	];
	expect(rows).toHaveLength(2);
	expect(
		await within(rows[0] as HTMLElement).findByRole("img", {
			name: "Worked out",
		}),
	).toBeVisible();
	const broken = within(rows[1] as HTMLElement);
	expect(await broken.findByText("Cannot subtract MWh from MW.")).toBeVisible();
	expect(broken.getByRole("img", { name: "Has an error" })).toBeVisible();
});

test("on storage that keeps no measures the built-in statistics give the capability's detail, and the custom ones stay", async () => {
	// Arrange
	arrange();
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This storage keeps no measures.",
			},
		}),
	);

	// Act
	await open();

	// Assert
	expect(
		await screen.findByText("This storage keeps no measures."),
	).toBeVisible();
	expect(screen.queryByRole("combobox", { name: "Group by" })).toBeNull();
	expect(
		await within(
			screen.getByRole("region", { name: "Custom statistics" }),
		).findByText("Wind share"),
	).toBeVisible();
});

test("results that have expired say so in the custom statistics", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/runs/:id/derived-values", () =>
			problemResponse(409, "results-expired", "These results have expired."),
		),
	);

	// Act
	await open();

	// Assert
	expect(
		await within(
			screen.getByRole("region", { name: "Custom statistics" }),
		).findByText("These results have expired."),
	).toBeVisible();
});

test("a network that does not exist renders the not-found state", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problemResponse(404, "network-not-found", "no network 'ghost'"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/ghost/statistics",
	});

	// Assert
	expect(await screen.findAllByText(/ghost/)).not.toHaveLength(0);
	expect(screen.queryByRole("heading", { name: "Statistics" })).toBeNull();
});

test("opening the page sends statistics_opened once, and choosing another run sends no more", async () => {
	// Arrange
	const track = startUserpilot();
	arrange();
	await open();
	await screen.findByRole("combobox", { name: "Group by" });

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Run" }));
	await userEvent.click(
		await screen.findByRole("option", {
			name: new RegExp(`^Run ${OLDER.slice(0, 8)}`),
		}),
	);

	// Assert
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("statistics_opened");
});

test("the breadcrumbs name the page and link back to the network", async () => {
	// Arrange
	arrange();

	// Act
	await open();

	// Assert
	const crumbs = within(screen.getByRole("navigation", { name: "breadcrumb" }));
	expect(crumbs.getByText("Statistics")).toBeVisible();
	expect(crumbs.getByRole("link", { name: "iberia-base" })).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base",
	);
});

test("the picker looks past a full page of failed runs for the runs that succeeded", async () => {
	// Arrange
	arrange({ results_run_id: null });
	const failed = Array.from({ length: 50 }, (_, index) =>
		finished(
			`7a1c0000-0000-4000-8000-${String(index).padStart(12, "0")}`,
			"2026-11-07T10:00:00Z",
			"failed",
		),
	);
	const history = [...failed, ...RUNS];
	server.use(
		http.get("*/runs", ({ request }) => {
			const query = new URL(request.url).searchParams;
			const offset = Number(query.get("offset") ?? 0);
			const limit = Number(query.get("limit") ?? 50);
			return HttpResponse.json({
				items: history.slice(offset, offset + limit),
				total: history.length,
				limit,
				offset,
			});
		}),
	);

	// Act
	await open(`${PAGE}?run=${NEWER}`);
	await userEvent.click(screen.getByRole("combobox", { name: "Run" }));

	// Assert
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		expect.stringContaining(NEWER.slice(0, 8)),
		expect.stringContaining(OLDER.slice(0, 8)),
	]);
});
