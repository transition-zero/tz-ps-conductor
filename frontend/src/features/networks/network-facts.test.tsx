import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentTypeDisplay,
	ComponentTypeSummary,
	Network,
	NetworkSnapshotWeightingsWeightings,
	NetworkVersion,
	Run,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSnapshotWeightingsQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { DRAFT_STORE, draftKey, writeDraft } from "@/features/drafts/store";
import { BASEMAP_FALLBACK } from "@/features/map/constants";
import type { MapData } from "@/features/map/map-reads";
import { storeInIndexedDb } from "@/test/indexed-db";
import { features, fireMapEvent, mapDouble } from "@/test/maplibre";
import { mapHandlers, networkMap, serveMap } from "@/test/network-map";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { holdElsewhere } from "@/test/web-locks";

const NETWORK = "/projects/gb/networks/zonal";

const PYPSA_TYPES = [
	"buses",
	"carriers",
	"generators",
	"global_constraints",
	"lines",
	"links",
	"loads",
	"storage_units",
	"stores",
	"transformers",
];

let current: Network;
let earlier: Network;
let types: string[];
let versions: NetworkVersion[];
let runs: Run[];
let weightings: NetworkSnapshotWeightingsWeightings;
let weightingsAsked: (string | null)[];
let mapAsked: URL[];

const PLOTTED = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54 },
		{ name: "South", x: 11.5, y: 48 },
	],
	lines: [{ name: "n-s", bus0: "North", bus1: "South", s_nom: 500 }],
});

const MOVED = networkMap({
	buses: [
		{ name: "East", x: 139.7, y: 35.7 },
		{ name: "West", x: 135.5, y: 34.7 },
	],
});

function drawnBusNames() {
	const buses = mapDouble.sources.get("buses") as unknown as
		| { data: { features: { properties: { name: string } }[] } }
		| undefined;
	return buses?.data.features.map((f) => f.properties.name);
}

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

const NODES = { slug: "nodes", rank: 10 } as const;
const BRANCHES = { slug: "branches", rank: 20 } as const;
const SUPPLY = { slug: "supply_and_demand", rank: 30 } as const;
const STORAGE = { slug: "storage", rank: 40 } as const;
const NETWORK_SECTION = { slug: "network", rank: 50 } as const;
const TECHNOLOGIES = { slug: "technologies", rank: 20 } as const;
const CALLIOPE_NETWORK = { slug: "network", rank: 30 } as const;

function display(
	glyph: ComponentTypeDisplay["glyph"],
	rank: number,
	visibility: ComponentTypeDisplay["visibility"],
	section: ComponentTypeDisplay["section"],
): ComponentTypeDisplay {
	return { glyph, rank, visibility, section, parent: null };
}

const DISPLAYS: Record<string, ComponentTypeDisplay> = {
	buses: display("node", 10, "always", NODES),
	lines: display("line", 20, "always", BRANCHES),
	links: display("link", 30, "when_present", BRANCHES),
	transformers: display("transformer", 40, "when_present", BRANCHES),
	generators: display("generator", 50, "always", SUPPLY),
	loads: display("load", 60, "always", SUPPLY),
	storage_units: display("storage_unit", 70, "always", STORAGE),
	stores: display("store", 80, "when_present", STORAGE),
	carriers: display("carrier", 90, "always", NETWORK_SECTION),
	global_constraints: display("constraint", 100, "always", NETWORK_SECTION),
	nodes: display("node", 10, "always", NODES),
	techs: display("technology", 20, "always", TECHNOLOGIES),
	tech_nodes: display("technology", 30, "always", TECHNOLOGIES),
	globals: display("constraint", 40, "on_expand", CALLIOPE_NETWORK),
};

function typeSummary(token: string): ComponentTypeSummary {
	return {
		url_token: token,
		component_type: token,
		field_count: 1,
		display:
			DISPLAYS[token] ??
			display("generic", 0, "always", { slug: "other", rank: 0 }),
	};
}

function version(id: string, number: number): NetworkVersion {
	return {
		version_id: id,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T00:00:00Z",
		copied_from: null,
	};
}

function run(status: Run["status"], versionId: string): Run {
	return {
		id: "run-1",
		status,
		submitted_at: "2026-11-01T00:00:00Z",
		started_at: "2026-11-01T00:00:00Z",
		network: { project: "gb", name: "zonal", version_id: versionId },
		is_network_absent: false,
		method: "optimize",
		solve_params: {},
		warnings: [],
		facts: [],
	};
}

function problem(status: number, type: string, detail: string) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

function hourly(count: number) {
	return Array.from(
		{ length: count },
		(_, hour) => `2019-01-01T${String(hour).padStart(2, "0")}:00:00`,
	);
}

beforeEach(() => {
	overviewReads();
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v2",
		status: "not_run",
		description: "Great Britain in 20 zones.",
		updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
		timesteps: hourly(24),
		component_counts: {
			buses: 5,
			links: 1,
			generators: 6,
			loads: 5,
			storage_units: 2,
			carriers: 3,
		},
	});
	earlier = { ...current, version_id: "v1", status: "succeeded" };
	types = PYPSA_TYPES;
	versions = [version("v1", 1), version("v2", 2)];
	runs = [];
	weightings = { objective: hourly(24).map(() => 1) };
	weightingsAsked = [];
	mapAsked = serveMap(PLOTTED);
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === "v1"
				? earlier
				: current,
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			version(String(params.versionId), params.versionId === "v1" ? 1 : 2),
		),
		getListNetworkVersionsMockHandler(() => ({ items: versions })),
		getListFrameworkComponentTypesMockHandler(() => ({
			items: types.map(typeSummary),
		})),
		getGetNetworkSnapshotWeightingsMockHandler(({ request }) => {
			weightingsAsked.push(new URL(request.url).searchParams.get("version"));
			return { version_id: "v2", weightings };
		}),
		getListRunsMockHandler(() => page(runs)),
		getListComponentsMockHandler({
			version_id: "v2",
			items: [],
			total: 0,
			limit: null,
			offset: 0,
		}),
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields: [],
			display: {
				glyph: "generic",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families: [],
			referenced_by: [],
		})),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		}),
	);
});

async function panel() {
	return within(
		await screen.findByRole("complementary", { name: "Network at a glance" }),
	);
}

async function components() {
	const list = await (await panel()).findByRole("list", {
		name: "Components",
	});
	await waitFor(() =>
		expect(within(list).getAllByRole("listitem").length).toBeGreaterThan(1),
	);
	return within(list)
		.getAllByRole("listitem")
		.map((item) => item.textContent);
}

async function fact(label: string) {
	const facts = await (await panel()).findByRole("list", { name: "Facts" });
	return within(facts)
		.getAllByRole("listitem")
		.find((item) => item.firstElementChild?.textContent?.startsWith(label));
}

function linkOf(item: HTMLElement | undefined) {
	return item?.querySelector("a")?.getAttribute("href");
}

async function networkCard() {
	const title = await screen.findByRole("heading", { name: "Network" });
	return within(title.closest("section") as HTMLElement);
}

test("a PyPSA network lists the design's types in its order, Links, Transformers and Stores only above 0, then All components", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await components()).toEqual([
		"Buses 5",
		"Lines 0",
		"Links 1",
		"Generators 6",
		"Loads 5",
		"Storage units 2",
		"Carriers 3",
		"Global constraints 0",
		"All components 22",
	]);
	const box = await panel();
	expect(box.getByRole("link", { name: "Storage units 2" })).toHaveAttribute(
		"href",
		`${NETWORK}/components/storage_units`,
	);
	expect(box.getByRole("link", { name: "All components 22" })).toHaveAttribute(
		"href",
		`${NETWORK}/components`,
	);
});

test("a type the draft edits carries its edit count beside the saved count", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v2",
		entries: [
			{ op: "create", type: "buses", name: "B6", id: "b6", body: {} },
			{ op: "create", type: "buses", name: "B7", id: "b7", body: {} },
			{
				op: "delete",
				type: "loads",
				name: "L1",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await components()).toEqual(
			expect.arrayContaining([
				"Buses 22 edited in your draft5",
				"Loads 11 edited in your draft5",
				"Generators 6",
				"All components 22",
			]),
		),
	);
});

test("an earlier version's rows carry no draft edit count", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v2",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "B1",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	// Assert
	expect(await components()).toContain("Buses 5");
});

test("a PyPSA network leaves out a type its framework does not declare", async () => {
	// Arrange
	types = PYPSA_TYPES.filter((token) => token !== "lines");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await components()).not.toContain("Lines 0");
});

test("a Calliope network lists Nodes, Techs and Tech nodes by rank, keeps Globals for Show all types, and has no Network card", async () => {
	// Arrange
	current = {
		...current,
		framework: "Calliope",
		component_counts: { nodes: 5, techs: 9 },
	};
	types = ["globals", "nodes", "tech_nodes", "techs"];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await components()).toEqual([
		"Nodes 5",
		"Techs 9",
		"Tech nodes 0",
		"All components 14",
	]);
	expect(screen.queryByRole("heading", { name: "Network" })).toBeNull();
});

test("each row draws the glyph its framework gives the type", async () => {
	// Arrange
	current = {
		...current,
		framework: "Calliope",
		component_counts: { nodes: 5, techs: 9 },
	};
	types = ["nodes", "techs"];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const list = await (await panel()).findByRole("list", { name: "Components" });
	const row = await within(list).findByRole("link", { name: "Techs 9" });
	expect(row.querySelector("svg path")).toHaveClass("fill-type-technology");
});

test("Show all types adds every other declared type, in the framework's order, with its count and link, and Show fewer hides them", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const collapsed = await components();
	const box = await panel();

	// Act
	await userEvent.click(box.getByRole("button", { name: "Show all types" }));

	// Assert
	expect(await components()).toEqual([
		"Buses 5",
		"Lines 0",
		"Links 1",
		"Transformers 0",
		"Generators 6",
		"Loads 5",
		"Storage units 2",
		"Stores 0",
		"Carriers 3",
		"Global constraints 0",
		"All components 22",
	]);
	expect(box.getByRole("link", { name: "Transformers 0" })).toHaveAttribute(
		"href",
		`${NETWORK}/components/transformers`,
	);
	await userEvent.click(box.getByRole("button", { name: "Show fewer" }));
	expect(await components()).toEqual(collapsed);
	expect(box.getByRole("button", { name: "Show all types" })).toBeVisible();
});

test("Show all types on a Calliope network adds Globals after its other types", async () => {
	// Arrange
	current = {
		...current,
		framework: "Calliope",
		component_counts: { nodes: 5, techs: 9, globals: 1 },
	};
	types = ["globals", "nodes", "tech_nodes", "techs"];
	await renderWithRouter({ initialLocation: NETWORK });
	await components();
	const box = await panel();

	// Act
	await userEvent.click(box.getByRole("button", { name: "Show all types" }));

	// Assert
	expect(await components()).toEqual([
		"Nodes 5",
		"Techs 9",
		"Tech nodes 0",
		"Globals 1",
		"All components 15",
	]);
});

test("a type its framework gives no display is listed in the framework's order, even at 0", async () => {
	// Arrange
	current = {
		...current,
		framework: "other",
		component_counts: { zones: 2 },
	};
	types = ["areas", "zones"];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await components()).toEqual([
		"Areas 0",
		"Zones 2",
		"All components 2",
	]);
});

test("a framework whose declared types are all shown has no Show all types", async () => {
	// Arrange
	current = {
		...current,
		framework: "Calliope",
		component_counts: { nodes: 5, techs: 9 },
	};
	types = ["nodes", "techs", "tech_nodes"];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await components();
	expect(
		(await panel()).queryByRole("button", { name: "Show all types" }),
	).toBeNull();
});

test("an earlier version's expanded rows keep its version in their links", async () => {
	// Arrange
	const at = `${NETWORK}/versions/v1`;
	await renderWithRouter({ initialLocation: at });
	await components();
	const box = await panel();

	// Act
	await userEvent.click(box.getByRole("button", { name: "Show all types" }));

	// Assert
	expect(box.getByRole("link", { name: "Stores 0" })).toHaveAttribute(
		"href",
		`${at}/components/stores`,
	);
});

test("the Network card counts buses and branches, and opens the map", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { buses: 5, lines: 6, links: 1, transformers: 2 },
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByText("5 buses · 9 branches")).toBeVisible();
	expect(card.getByRole("link", { name: "Open map" })).toHaveAttribute(
		"href",
		`${NETWORK}/map`,
	);
});

test("the Network card of a network without buses offers to add one", async () => {
	// Arrange
	current = { ...current, component_counts: {} };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByText("No buses yet.")).toBeVisible();
	expect(card.getByRole("link", { name: "Add bus" })).toHaveAttribute(
		"href",
		`${NETWORK}/components/buses?add=true`,
	);
	expect(card.queryByTestId("map")).toBeNull();
	expect(card.queryByRole("link", { name: "Open the map" })).toBeNull();
	expect(mapAsked).toEqual([]);
});

test("a reader's Network card of a network without buses offers no Add bus", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");

	// Assert
	const card = await networkCard();
	expect(await card.findByText("No buses yet.")).toBeVisible();
	expect(card.queryByRole("link", { name: "Add bus" })).toBeNull();
});

test("the Network card previews the network's map, still, with the counts chip", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { buses: 5, lines: 6, links: 1, transformers: 2 },
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByTestId("map")).toBeVisible();
	const buses = mapDouble.sources.get("buses") as unknown as {
		data: { features: { properties: { name: string } }[] };
	};
	expect(buses.data.features.map((f) => f.properties.name)).toEqual([
		"North",
		"South",
	]);
	expect(mapDouble.props?.interactive).toBe(false);
	expect(mapDouble.attribution?.position).toBe("bottom-right");
	expect(card.getByText("5 buses · 9 branches")).toBeVisible();
	expect(mapAsked.map((url) => url.searchParams.get("version"))).toEqual([
		"v2",
	]);
});

test("the map on the Network card takes no zoom floor, because the card cannot be panned", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await (await networkCard()).findByTestId("map")).toBeVisible();
	expect(mapDouble.instance.setMinZoom).not.toHaveBeenCalled();
});

test("the map preview is one link to the Map tab, on the current version and on an earlier one", async () => {
	// Act
	const { unmount } = await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await (await networkCard()).findByRole("link", { name: "Open the map" }),
	).toHaveAttribute("href", `${NETWORK}/map`);
	unmount();

	// Act
	const at = `${NETWORK}/versions/v1`;
	await renderWithRouter({ initialLocation: at });

	// Assert
	expect(
		await (await networkCard()).findByRole("link", { name: "Open the map" }),
	).toHaveAttribute("href", `${at}/map`);
	expect(mapAsked.at(-1)?.searchParams.get("version")).toBe("v1");
});

test("a network whose buses have no coordinates says so beside its counts, with no map", async () => {
	// Arrange
	serveMap(networkMap({ buses: [{ name: "Nowhere", x: 0, y: 0 }] }));

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(
		await card.findByText("This network's buses have no coordinates"),
	).toBeVisible();
	expect(card.getByText("5 buses · 1 branch")).toBeVisible();
	expect(card.queryByTestId("map")).toBeNull();
	expect(card.queryByRole("link", { name: "Open the map" })).toBeNull();
});

test("a network whose coordinates are not longitude and latitude says so beside its counts, with no map", async () => {
	// Arrange
	serveMap(
		networkMap({ buses: [{ name: "Z10", x: 508272.65, y: 361092.57 }] }),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(
		await card.findByText(
			"This network's coordinates are not longitude and latitude",
		),
	).toBeVisible();
	expect(card.getByText("5 buses · 1 branch")).toBeVisible();
	expect(card.queryByTestId("map")).toBeNull();
});

for (const [status, type] of [
	[500, "/problems/internal"],
	[422, "/problems/unknown-component-type"],
] as const)
	test(`a ${status} columns read leaves the Network card its counts, with no map and no error`, async () => {
		// Arrange
		server.use(
			http.get("*/projects/:project/networks/:name/components\\:columns", () =>
				problem(status, type, "The map is unavailable."),
			),
		);

		// Act
		await renderWithRouter({ initialLocation: NETWORK });

		// Assert
		const card = await networkCard();
		await waitFor(() =>
			expect(
				card.queryByRole("status", { name: "Loading the map" }),
			).toBeNull(),
		);
		expect(card.getByText("5 buses · 1 branch")).toBeVisible();
		expect(card.queryByTestId("map")).toBeNull();
		expect(card.queryByText("The map is unavailable.")).toBeNull();
		expect(card.queryByRole("button", { name: "Try again" })).toBeNull();
	});

test("a device without WebGL leaves the Network card its counts, with no map", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await card.findByTestId("map");
	const error = Object.assign(new Error("WebGL2 is required"), {
		name: "GPUInitializationError",
	});

	// Act
	act(() => fireMapEvent("onError", { error }));

	// Assert
	expect(card.getByText("5 buses · 1 branch")).toBeVisible();
	expect(card.queryByTestId("map")).toBeNull();
	expect(card.queryByRole("link", { name: "Open the map" })).toBeNull();
});

test("a basemap that fails to load leaves the map preview its network on a blank ground", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await card.findByTestId("map");

	// Act
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));

	// Assert
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_FALLBACK);
	expect(card.getByRole("link", { name: "Open the map" })).toBeVisible();
});

test("a new current version keeps the map preview drawn while its map loads, then draws the new one", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await card.findByTestId("map");
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	const asked: (string | null)[] = [];
	server.use(
		...mapHandlers(async ({ request }) => {
			asked.push(new URL(request.url).searchParams.get("version"));
			await answered;
			return { ...MOVED, version_id: "v3" };
		}),
	);

	// Act
	current = { ...current, version_id: "v3" };
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await waitFor(() => expect(asked).toContain("v3"));
	expect(card.queryByRole("status", { name: "Loading the map" })).toBeNull();
	expect(drawnBusNames()).toEqual(["North", "South"]);
	answer();
	await waitFor(() => expect(drawnBusNames()).toEqual(["East", "West"]));
	expect(mapDouble.mounts).toBe(1);
});

test("returning to a cached earlier version fits the preview to that version's buses", async () => {
	// Arrange
	versions = [version("v0", 0), ...versions];
	server.use(
		...mapHandlers(({ request }) =>
			new URL(request.url).searchParams.get("version") === "v1"
				? PLOTTED
				: MOVED,
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1`,
	});
	await (await networkCard()).findByTestId("map");
	const v1Bounds = mapDouble.built?.initialViewState?.bounds;
	await act(async () => router.history.push(`${NETWORK}/versions/v0`));
	await waitFor(() => expect(drawnBusNames()).toEqual(["East", "West"]));

	// Act
	await act(async () => router.history.push(`${NETWORK}/versions/v1`));

	// Assert
	await waitFor(() => expect(drawnBusNames()).toEqual(["North", "South"]));
	expect(mapDouble.built?.initialViewState?.bounds).toEqual(v1Bounds);
});

test("a skeleton holds the map preview's place while the map loads", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		...mapHandlers(async () => {
			await answered;
			return PLOTTED;
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(
		await card.findByRole("status", { name: "Loading the map" }),
	).toBeVisible();
	expect(card.queryByTestId("map")).toBeNull();
	answer();
	expect(await card.findByTestId("map")).toBeVisible();
	expect(card.queryByRole("status", { name: "Loading the map" })).toBeNull();
});

const seedDraft = (entries: unknown[], baseVersion = "v2") =>
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion,
		entries,
		series: {},
	});

const ADD_EAST = [
	{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
	{
		op: "create",
		type: "lines",
		name: "n-e",
		body: { bus0: "North", bus1: "East", s_nom: 200 },
	},
];

const deletes = (type: string, name: string) => ({
	op: "delete",
	type,
	name,
	cascade: false,
	referrers: [],
});

const marked = (id: string) =>
	features(id)
		.filter((each) => each.properties.marked === true)
		.map((each) => String(each.properties.name));

const featureNames = (id: string) =>
	features(id).map((each) => String(each.properties.name));

test("the Network card draws the draft, marks what it adds, ghosts what it deletes, and counts it", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	seedDraft([
		...ADD_EAST,
		{
			op: "create",
			type: "lines",
			name: "e-s",
			body: { bus0: "East", bus1: "South", s_nom: 100 },
		},
		deletes("lines", "n-s"),
	]);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	await waitFor(() =>
		expect(drawnBusNames()?.sort()).toEqual(["East", "North", "South"]),
	);
	expect(marked("buses")).toEqual(["East"]);
	expect(featureNames("ghost-branches")).toEqual(["n-s"]);
	expect(card.getByText("3 buses · 2 branches")).toBeVisible();
});

test("the Network card of a network without buses draws the map of a draft that adds one", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	serveMap(networkMap({}));
	seedDraft([ADD_EAST[0]]);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByTestId("map")).toBeVisible();
	await waitFor(() => expect(drawnBusNames()).toEqual(["East"]));
	expect(card.getByText("1 bus · 0 branches")).toBeVisible();
	expect(card.queryByText("No buses yet.")).toBeNull();
});

test("the Network card of a draft that deletes every bus offers to add one", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	seedDraft([deletes("buses", "North"), deletes("buses", "South")]);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByText("No buses yet.")).toBeVisible();
	expect(card.getByRole("link", { name: "Add bus" })).toBeVisible();
	expect(card.queryByTestId("map")).toBeNull();
});

test("a reader's Network card of a draft that deletes every bus offers no Add bus", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	seedDraft([deletes("buses", "North"), deletes("buses", "South")]);
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");

	// Assert
	const card = await networkCard();
	expect(await card.findByText("No buses yet.")).toBeVisible();
	expect(card.queryByRole("link", { name: "Add bus" })).toBeNull();
});

test("the Network card of a draft the network has moved past draws the saved map", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	seedDraft(ADD_EAST, "v1");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByTestId("map")).toBeVisible();
	await waitFor(() => expect(drawnBusNames()).toEqual(["North", "South"]));
	expect(card.getByText("2 buses · 1 branch")).toBeVisible();
});

test("an earlier version's Network card draws no draft", async () => {
	// Arrange
	earlier = { ...earlier, component_counts: { buses: 2, lines: 1 } };
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	seedDraft(ADD_EAST);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await waitFor(() =>
		expect(drawnBusNames()?.sort()).toEqual(["East", "North", "South"]),
	);

	// Act
	await act(async () => router.history.push(`${NETWORK}/versions/v1`));

	// Assert
	await waitFor(async () =>
		expect(
			(await networkCard()).getByRole("link", { name: "Open map" }),
		).toHaveAttribute("href", `${NETWORK}/versions/v1/map`),
	);
	const card = await networkCard();
	expect(await card.findByText("2 buses · 1 branch")).toBeVisible();
	expect(drawnBusNames()).toEqual(["North", "South"]);
});

test("a draft on a framework without buses reads no map", async () => {
	// Arrange
	current = {
		...current,
		framework: "Calliope",
		component_counts: { nodes: 5, techs: 9 },
	};
	types = ["globals", "nodes", "tech_nodes", "techs"];
	seedDraft([{ op: "create", type: "nodes", name: "N6", body: {} }]);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await components()).toContain("Nodes 11 edited in your draft5"),
	);
	expect(mapAsked).toEqual([]);
	expect(screen.queryByRole("heading", { name: "Network" })).toBeNull();
});

test("the Network card of a network with buses draws its draft when the framework's types cannot be read", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/storage-unavailable", title: "Unavailable" },
				{ status: 503 },
			);
		}),
	);
	seedDraft(ADD_EAST);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await networkCard();
	await waitFor(() =>
		expect(drawnBusNames()?.sort()).toEqual(["East", "North", "South"]),
	);
	expect(marked("buses")).toEqual(["East"]);
});

test("the Network card of a draft that deletes every bus offers to add one when the framework's types cannot be read", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw unavailable();
		}),
	);
	seedDraft([deletes("buses", "North"), deletes("buses", "South")]);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByText("No buses yet.")).toBeVisible();
	expect(card.getByRole("link", { name: "Add bus" })).toBeVisible();
});

test("the Network card holds its place while the draft's map loads, without offering to add a bus", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	server.use(
		...mapHandlers(async () => {
			await new Promise(() => {});
			return networkMap({});
		}),
	);
	seedDraft([ADD_EAST[0]]);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(
		await card.findByRole("status", { name: "Loading the map" }),
	).toBeVisible();
	expect(card.queryByText("No buses yet.")).toBeNull();
});

test("the Network card of a draft whose map cannot be read shows its counts, without offering to add a bus", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	serveMap(networkMap({}));
	server.use(
		getGetFrameworkComponentTypeMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/storage-unavailable", title: "Unavailable" },
				{ status: 503 },
			);
		}),
	);
	seedDraft([
		ADD_EAST[0],
		{
			op: "update",
			type: "carriers",
			name: "AC",
			patch: { name: "AC2" },
			before: { name: "AC" },
		},
	]);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(await card.findByText("0 buses · 0 branches")).toBeVisible();
	expect(card.queryByText("No buses yet.")).toBeNull();
});

const unavailable = () =>
	HttpResponse.json(
		{ type: "/problems/storage-unavailable", title: "Unavailable" },
		{ status: 503 },
	);

function serveSave(
	before: MapData,
	after: Partial<Network>,
	saved: () => Promise<MapData> | MapData,
) {
	const asked: (string | null)[] = [];
	const write = () => {
		current = { ...current, version_id: "v3", ...after };
		return { version_id: "v3", components: [], warnings: [], removed: [] };
	};
	server.use(
		...mapHandlers(async ({ request }) => {
			const at = new URL(request.url).searchParams.get("version");
			asked.push(at);
			if (at !== "v3") return { ...before, version_id: "v2" };
			return { ...(await saved()), version_id: "v3" };
		}),
		getEditComponentsWithJsonMockHandler(write),
		getEditComponentsWithFormDataMockHandler(write),
	);
	return asked;
}

function holdNetworkReread() {
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v1")
				return earlier;
			if (current.version_id === "v3") await held;
			return current;
		}),
	);
	return release;
}

async function saveFromOverview() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
}

async function saved() {
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Save version" })).toBeNull(),
	);
	await waitFor(() => expect(current.version_id).toBe("v3"));
}

test("Save from the Overview keeps the draft drawn on the Network card until the saved version's map is", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const asked = serveSave(
		networkMap({}),
		{ component_counts: { buses: 1 } },
		async () => {
			await held;
			return networkMap({ buses: [{ name: "East", x: 14, y: 52 }] });
		},
	);
	seedDraft([ADD_EAST[0]]);
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await waitFor(() => expect(drawnBusNames()).toEqual(["East"]));
	const drawings: (string[] | undefined)[] = [];
	const empty: boolean[] = [];
	const sources = mapDouble.sources;
	const set = sources.set.bind(sources);
	sources.set = (id, props) => {
		if (id === "buses")
			drawings.push(
				(
					props as unknown as {
						data: { features: { properties: { name: string } }[] };
					}
				).data.features.map((each) => each.properties.name),
			);
		return set(id, props);
	};
	const watch = new MutationObserver(() =>
		empty.push(card.queryByText("No buses yet.") !== null),
	);
	watch.observe(document.body, { childList: true, subtree: true });

	// Act
	await saveFromOverview();
	await waitFor(() => expect(asked).toContain("v3"));
	await act(async () => delay(50));

	// Assert
	expect(marked("buses")).toEqual(["East"]);

	// Act
	release();

	// Assert
	await waitFor(() => expect(marked("buses")).toEqual([]));
	watch.disconnect();
	expect(drawnBusNames()).toEqual(["East"]);
	expect(drawings.filter((each) => !each?.includes("East"))).toEqual([]);
	expect(empty).not.toContain(true);
	expect(mapDouble.mounts).toBe(1);
	expect(card.getByText("1 bus · 0 branches")).toBeVisible();
});

test("Save from the Overview of a network with buses keeps the draft drawn on the Network card until the saved version's map is", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const asked = serveSave(
		PLOTTED,
		{ component_counts: { buses: 3, lines: 1 } },
		async () => {
			await held;
			return networkMap({
				buses: [
					{ name: "North", x: 10, y: 54 },
					{ name: "South", x: 11.5, y: 48 },
					{ name: "East", x: 14, y: 52 },
				],
				lines: [{ name: "n-s", bus0: "North", bus1: "South", s_nom: 500 }],
			});
		},
	);
	seedDraft([ADD_EAST[0]]);
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await waitFor(() => expect(marked("buses")).toEqual(["East"]));
	const drawings: (string[] | undefined)[] = [];
	const savedCounts: boolean[] = [];
	const sources = mapDouble.sources;
	const set = sources.set.bind(sources);
	sources.set = (id, props) => {
		if (id === "buses")
			drawings.push(
				(
					props as unknown as {
						data: { features: { properties: { name: string } }[] };
					}
				).data.features.map((each) => each.properties.name),
			);
		return set(id, props);
	};
	const watch = new MutationObserver(() =>
		savedCounts.push(card.queryByText("2 buses · 1 branch") !== null),
	);
	watch.observe(document.body, { childList: true, subtree: true });

	// Act
	await saveFromOverview();
	await waitFor(() => expect(asked).toContain("v3"));
	await act(async () => delay(50));

	// Assert
	expect(marked("buses")).toEqual(["East"]);

	// Act
	release();

	// Assert
	await waitFor(() => expect(marked("buses")).toEqual([]));
	watch.disconnect();
	expect(drawings.filter((each) => !each?.includes("East"))).toEqual([]);
	expect(savedCounts).not.toContain(true);
	expect(mapDouble.mounts).toBe(1);
	expect(card.getByText("3 buses · 1 branch")).toBeVisible();
});

test("Save of a draft that cannot be drawn does not bring back an earlier draft's drawing", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	serveSave(networkMap({}), { component_counts: {} }, () => networkMap({}));
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			if (params.type === "generators") throw unavailable();
			return {
				component_type: String(params.type),
				url_token: String(params.type),
				fields: [],
				display: {
					glyph: "generic",
					rank: 0,
					visibility: "always",
					section: { slug: "other", rank: 0 },
					parent: null,
				},
				port_families: [],
				referenced_by: [],
			};
		}),
	);
	seedDraft([ADD_EAST[0]]);
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await waitFor(() => expect(drawnBusNames()).toEqual(["East"]));
	act(() => {
		writeDraft("gb", "zonal", {
			baseVersion: "v2",
			entries: [
				{
					op: "update",
					type: "carriers",
					name: "AC",
					patch: { name: "AC2" },
					before: { name: "AC" },
				},
			],
		});
	});
	await card.findByText("0 buses · 0 branches");

	// Act
	await saveFromOverview();
	await saved();

	// Assert
	expect(await card.findByText("No buses yet.")).toBeVisible();
	expect(card.queryByTestId("map")).toBeNull();
});

test("Save of a draft that deletes every bus offers to add one on the Network card", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	serveSave(PLOTTED, { component_counts: {} }, () => networkMap({}));
	seedDraft([deletes("buses", "North"), deletes("buses", "South")]);
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await card.findByText("No buses yet.");

	// Act
	await saveFromOverview();
	await saved();

	// Assert
	expect(await card.findByText("No buses yet.")).toBeVisible();
	await waitFor(() => expect(card.queryByTestId("map")).toBeNull());
	expect(card.getByRole("link", { name: "Add bus" })).toBeVisible();
});

test("Save of a draft that deletes every bus never draws its buses again while the network is read again", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	serveSave(PLOTTED, { component_counts: {} }, () => networkMap({}));
	const release = holdNetworkReread();
	seedDraft([deletes("buses", "North"), deletes("buses", "South")]);
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await card.findByText("No buses yet.");
	const empty: boolean[] = [];
	const watch = new MutationObserver(() =>
		empty.push(
			card.queryByText("No buses yet.") !== null &&
				card.queryByTestId("map") === null,
		),
	);
	watch.observe(document.body, { childList: true, subtree: true });

	// Act
	await saveFromOverview();
	await saved();
	await act(async () => delay(100));
	release();
	await act(async () => delay(50));

	// Assert
	watch.disconnect();
	expect(empty).not.toContain(false);
	expect(card.getByText("No buses yet.")).toBeVisible();
});

test("Save from the Overview counts the saved version's map while the network is read again", async () => {
	// Arrange
	current = { ...current, component_counts: { buses: 2, lines: 1 } };
	serveSave(PLOTTED, { component_counts: { buses: 3, lines: 1 } }, () =>
		networkMap({
			buses: [
				{ name: "North", x: 10, y: 54 },
				{ name: "South", x: 11.5, y: 48 },
				{ name: "East", x: 14, y: 52 },
			],
			lines: [{ name: "n-s", bus0: "North", bus1: "South", s_nom: 500 }],
		}),
	);
	const release = holdNetworkReread();
	seedDraft([ADD_EAST[0]]);
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await waitFor(() => expect(marked("buses")).toEqual(["East"]));

	// Act
	await saveFromOverview();
	await saved();
	await waitFor(() => expect(marked("buses")).toEqual([]));

	// Assert
	expect(drawnBusNames()?.sort()).toEqual(["East", "North", "South"]);
	expect(card.getByText("3 buses · 1 branch")).toBeVisible();
	release();
});

test("Save whose new map cannot be read leaves the Network card its counts", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	serveSave(networkMap({}), { component_counts: { buses: 1 } }, () => {
		throw unavailable();
	});
	seedDraft([ADD_EAST[0]]);
	await renderWithRouter({ initialLocation: NETWORK });
	const card = await networkCard();
	await waitFor(() => expect(drawnBusNames()).toEqual(["East"]));

	// Act
	await saveFromOverview();
	await saved();

	// Assert
	await waitFor(() => expect(card.queryByTestId("map")).toBeNull());
	expect(card.getByText("1 bus · 0 branches")).toBeVisible();
});

test("a network without buses offers to add one, even after its map's read has failed elsewhere", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	server.use(
		...mapHandlers(() => {
			throw unavailable();
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByRole("button", { name: "Try again" });

	// Act
	await act(async () => router.history.push(NETWORK));

	// Assert
	const card = await networkCard();
	expect(await card.findByText("No buses yet.")).toBeVisible();
});

test("the facts name the project, the version, the time axis and when the network was updated", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const project = await fact("Project");
	expect(project).toHaveTextContent("Project gb");
	expect(linkOf(project)).toBe("/projects/gb");
	await waitFor(async () =>
		expect(await fact("Version")).toHaveTextContent("Version v2 · Edit 2"),
	);
	expect(linkOf(await fact("Version"))).toBe(`${NETWORK}/versions`);
	expect(await fact("Snapshots")).toHaveTextContent("Snapshots 24 snapshots");
	expect(await fact("First snapshot")).toHaveTextContent(
		"First snapshot 2019-01-01 00:00",
	);
	expect(await fact("Last snapshot")).toHaveTextContent(
		"Last snapshot 2019-01-01 23:00",
	);
	expect(await fact("Last updated")).toHaveTextContent("Last updated 5m ago");
	expect(await fact("Copied from")).toBeUndefined();
});

test("a network in the unassigned project names it as received, linked", async () => {
	// Arrange
	current = { ...current, project: "_unassigned" };

	// Act
	await renderWithRouter({
		initialLocation: "/projects/_unassigned/networks/zonal",
	});

	// Assert
	const project = await fact("Project");
	expect(project).toHaveTextContent(/^Project _unassigned$/);
	expect(linkOf(project)).toBe("/projects/_unassigned");
});

test("a copy names the network it was copied from, from its first version, linked to the source version", async () => {
	// Arrange
	versions = [
		{
			...version("v1", 1),
			copied_from: {
				project: "aurelia",
				network: "High wind 2030",
				version_id: "s3",
			},
		},
		version("v2", 2),
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Copied from")).toHaveTextContent(
			"Copied from High wind 2030",
		),
	);
	expect(linkOf(await fact("Copied from"))).toBe(
		"/projects/aurelia/networks/High%20wind%202030/versions/s3",
	);
});

test("a blank network reads Snapshots Not set, and has no First, Last or Weightings rows", async () => {
	// Arrange
	current = { ...current, timesteps: [] };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await fact("Snapshots")).toHaveTextContent("Snapshots Not set");
	const notSet = within((await fact("Snapshots")) as HTMLElement).getByText(
		"Not set",
	);
	expect(notSet.closest(".text-brand, .text-muted-foreground")).toHaveClass(
		"text-brand",
	);
	expect(await fact("First snapshot")).toBeUndefined();
	expect(await fact("Last snapshot")).toBeUndefined();
	expect(await fact("Weightings")).toBeUndefined();
	expect(weightingsAsked).toEqual([]);
});

test("Weightings reads as describeWeighting does when every kind agrees", async () => {
	// Arrange
	weightings = {
		objective: hourly(24).map(() => 3),
		stores: hourly(24).map(() => 3),
		generators: hourly(24).map(() => 3),
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Weightings")).toHaveTextContent(
			"Weightings 3 at every snapshot",
		),
	);
});

test("Weightings that differ by kind read so, with a line for each", async () => {
	// Arrange
	weightings = {
		objective: hourly(24).map(() => 3),
		generators: hourly(24).map((_, at) => (at % 2 === 0 ? 1 : 168)),
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Weightings")).toHaveTextContent(
			"Weightings Differ by kind",
		),
	);
	const kinds = within((await fact("Weightings")) as HTMLElement).getAllByRole(
		"listitem",
	);
	expect(kinds.map((kind) => kind.textContent)).toEqual([
		"Objective 3 at every snapshot",
		"Generators 1 to 168, 2 values",
	]);
});

test("Weightings that differ by kind are listed Objective, Stores, Generators, then any other as read", async () => {
	// Arrange
	weightings = {
		line_loss: hourly(24).map(() => 2),
		objective: hourly(24).map(() => 3),
		generators: hourly(24).map(() => 1),
		stores: hourly(24).map(() => 4),
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Weightings")).toHaveTextContent("Differ by kind"),
	);
	const kinds = within((await fact("Weightings")) as HTMLElement)
		.getAllByRole("listitem")
		.map((kind) => kind.textContent);
	expect(kinds).toEqual([
		"Objective 3 at every snapshot",
		"Stores 4 at every snapshot",
		"Generators 1 at every snapshot",
		"Line loss 2 at every snapshot",
	]);
});

test("a framework that declares no weighting has no Weightings row", async () => {
	// Arrange
	weightings = {};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(() => expect(weightingsAsked).toHaveLength(1));
	await waitFor(async () => expect(await fact("Weightings")).toBeUndefined());
	expect(await fact("Last solve")).toBeDefined();
});

test("a weightings read with no values at any snapshot has no Weightings row", async () => {
	// Arrange
	weightings = { objective: [], generators: [], stores: [] };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(() => expect(weightingsAsked).toHaveLength(1));
	await waitFor(async () => expect(await fact("Weightings")).toBeUndefined());
	expect(await fact("Last solve")).toBeDefined();
});

test("Last solve reads Running on the run's version while a run is in flight, and links to Solve", async () => {
	// Arrange
	runs = [run("running", "v2")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Last solve")).toHaveTextContent(
			"Last solve Running on v2",
		),
	);
	expect(linkOf(await fact("Last solve"))).toBe(`${NETWORK}/solve`);
});

test("Last solve names a run still live under a newer one that has finished, as the header does", async () => {
	// Arrange
	runs = [{ ...run("failed", "v2"), id: "newer" }, run("running", "v1")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Last solve")).toHaveTextContent(
			"Last solve Running on v1",
		),
	);
});

test("Last solve keeps naming the run's version after a later edit", async () => {
	// Arrange
	versions = [version("v1", 1), version("v2", 2)];
	runs = [run("succeeded", "v1")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Last solve")).toHaveTextContent(
			"Last solve Succeeded on v1",
		),
	);
});

test("Last solve of a network never solved reads Not run", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Last solve")).toHaveTextContent("Last solve Not run"),
	);
});

test("an earlier version's side panel reads that version, its own outcome, and links that keep its version", async () => {
	// Arrange
	runs = [run("running", "v2")];
	const at = `${NETWORK}/versions/v1`;

	// Act
	await renderWithRouter({ initialLocation: at });

	// Assert
	await waitFor(async () =>
		expect(await fact("Version")).toHaveTextContent("Version v1 · Edit 1"),
	);
	expect(await fact("Last solve")).toHaveTextContent("Last solve Succeeded");
	expect(linkOf(await fact("Last solve"))).toBeUndefined();
	const box = await panel();
	expect(box.getByRole("link", { name: "Buses 5" })).toHaveAttribute(
		"href",
		`${at}/components/buses`,
	);
	expect(box.getByRole("link", { name: "All components 22" })).toHaveAttribute(
		"href",
		`${at}/components`,
	);
	expect(
		(await networkCard()).getByRole("link", { name: "Open map" }),
	).toHaveAttribute("href", `${at}/map`);
	await waitFor(() => expect(weightingsAsked).toEqual(["v1"]));
});

test("a failed read shows the problem's detail and Try again in its own place, and the rest still renders", async () => {
	// Arrange
	let failing = true;
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			if (failing)
				throw problem(503, "/problems/unavailable", "The registry is down.");
			return { items: types.map(typeSummary) };
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const box = await panel();
	expect(await box.findByText("The registry is down.")).toBeVisible();
	expect(box.getByRole("link", { name: "All components 22" })).toHaveAttribute(
		"href",
		`${NETWORK}/components`,
	);
	expect(await fact("Snapshots")).toHaveTextContent("Snapshots 24 snapshots");
	failing = false;
	await userEvent.click(box.getByRole("button", { name: "Try again" }));
	expect(await components()).toContain("Buses 5");
});

test("All components shows its count and link while the type rows load", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => new Promise(() => {})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const box = await panel();
	expect(
		await box.findByRole("link", { name: "All components 22" }),
	).toHaveAttribute("href", `${NETWORK}/components`);
	expect(box.queryByRole("link", { name: "Buses 5" })).toBeNull();
});

test("a snapshot label that is not a date and time reads in full", async () => {
	// Arrange
	current = {
		...current,
		timesteps: ["Winter peak 2030", "Summer peak 2030"],
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await fact("First snapshot")).toHaveTextContent(
		"First snapshot Winter peak 2030",
	);
	expect(await fact("Last snapshot")).toHaveTextContent(
		"Last snapshot Summer peak 2030",
	);
});

test("a type the frontend knows reads its own name, and one it does not reads from its token", async () => {
	// Arrange
	weightings = {
		objective: hourly(24).map(() => 3),
		generators: hourly(24).map(() => 1),
		line_loss: hourly(24).map(() => 2),
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await components()).toContain("Storage units 2");
	await waitFor(async () =>
		expect(await fact("Weightings")).toHaveTextContent("Differ by kind"),
	);
	const kinds = within((await fact("Weightings")) as HTMLElement)
		.getAllByRole("listitem")
		.map((kind) => kind.textContent);
	expect(kinds).toEqual([
		"Objective 3 at every snapshot",
		"Generators 1 at every snapshot",
		"Line loss 2 at every snapshot",
	]);
});

test("a version with no title reads its number alone", async () => {
	// Arrange
	versions = [version("v1", 1), { ...version("v2", 2), title: "" }];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Version")).toHaveTextContent(/^Version v2$/),
	);
});

test("version numbers read as numbers in the Version and Last solve rows", async () => {
	// Arrange
	versions = [version("v1", 1233), version("v2", 1234)];
	runs = [run("succeeded", "v2")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Version")).toHaveTextContent("Version v1,234 · Edit"),
	);
	await waitFor(async () =>
		expect(await fact("Last solve")).toHaveTextContent(
			"Last solve Succeeded on v1,234",
		),
	);
});

test("a failed refresh of Weightings or Last solve shows the problem, not the facts it read before", async () => {
	// Arrange
	runs = [run("succeeded", "v2")];
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await waitFor(async () =>
		expect(await fact("Weightings")).toHaveTextContent(
			"Weightings 1 at every snapshot",
		),
	);
	await waitFor(async () =>
		expect(await fact("Last solve")).toHaveTextContent(
			"Last solve Succeeded on v2",
		),
	);
	server.use(
		getGetNetworkSnapshotWeightingsMockHandler(() => {
			throw problem(503, "/problems/unavailable", "Weightings are down.");
		}),
		getListRunsMockHandler(() => {
			throw problem(503, "/problems/unavailable", "Runs are down.");
		}),
	);

	// Act
	await act(async () =>
		Promise.all([
			queryClient.refetchQueries({
				queryKey: getGetNetworkSnapshotWeightingsQueryKey("gb", "zonal"),
			}),
			queryClient.refetchQueries({ queryKey: getListRunsQueryKey() }),
		]),
	);

	// Assert
	const weightingsRow = (await fact("Weightings")) as HTMLElement;
	expect(within(weightingsRow).getByText("Weightings are down.")).toBeVisible();
	expect(weightingsRow).not.toHaveTextContent("1 at every snapshot");
	expect(
		within(weightingsRow).getByRole("button", { name: "Try again" }),
	).toBeVisible();
	const lastSolve = (await fact("Last solve")) as HTMLElement;
	expect(within(lastSolve).getByText("Runs are down.")).toBeVisible();
	expect(lastSolve).not.toHaveTextContent("Succeeded on v2");
	expect(
		within(lastSolve).getByRole("button", { name: "Try again" }),
	).toBeVisible();
});

test("a failed refresh of the framework's types shows the problem and Try again in place of its rows", async () => {
	// Arrange
	let failing = false;
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			if (failing)
				throw problem(503, "/problems/unavailable", "The registry is down.");
			return { items: types.map(typeSummary) };
		}),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	expect(await components()).toContain("Buses 5");
	failing = true;

	// Act
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
		}),
	);

	// Assert
	const box = await panel();
	expect(await box.findByText("The registry is down.")).toBeVisible();
	expect(box.queryByRole("link", { name: "Buses 5" })).toBeNull();
	expect(box.getByRole("link", { name: "All components 22" })).toBeVisible();
	failing = false;
	await userEvent.click(box.getByRole("button", { name: "Try again" }));
	expect(await components()).toContain("Buses 5");
	expect(box.queryByText("The registry is down.")).toBeNull();
});

test("the Network card draws its counts while the framework's types load", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => new Promise(() => {})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const card = await networkCard();
	expect(card.getByText("5 buses · 1 branch")).toBeVisible();
	expect(card.getByRole("link", { name: "Open map" })).toBeVisible();
});

test("a network without buses draws no Network card until its framework's types answer", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	server.use(
		getListFrameworkComponentTypesMockHandler(() => new Promise(() => {})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await panel();
	expect(screen.queryByRole("link", { name: "Open map" })).toBeNull();
});

test("a network without buses whose framework's types fail to load has no Network card, and the error only in the side panel and the Constraints card", async () => {
	// Arrange
	current = { ...current, component_counts: {} };
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw problem(503, "/problems/unavailable", "The registry is down.");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await (await panel()).findByText("The registry is down."),
	).toBeVisible();
	const constraints = screen.getByRole("heading", { name: "Constraints" });
	expect(
		within(constraints.closest("section") as HTMLElement).getByText(
			"The registry is down.",
		),
	).toBeVisible();
	expect(screen.getAllByText("The registry is down.")).toHaveLength(2);
	expect(screen.queryByRole("heading", { name: "Network" })).toBeNull();
	expect(screen.queryByRole("link", { name: "Open map" })).toBeNull();
});

test("a framework known to declare no buses keeps no Network card after a failed refresh of its types", async () => {
	// Arrange
	current = {
		...current,
		framework: "Calliope",
		component_counts: { nodes: 5 },
	};
	types = ["nodes", "techs", "tech_nodes"];
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	expect(await components()).toContain("Nodes 5");
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw problem(503, "/problems/unavailable", "The registry is down.");
		}),
	);

	// Act
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getListFrameworkComponentTypesQueryKey("Calliope"),
		}),
	);

	// Assert
	expect(
		queryClient.getQueryState(
			getListFrameworkComponentTypesQueryKey("Calliope"),
		)?.status,
	).toBe("error");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
	expect(screen.queryByRole("heading", { name: "Network" })).toBeNull();
	expect(screen.queryByRole("link", { name: "Open map" })).toBeNull();
});

test("Last solve reads the run's state alone when its version is no longer listed", async () => {
	// Arrange
	versions = [version("v2", 2)];
	runs = [run("succeeded", "v1")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await waitFor(async () =>
		expect(await fact("Last solve")).toHaveTextContent(
			/^Last solve Succeeded$/,
		),
	);
});
