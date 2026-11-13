import { getGetCapabilitiesMockHandler } from "@tz-ps-composer/sdk/generated/capabilities/capabilities.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import { storeDraft } from "#/test/draft";
import {
	capabilities,
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
	run,
	runPage,
	version,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { renderWithRouter, screen, waitFor, within } from "#/test/render";
import { server } from "#/test/server";

const PAGE = "/projects/Iberia%202035/networks/iberia-base";

const V2 = version(2, "Edit 3 generators", {
	version_id: "v-2",
	created_at: "2026-10-22T09:00:00Z",
});
const V1 = version(1, "Imported", {
	version_id: "v-1",
	created_at: "2026-10-12T09:00:00Z",
});

function solved(
	id: string,
	versionId: string,
	submittedAt: string,
	objective = 1234.5,
) {
	return run(id, {
		status: "succeeded",
		objective,
		solve_seconds: 161,
		submitted_at: submittedAt,
		finished_at: submittedAt,
		network: {
			project: "Iberia 2035",
			name: "iberia-base",
			version_id: versionId,
		},
		output_version_id: versionId,
	});
}

function arrange(
	runs: ReturnType<typeof run>[],
	history: Parameters<typeof capabilities>[0] = "kept",
	overrides: Parameters<typeof network>[2] = {},
) {
	server.use(
		getGetCapabilitiesMockHandler(capabilities(history)),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				...overrides,
			}),
		),
		getListNetworkVersionsMockHandler({ items: [V2, V1] }),
		getListRunsMockHandler(runPage(runs)),
	);
}

function region(name: string) {
	return within(screen.getByRole("region", { name }));
}

test("the latest run card shows the objective and solve time, and links to the results", async () => {
	// Arrange
	arrange([solved("r-1", "v-2", "2026-10-23T09:00:00Z")], "kept", {
		component_counts: { generators: 3 },
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	const card = region("Latest run");
	expect(await card.findByText("1,234.5")).toBeInTheDocument();
	expect(card.getByText(/2m 41s/)).toBeInTheDocument();
	await waitFor(() =>
		expect(card.getByRole("link", { name: "View results" })).toHaveAttribute(
			"href",
			"/projects/Iberia%202035/networks/iberia-base/components/generators?version=v-2",
		),
	);
	expect(card.queryByText(/changed since/)).not.toBeInTheDocument();
});

test("the latest run card shows a seven-figure objective in grouped digits", async () => {
	// Arrange
	arrange([solved("r-1", "v-2", "2026-10-23T09:00:00Z", 2_227_450.3)]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	expect(await region("Latest run").findByText("2,227,450")).toBeVisible();
});

test("the latest run card says when the network has changed since the run", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	expect(
		await region("Latest run").findByText(
			"The network has changed since this run.",
		),
	).toBeInTheDocument();
});

test("the latest run card says nothing has changed after a derived-values save, which keeps the run's results", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")], "kept", {
		results_run_id: "r-1",
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	expect(await region("Latest run").findByText("1,234.5")).toBeVisible();
	expect(
		region("Latest run").queryByText("The network has changed since this run."),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("link", { name: "Changed since the last run" }),
	).not.toBeInTheDocument();
});

test("the latest run card says the network has changed after an input edit, which holds no results", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")], "kept", {
		results_run_id: null,
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	expect(
		await region("Latest run").findByText(
			"The network has changed since this run.",
		),
	).toBeInTheDocument();
	expect(
		screen.getByRole("link", { name: "Changed since the last run" }),
	).toBeVisible();
});

test("the latest run card still says the network has changed with a draft over the run's results", async () => {
	// Arrange
	arrange([solved("r-1", "v-2", "2026-10-23T09:00:00Z")], "kept", {
		results_run_id: "r-1",
	});
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 3600 },
				before: { p_nom: 3300 },
			},
		],
		{ baseVersion: "v-2" },
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	expect(
		await region("Latest run").findByText(
			"The network has changed since this run.",
		),
	).toBeInTheDocument();
});

test("the latest run card says nothing has changed while the run is in flight, even with a draft", async () => {
	// Arrange
	arrange([
		run("r-1", {
			status: "running",
			network: {
				project: "Iberia 2035",
				name: "iberia-base",
				version_id: "v-2",
			},
		}),
	]);
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 3600 },
				before: { p_nom: 3300 },
			},
		],
		{ baseVersion: "v-2" },
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	expect(await region("Latest run").findByText(/Running/)).toBeVisible();
	expect(
		region("Latest run").queryByText("The network has changed since this run."),
	).not.toBeInTheDocument();
});

test("a network never run says so in the latest run card", async () => {
	// Arrange
	arrange([]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	expect(await region("Latest run").findByText("Not run yet.")).toBeVisible();
	expect(
		region("Latest run").queryByRole("link", { name: "View results" }),
	).not.toBeInTheDocument();
});

async function timeline() {
	await screen.findByRole("region", { name: "History" });
	return region("History").findByRole("list");
}

function entriesOf(list: HTMLElement) {
	return within(list).getAllByRole("listitem");
}

function entryAt(list: HTMLElement, index: number) {
	const entry = entriesOf(list)[index];
	if (entry === undefined) {
		throw new Error(`no entry ${index}`);
	}
	return entry;
}

test("the history is one timeline, newest first, led by the current version", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const entries = entriesOf(await timeline()).map((item) => item.textContent);
	expect(entries).toHaveLength(3);
	expect(entries[0]).toMatch(/^v2 Edit 3 generators\s*current/);
	expect(entries[0]).toMatch(/22 Oct 2026/);
	expect(entries[1]).toMatch(/^Run succeeded/);
	expect(entries[2]).toMatch(/^v1 Imported/);
	expect(
		region("History").getByRole("link", { name: "View results" }),
	).toHaveAttribute("href", "/runs/r-1");
});

test("a version shows its date without Saved", async () => {
	// Arrange
	arrange([]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const list = await timeline();
	const current = entryAt(list, 0);
	const earlier = entryAt(list, 1);
	expect(within(current).getByText("22 Oct 2026")).toBeInTheDocument();
	expect(within(earlier).getByText("12 Oct 2026")).toBeInTheDocument();
	expect(region("History").queryByText(/Saved/)).not.toBeInTheDocument();
});

test("Compare, History and Runs are buttons beside the heading", async () => {
	// Arrange
	arrange([]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [V1, { ...V2, parent_version_id: "v-1" }],
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await timeline();
	const history = region("History");
	const compare = history.getByRole("button", { name: "Compare" });
	const versions = history.getByRole("button", { name: "History" });
	const runs = history.getByRole("button", { name: "Runs" });
	expect(compare).toHaveAttribute(
		"href",
		`${PAGE}/versions/compare?from=v-1&to=v-2`,
	);
	expect(versions).toHaveAttribute("href", `${PAGE}/versions`);
	const heading = history.getByRole("heading", { name: "History" });
	expect(heading.parentElement).toContainElement(compare);
	expect(heading.parentElement).toContainElement(versions);
	expect(heading.parentElement).toContainElement(runs);
});

const RUN_ID = "1e0f38df89f0422780d95e37df3bb000";

function resultsOf(versionNumber: number, parent: string) {
	return version(versionNumber, "Solve run of v2", {
		description: `Run ${RUN_ID}`,
		version_id: `v-${versionNumber}`,
		parent_version_id: parent,
		authoring_run_id: RUN_ID,
		created_at: "2026-10-22T09:05:00Z",
	});
}

test("a run's results version is folded into the run's entry", async () => {
	// Arrange
	arrange([solved(RUN_ID, "v-2", "2026-10-22T09:01:00Z")]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				V1,
				{ ...V2, created_at: "2026-10-22T09:00:00Z", parent_version_id: "v-1" },
				resultsOf(3, "v-2"),
				version(4, "Add storage", {
					version_id: "v-4",
					parent_version_id: "v-3",
					created_at: "2026-10-23T09:00:00Z",
				}),
			],
		}),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-4" }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const list = await timeline();
	const entries = entriesOf(list).map((item) => item.textContent);
	expect(entries).toHaveLength(4);
	expect(entries[0]).toMatch(/^v4 Add storage/);
	expect(entries[1]).toMatch(/^Run succeeded/);
	expect(entries[2]).toMatch(/^v2 Edit 3 generators/);
	expect(entries[3]).toMatch(/^v1 Imported/);
	expect(within(list).queryByText(/run of v2/i)).not.toBeInTheDocument();
	expect(within(list).queryByText(/from /)).not.toBeInTheDocument();
	expect(list.dataset.lanes).toBe("1");
	expect(entriesOf(list)[0]?.dataset.lane).toBe("0");
});

test("a current results version leads the history under a short title, with its run folded in", async () => {
	// Arrange
	arrange([solved(RUN_ID, "v-2", "2026-10-22T09:01:00Z")]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				V1,
				{ ...V2, created_at: "2026-10-22T09:00:00Z", parent_version_id: "v-1" },
				resultsOf(3, "v-2"),
			],
		}),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-3" }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const list = await timeline();
	const entries = entriesOf(list).map((item) => item.textContent);
	expect(entries).toHaveLength(3);
	expect(entries[0]).toMatch(/^v3 Solve run of v2\s*current/);
	expect(entries[1]).toMatch(/^v2 Edit 3 generators/);
	expect(entries[2]).toMatch(/^v1 Imported/);
	expect(
		within(list).queryByText(RUN_ID, { exact: false }),
	).not.toBeInTheDocument();
	expect(within(list).queryByText("Run succeeded")).not.toBeInTheDocument();
	expect(
		within(entryAt(list, 0)).getByRole("link", { name: "View results" }),
	).toHaveAttribute("href", `/runs/${RUN_ID}`);
});

function arrangeCurrentDescribed(description: string) {
	arrange([]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [V1, { ...V2, parent_version_id: "v-1", description }],
		}),
	);
}

test("the current version shows the description a person gave it", async () => {
	// Arrange
	arrangeCurrentDescribed("Fixed the capacities");

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await timeline();
	expect(screen.getByText("Fixed the capacities")).toBeInTheDocument();
});

test("the current version shows no description when it holds only the request note", async () => {
	// Arrange
	const note = "request urn:uuid:3f2a91c4-0d6b-4f7e-8a1c-93e5b2d7f014";
	arrangeCurrentDescribed(note);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await timeline();
	expect(screen.queryByText(note)).not.toBeInTheDocument();
});

test("a linear history draws one lane", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [V1, { ...V2, parent_version_id: "v-1" }],
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const list = await timeline();
	expect(list.dataset.lanes).toBe("1");
	expect(entriesOf(list).map((item) => item.dataset.lane)).toEqual([
		"0",
		"0",
		"0",
	]);
	expect(within(list).queryByText(/side branch/)).not.toBeInTheDocument();
	expect(within(list).queryByText(/from v/)).not.toBeInTheDocument();
});

test("a version off the current line, and its run, sit on a side branch", async () => {
	// Arrange
	const onVersion = (versionId: string, submittedAt: string) =>
		run(`r-${versionId}`, {
			status: "succeeded",
			submitted_at: submittedAt,
			finished_at: "2026-10-22T09:00:00Z",
			network: {
				project: "Iberia 2035",
				name: "iberia-base",
				version_id: versionId,
			},
		});
	server.use(
		getGetCapabilitiesMockHandler(capabilities("kept")),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-4" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				version(2, "Fix line limits", {
					version_id: "v-2",
					created_at: "2026-10-20T09:00:00Z",
				}),
				version(3, "Higher gas price", {
					version_id: "v-3",
					parent_version_id: "v-2",
					created_at: "2026-10-21T09:00:00Z",
				}),
				version(4, "Add storage", {
					version_id: "v-4",
					parent_version_id: "v-2",
					created_at: "2026-10-23T09:00:00Z",
				}),
			],
		}),
		getListRunsMockHandler(
			runPage([
				onVersion("v-3", "2026-10-21T10:00:00Z"),
				onVersion("v-2", "2026-10-20T10:00:00Z"),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const list = await timeline();
	const entries = entriesOf(list);
	expect(list.dataset.lanes).toBe("2");
	expect(
		entries.map((item) => [item.textContent?.slice(0, 10), item.dataset.lane]),
	).toEqual([
		["v4 Add sto", "0"],
		["Run succee", "1"],
		["v3 Higher ", "1"],
		["Run succee", "0"],
		["v2 Fix lin", "0"],
	]);
	expect(
		within(entryAt(list, 1)).getByText("On a side branch from v2."),
	).toHaveClass("sr-only");
	expect(
		within(entryAt(list, 2)).getByText("On a side branch from v2."),
	).toBeInTheDocument();
	expect(entries[2]).toHaveTextContent("21 Oct 2026 · from v2");
	expect(entries[0]).not.toHaveTextContent(/from v|side branch/);
	expect(entries[3]).not.toHaveTextContent(/side branch/);
});

test("the history orders runs and versions by when they happened, whatever the offset", async () => {
	// Arrange
	arrange([solved("r-1", "v-2", "2026-10-22T09:30:00Z")]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				V1,
				version(2, "Edit 3 generators", {
					version_id: "v-2",
					created_at: "2026-10-22T10:00:00+01:00",
				}),
				version(3, "Edit 1 generator", {
					version_id: "v-3",
					created_at: "2026-10-22T10:15:00+01:00",
				}),
			],
		}),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-3" }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const entries = entriesOf(await timeline()).map((item) => item.textContent);
	expect(entries[0]).toMatch(/^v3 Edit 1 generator/);
	expect(entries[1]).toMatch(/^Run succeeded/);
	expect(entries[2]).toMatch(/^v2 Edit 3 generators/);
});

test("versions saved in the same second are ordered by number, newest first", async () => {
	// Arrange
	arrange([]);
	const at = "2026-10-22T09:00:00Z";
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				version(1, "Imported", { version_id: "v-1", created_at: at }),
				version(2, "Edit 3 generators", {
					version_id: "v-2",
					parent_version_id: "v-1",
					created_at: at,
				}),
				version(3, "Edit 1 generator", {
					version_id: "v-3",
					parent_version_id: "v-2",
					created_at: at,
				}),
			],
		}),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-3" }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const entries = entriesOf(await timeline()).map((item) => item.textContent);
	expect(entries[1]).toMatch(/^v2 Edit 3 generators/);
	expect(entries[2]).toMatch(/^v1 Imported/);
});

test("when the versions cannot be read, the history keeps its runs and says it is incomplete", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")]);
	server.use(
		http.get("*/projects/:project/networks/:name/versions", () =>
			problemResponse(503, "unavailable", "The warehouse is down."),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const list = await timeline();
	expect(
		region("History").getByText("The history could not be read."),
	).toBeInTheDocument();
	const entries = entriesOf(list).map((item) => item.textContent);
	expect(entries).toHaveLength(2);
	expect(entries[0]).toMatch(/^Version unavailable/);
	expect(entries[1]).toMatch(/^Run succeeded/);
});

test("with no parent recorded, Compare compares the version just before the current one", async () => {
	// Arrange
	arrange([]);
	server.use(
		getListNetworkVersionsMockHandler({
			items: [V1, V2, version(3, "Edit 1 generator", { version_id: "v-3" })],
		}),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-3" }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await timeline();
	expect(
		region("History").getByRole("button", { name: "Compare" }),
	).toHaveAttribute("href", `${PAGE}/versions/compare?from=v-2&to=v-3`);
});

test("the time axis card names the step between timesteps", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				timesteps: ["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"],
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Time axis" });
	const step = region("Time axis").getByText("Step");
	expect(step.nextElementSibling).toHaveTextContent("Hourly");
});

test("the time axis card names an hourly step for labels that include seconds", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				timesteps: [
					"2011-01-01T00:00:00",
					"2011-01-01T01:00:00",
					"2011-01-01T02:00:00",
				],
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Time axis" });
	const step = region("Time axis").getByText("Step");
	expect(step.nextElementSibling).toHaveTextContent("Hourly");
});

test("the time axis card shows the first and last timesteps without zero seconds", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				timesteps: [
					"2011-01-01 00:00:00",
					"2011-01-01 01:00:00",
					"2011-01-01 02:00:00",
				],
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Time axis" });
	const card = region("Time axis");
	expect(card.getByText("First").nextElementSibling).toHaveTextContent(
		/^2011-01-01 00:00$/,
	);
	expect(card.getByText("Last").nextElementSibling).toHaveTextContent(
		/^2011-01-01 02:00$/,
	);
});

test.each([
	["a space", ["2011-01-01 00:00", "2011-01-01 01:00", "2011-01-01 02:00"]],
	[
		"a space and seconds",
		["2011-01-01 00:00:00", "2011-01-01 01:00:00", "2011-01-01 02:00:00"],
	],
	[
		"a fraction of zero",
		[
			"2011-01-01T00:00:00.000",
			"2011-01-01T01:00:00.000",
			"2011-01-01T02:00:00.000",
		],
	],
])(
	"the time axis card names an hourly step for labels written with %s",
	async (_, timesteps) => {
		// Arrange
		arrange([]);
		server.use(
			getGetNetworkMockHandler(
				network("Iberia 2035", "iberia-base", { version_id: "v-2", timesteps }),
			),
		);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		await screen.findByRole("region", { name: "Time axis" });
		const step = region("Time axis").getByText("Step");
		expect(step.nextElementSibling).toHaveTextContent("Hourly");
	},
);

test("the time axis card names an hourly step for labels that all carry the same seconds", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				timesteps: [
					"2011-01-01T00:00:30",
					"2011-01-01T01:00:30",
					"2011-01-01T02:00:30",
				],
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Time axis" });
	const step = region("Time axis").getByText("Step");
	expect(step.nextElementSibling).toHaveTextContent("Hourly");
});

test("the time axis card calls labels with out-of-range seconds irregular", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				timesteps: [
					"2011-01-01T00:59:60",
					"2011-01-01T01:59:60",
					"2011-01-01T02:59:60",
				],
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Time axis" });
	const step = region("Time axis").getByText("Step");
	expect(step.nextElementSibling).toHaveTextContent("Irregular");
});

test("on storage that keeps one version, the history names the current version and offers no compare", async () => {
	// Arrange
	arrange([], "one version");

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const current = entryAt(await timeline(), 0);
	expect(within(current).getByText("Current version")).toBeInTheDocument();
	expect(
		region("History").queryByRole("button", { name: "Compare" }),
	).not.toBeInTheDocument();
});

test("each component type is a tile with its count and how many input series it holds", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				component_counts: { generators: 4, buses: 2 },
			}),
		),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-2",
			series: {
				generators: {
					p_max_pu: { solar: 3, wind: 3 },
					marginal_cost: { gas: 3 },
				},
			},
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Components" });
	const generators = await region("Components").findByRole("link", {
		name: /^Generator/,
	});
	expect(generators).toHaveTextContent("4");
	expect(await within(generators).findByText("3 series")).toBeInTheDocument();
	expect(
		within(region("Components").getByRole("link", { name: /^Bus/ })).getByText(
			"No series",
		),
	).toBeInTheDocument();
});

test("the network page links to its statistics in place of listing custom statistics", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("link", { name: "Open statistics" }),
	).toHaveAttribute("href", `${PAGE}/statistics`);
	expect(screen.queryByText("Add custom statistic")).toBeNull();
});

test("the component tiles count the draft in and mark a changed type as unsaved", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				component_counts: { buses: 2 },
			}),
		),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
	);
	storeDraft(
		[
			{ op: "create", type: "generators", name: "new-1", body: {} },
			{ op: "create", type: "generators", name: "new-2", body: {} },
			{
				op: "delete",
				type: "buses",
				name: "ES1",
				cascade: false,
				referrers: [],
			},
		],
		{ baseVersion: "v-2" },
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const generators = await region("Components").findByRole("link", {
		name: /^Generator/,
	});
	expect(generators).toHaveTextContent("Generator, unsaved changes2");
	expect(
		region("Components").getByRole("link", { name: /^Bus/ }),
	).toHaveTextContent("Bus, unsaved changes1");
	expect(
		region("Components").queryByText("No components yet."),
	).not.toBeInTheDocument();
});

test("a draft the network has moved past leaves the component counts as saved", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-3",
				component_counts: { buses: 2 },
			}),
		),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([componentTypeSummary("Bus", "buses")]),
		),
	);
	storeDraft(
		[
			{
				op: "delete",
				type: "buses",
				name: "ES1",
				cascade: false,
				referrers: [],
			},
		],
		{ baseVersion: "v-2" },
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await region("Components").findByRole("link", { name: /^Bus/ }),
	).toHaveTextContent("Bus, unsaved changes2");
});

test("a line two deleted buses share leaves the line count once", async () => {
	// Arrange
	arrange([]);
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-2",
				component_counts: { buses: 2, lines: 3 },
			}),
		),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Line", "lines"),
			]),
		),
	);
	const shared = [{ type: "lines", name: "ES1-PT1" }];
	storeDraft(
		[
			{
				op: "delete",
				type: "buses",
				name: "ES1",
				cascade: true,
				referrers: shared,
			},
			{
				op: "delete",
				type: "buses",
				name: "PT1",
				cascade: true,
				referrers: shared,
			},
		],
		{ baseVersion: "v-2" },
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await region("Components").findByRole("link", { name: /^Line/ }),
	).toHaveTextContent("Line2");
	expect(
		region("Components").getByRole("link", { name: /^Bus/ }),
	).toHaveTextContent("Bus, unsaved changes0");
});
