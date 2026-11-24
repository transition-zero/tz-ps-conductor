import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesIndexMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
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
		getGetRunMockHandler(run(RUN_ID, { status: "succeeded", objective: 1 })),
	);
	return { componentReads };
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

const V2 = version(2, "Edit 3 generators", {
	version_id: "v-2",
	parent_version_id: "v-1",
	created_at: "2026-10-07T17:00:00Z",
});

test("a version a run solved names the run and the version it wrote, instead of not run", async () => {
	// Arrange
	serveVersions([V4, V3, V2]);
	server.use(
		getGetRunMockHandler(
			run(RUN_ID, {
				status: "succeeded",
				network: {
					project: "Iberia 2035",
					name: "iberia-base",
					version_id: "v-2",
				},
				output_version_id: "v-3",
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK_PATH}/versions/v-2` });

	// Assert
	const pill = await screen.findByRole("link", { name: "Optimize run in v3" });
	expect(pill).toHaveAttribute(
		"href",
		`${NETWORK_PATH}/components/buses?version=v-3`,
	);
	expect(screen.queryByText("not run")).toBeNull();
});

test("a version whose authoring run cannot be read keeps its own status", async () => {
	// Arrange
	serveVersions([V4, V3, V2]);
	server.use(
		http.get("*/api/runs/:runId", () =>
			problemResponse(500, "internal", "The run read failed."),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK_PATH}/versions/v-2` });

	// Assert
	expect(await screen.findByText("not run")).toBeInTheDocument();
	expect(screen.queryByText(/run in v/)).toBeNull();
});

test("a version no run solved still reads not run", async () => {
	// Arrange
	serveVersions([V4, V3, V2]);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK_PATH}/versions/v-4` });

	// Assert
	expect(await screen.findByText("not run")).toBeInTheDocument();
	expect(screen.queryByText(/run in v/)).toBeNull();
});

test("a version's page links to its components at that version and shows no grid", async () => {
	// Arrange
	serveVersions();

	// Act
	await renderWithRouter({ initialLocation: VERSION_PAGE });

	// Assert
	const link = await screen.findByRole("link", {
		name: "Components at this version",
	});
	expect(link).toHaveAttribute(
		"href",
		`${NETWORK_PATH}/components/buses?version=v-3`,
	);
	expect(screen.queryByRole("grid")).toBeNull();
	expect(screen.queryByRole("navigation", { name: "Components" })).toBeNull();
});

test("an old ?type= link opens that type's components at the version", async () => {
	// Arrange
	serveVersions();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${VERSION_PAGE}?type=generators`,
	});

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("ES1-solar", "p_nom")),
	).toHaveTextContent("4,200");
	expect(router.state.location.pathname).toBe(
		"/projects/Iberia 2035/networks/iberia-base/components/generators",
	);
	expect(router.state.location.search).toEqual({ version: "v-3" });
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
