import { http } from "msw";
import { expect, test } from "vitest";
import { getGetCapabilitiesMockHandler } from "#/sdk/generated/capabilities/capabilities.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "#/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "#/sdk/generated/runs/runs.msw";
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
import { renderWithRouter, screen, within } from "#/test/render";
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

function solved(id: string, versionId: string, submittedAt: string) {
	return run(id, {
		status: "succeeded",
		objective: 1234.5,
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
) {
	server.use(
		getGetCapabilitiesMockHandler(capabilities(history)),
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-2" }),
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
	arrange([solved("r-1", "v-2", "2026-10-23T09:00:00Z")]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "Latest run" });
	const card = region("Latest run");
	expect(await card.findByText("1,234.5")).toBeInTheDocument();
	expect(card.getByText(/2m 41s/)).toBeInTheDocument();
	expect(card.getByRole("link", { name: "View results" })).toHaveAttribute(
		"href",
		"/runs/r-1?tab=results",
	);
	expect(card.queryByText(/changed since/)).not.toBeInTheDocument();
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

test("the history leads with the current version, then lists runs and earlier versions newest first", async () => {
	// Arrange
	arrange([solved("r-1", "v-1", "2026-10-13T09:00:00Z")]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "History" });
	const history = region("History");
	const current = within(
		await history.findByRole("region", { name: "Current version" }),
	);
	expect(current.getByText("v2")).toBeInTheDocument();
	expect(current.getByText("Edit 3 generators")).toBeInTheDocument();
	expect(current.getByText(/22 Oct 2026/)).toBeInTheDocument();
	expect(
		current.getByRole("link", { name: "Version history" }),
	).toHaveAttribute("href", `${PAGE}/versions`);
	expect(
		current.getByRole("link", { name: "Compare versions" }),
	).toHaveAttribute("href", `${PAGE}/versions/compare?from=v-1&to=v-2`);
	const entries = within(history.getByRole("list", { name: "Earlier" }))
		.getAllByRole("listitem")
		.map((item) => item.textContent);
	expect(entries).toHaveLength(2);
	expect(entries[0]).toMatch(/^Run succeeded/);
	expect(entries[1]).toMatch(/^v1 Imported/);
	expect(history.getByRole("link", { name: "View results" })).toHaveAttribute(
		"href",
		"/runs/r-1?tab=results",
	);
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
	await screen.findByRole("region", { name: "History" });
	const earlier = await region("History").findByRole("list", {
		name: "Earlier",
	});
	const entries = within(earlier)
		.getAllByRole("listitem")
		.map((item) => item.textContent);
	expect(entries[0]).toMatch(/^Run succeeded/);
	expect(entries[1]).toMatch(/^v2 Edit 3 generators/);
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
	await screen.findByRole("region", { name: "History" });
	const history = region("History");
	expect(
		await history.findByText("The history could not be read."),
	).toBeInTheDocument();
	const entries = within(history.getByRole("list", { name: "Earlier" }))
		.getAllByRole("listitem")
		.map((item) => item.textContent);
	expect(entries).toHaveLength(1);
	expect(entries[0]).toMatch(/^Run succeeded/);
});

test("with no parent recorded, Compare versions compares the version just before the current one", async () => {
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
	await screen.findByRole("region", { name: "History" });
	expect(
		await region("History").findByRole("link", { name: "Compare versions" }),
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

test("on storage that keeps one version, the history names the current version and offers no compare", async () => {
	// Arrange
	arrange([], "one version");

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("region", { name: "History" });
	const current = within(
		await region("History").findByRole("region", { name: "Current version" }),
	);
	expect(current.getByText("Current version")).toBeInTheDocument();
	expect(
		current.queryByRole("link", { name: "Compare versions" }),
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
