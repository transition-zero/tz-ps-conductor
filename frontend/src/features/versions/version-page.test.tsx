import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesIndexMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import { getGetRunMockHandler } from "#/sdk/generated/runs/runs.msw";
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
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const RUN_ID = "3f2a91c4-0d6b-4f7e-8a1c-93e5b2d7f014";
const NETWORK_PATH = "/projects/Iberia%202035/networks/iberia-base";
const VERSION_PAGE = `${NETWORK_PATH}/versions/v-3`;

const V3 = version(3, "Results of run 3f2a91c4", {
	version_id: "v-3",
	parent_version_id: "v-2",
	authoring_run_id: RUN_ID,
	status: "succeeded",
	description: "Solved with HiGHS.",
	created_at: "2026-10-07T18:06:00Z",
});
const V4 = version(4, "Edit 1 generator", {
	version_id: "v-4",
	parent_version_id: "v-3",
	created_at: "2026-10-08T09:00:00Z",
});

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 })],
});
const BUS = componentTypeDescription("Bus", "buses", {
	fields: [field("v_nom", { display_name: "V Nom", unit: "kV" })],
});

function atVersion(versionId: string | null): Network {
	return network("Iberia 2035", "iberia-base", {
		version_id: versionId ?? "v-4",
		timesteps: ["t1", "t2", "t3"],
		component_counts:
			versionId === "v-3" ? { generators: 2, buses: 1 } : { generators: 3 },
	});
}

function serveVersions(items: NetworkVersion[] = [V4, V3]) {
	const componentReads: URL[] = [];
	const resultReads: URL[] = [];
	const outputSeriesReads: URL[] = [];
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			atVersion(new URL(request.url).searchParams.get("version")),
		),
		getListNetworksMockHandler(networkPage([atVersion(null)])),
		getListNetworkVersionsMockHandler({ items }),
		getGetNetworkVersionMockHandler(({ params }) => {
			const found = items.find(
				(item) => item.version_id === String(params.versionId),
			);
			return found ?? V3;
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			params.type === "buses" ? BUS : GENERATOR,
		),
		getListComponentsMockHandler(({ params, request }) => {
			componentReads.push(new URL(request.url));
			return componentPage(
				params.type === "buses"
					? [component("Bus", "ES1", { v_nom: 380 })]
					: [
							component("Generator", "ES1-solar", { p_nom: 4200 }),
							component("Generator", "ES1-ccgt", { p_nom: 3600 }),
						],
				{ versionId: "v-3" },
			);
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-3", series: {} }),
		getGetNetworkOutputSeriesIndexMockHandler({
			version_id: "v-3",
			series: {},
		}),
		http.get("*/projects/:project/networks/:name/results", ({ request }) => {
			resultReads.push(new URL(request.url));
			return HttpResponse.json({
				version_id: "v-3",
				authoring_run_id: RUN_ID,
				objective: 1,
				snapshots: ["t1", "t2", "t3"],
				outputs: {},
			});
		}),
		http.get(
			"*/projects/:project/networks/:name/results/series",
			({ request }) => {
				outputSeriesReads.push(new URL(request.url));
				return HttpResponse.json({});
			},
		),
		getGetRunMockHandler(run(RUN_ID, { status: "succeeded", objective: 1 })),
	);
	return { componentReads, resultReads, outputSeriesReads };
}

test("a version's page names its number, title, description, time, status and authoring run", async () => {
	// Arrange
	serveVersions();

	// Act
	await renderWithRouter({ initialLocation: VERSION_PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", {
			level: 1,
			name: "v3 Results of run 3f2a91c4",
		}),
	).toBeInTheDocument();
	expect(screen.getByText("Solved with HiGHS.")).toBeInTheDocument();
	expect(screen.getByText(/^7 Oct 2026 /)).toBeInTheDocument();
	expect(screen.getAllByText("succeeded").length).toBeGreaterThan(0);
	expect(screen.getByRole("link", { name: "run 3f2a91c4" })).toHaveAttribute(
		"href",
		`/runs/${RUN_ID}`,
	);
	expect(
		within(screen.getByRole("navigation", { name: "breadcrumb" })).getByRole(
			"link",
			{ name: "Versions" },
		),
	).toHaveAttribute("href", `${NETWORK_PATH}/versions`);
});

test("a version's component counts link to each type's grid, read-only at that version", async () => {
	// Arrange
	const { componentReads } = serveVersions();
	await renderWithRouter({ initialLocation: VERSION_PAGE });
	const rail = within(
		await screen.findByRole("navigation", { name: "Components" }),
	);
	expect(
		rail.getByRole("link", { name: /^Generator\s*2$/ }),
	).toBeInTheDocument();

	// Act
	await userEvent.click(rail.getByRole("link", { name: /^Bus\s*1$/ }));

	// Assert
	const cell = await screen.findByTestId(gridTestId.cell("ES1", "v_nom"));
	expect(cell).toHaveTextContent("380");
	await userEvent.dblClick(cell);
	expect(screen.queryByRole("textbox", { name: "V Nom" })).toBeNull();
	expect(componentReads.at(-1)?.pathname).toMatch(/\/components\/buses$/);
	expect(componentReads.at(-1)?.searchParams.get("version")).toBe("v-3");
});

test("a version's grid reads the results without series and no output series", async () => {
	// Arrange
	const { resultReads, outputSeriesReads } = serveVersions();
	await renderWithRouter({ initialLocation: VERSION_PAGE });
	const rail = within(
		await screen.findByRole("navigation", { name: "Components" }),
	);

	// Act
	await userEvent.click(await rail.findByRole("link", { name: /^Bus\s*1$/ }));
	await screen.findByTestId(gridTestId.cell("ES1", "v_nom"));

	// Assert
	expect(resultReads.length).toBeGreaterThan(0);
	for (const read of resultReads) {
		expect(read.searchParams.get("series")).toBe("false");
	}
	expect(outputSeriesReads).toEqual([]);
});

test("an older version offers compare with current, which compares it with the current version", async () => {
	// Arrange
	serveVersions();
	const { router } = await renderWithRouter({ initialLocation: VERSION_PAGE });

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Compare" }));

	// Assert
	expect(router.state.location.pathname).toBe(
		"/projects/Iberia 2035/networks/iberia-base/versions/compare",
	);
	expect(router.state.location.search).toEqual({ from: "v-3", to: "v-4" });
});

test("an older version offers Restore…, which opens the restore dialog on it", async () => {
	// Arrange
	serveVersions();
	await renderWithRouter({ initialLocation: VERSION_PAGE });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore…" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: /Restore v3/ }),
	).toBeInTheDocument();
});

test("the current version offers neither compare with current nor Restore…", async () => {
	// Arrange
	serveVersions();

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK_PATH}/versions/v-4` });

	// Assert
	expect(
		await screen.findByRole("heading", {
			level: 1,
			name: "v4 Edit 1 generator",
		}),
	).toBeInTheDocument();
	expect(screen.getByText("current")).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Compare" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Restore…" })).toBeNull();
});

test("a version id the network does not hold shows a not-found state that links back to Versions", async () => {
	// Arrange
	serveVersions();
	server.use(
		http.get("*/projects/:project/networks/:name/versions/:versionId", () =>
			problemResponse(404, "version-not-found", "No version v-404."),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK_PATH}/versions/v-404` });

	// Assert
	expect(await screen.findByText("Version not found")).toBeInTheDocument();
	expect(screen.getAllByText("v-404").length).toBeGreaterThan(0);
	expect(screen.getByRole("link", { name: "Go to Versions" })).toHaveAttribute(
		"href",
		`${NETWORK_PATH}/versions`,
	);
});

test("Save as on a version's page copies that version", async () => {
	// Arrange
	serveVersions();
	const sent: { version_id?: string } = {};
	server.use(
		getCopyNetworkMockHandler(async ({ request }) => {
			const body = (await request.json()) as {
				name: string;
				project: string;
				version_id?: string;
			};
			sent.version_id = body.version_id;
			return network(body.project, body.name);
		}),
	);
	await renderWithRouter({ initialLocation: VERSION_PAGE });
	await userEvent.click(
		await screen.findByRole("button", { name: "Save as…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Save as new network",
	});
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 2"),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	await waitFor(() => expect(sent.version_id).toBe("v-3"));
});
