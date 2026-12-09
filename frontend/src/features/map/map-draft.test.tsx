import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Color, expression } from "@maplibre/maplibre-gl-style-spec";
import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, describe, expect, onTestFinished, test } from "vitest";
import type { DraftEntry } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	loadDraft,
	writeDraft,
} from "@/features/drafts/store";
import { DIM } from "@/features/map/constants";
import { PYPSA } from "@/test/components";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	click,
	features,
	fireMapEvent,
	mapDouble,
	named,
	rightClick,
} from "@/test/maplibre";
import {
	field,
	mapHandlers,
	NETWORK,
	networkMap,
	openMap,
	serveNetwork,
} from "@/test/network-map";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const MAP = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54 },
		{ name: "Capital", x: 11, y: 51 },
		{ name: "South", x: 11.5, y: 48 },
	],
	lines: [
		{ name: "n-c", bus0: "North", bus1: "Capital", s_nom: 500 },
		{ name: "c-s", bus0: "Capital", bus1: "South", s_nom: 300 },
	],
	generators: [{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 }],
});

const REFERENCE = {
	kind: "component" as const,
	component_types: ["Bus"],
	type_from_field: null,
	component_type: null,
	strength: null,
	also_catalogue: false,
};

const FIELDS: Record<string, FieldDescription[]> = {
	buses: [field("x"), field("y")],
	lines: [
		field("bus0", { value_type: "string", references: REFERENCE }),
		field("bus1", { value_type: "string", references: REFERENCE }),
		field("s_nom"),
	],
	generators: [
		field("bus", { value_type: "string", references: REFERENCE }),
		field("p_nom"),
	],
};

const ROWS: Record<string, ComponentBody[]> = {
	buses: [
		{ component_type: "Bus", name: "Capital", x: 11, y: 51 },
		{ component_type: "Bus", name: "North", x: 10, y: 54 },
		{ component_type: "Bus", name: "South", x: 11.5, y: 48 },
	],
	lines: [
		{
			component_type: "Line",
			name: "c-s",
			bus0: "Capital",
			bus1: "South",
			s_nom: 300,
		},
		{
			component_type: "Line",
			name: "n-c",
			bus0: "North",
			bus1: "Capital",
			s_nom: 500,
		},
	],
	generators: [
		{ component_type: "Generator", name: "wind", bus: "North", p_nom: 100 },
	],
};

const mapReads: (string | null)[] = [];

beforeEach(() => {
	mapReads.length = 0;
	serveNetwork({ fields: FIELDS, rows: ROWS });
	server.use(
		...mapHandlers(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			mapReads.push(version);
			return { ...MAP, version_id: version ?? "v2" };
		}),
	);
});

const TYPES_URL = "*/frameworks/:framework/component-types";

const unavailable = () =>
	HttpResponse.json(
		{ type: "/problems/storage-unavailable", title: "Unavailable" },
		{ status: 503 },
	);

const seed = (entries: unknown[], record: Record<string, unknown> = {}) =>
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v2",
		entries,
		series: {},
		...record,
	});

const names = (id: string) =>
	features(id).map((each) => String(each.properties.name));

const ADD_EAST: DraftEntry[] = [
	{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
	{
		op: "create",
		type: "lines",
		name: "n-e",
		body: { bus0: "North", bus1: "East", s_nom: 200 },
	},
];

const RENAME_NORTH: DraftEntry = {
	op: "update",
	type: "buses",
	name: "North",
	patch: { name: "N2" },
	before: { name: "North" },
};

const types = () => screen.getByRole("group", { name: "Component types" });
const tab = (name: RegExp) => within(types()).getByRole("button", { name });
const row = async (grid: string, name: string | RegExp) => {
	const cell = await within(
		await screen.findByRole("grid", { name: grid }),
	).findByRole("gridcell", { name });
	return cell.closest('[role="row"]') as HTMLElement;
};

test("a bus and a line the draft adds draw, and a line it deletes does not", async () => {
	// Arrange
	seed([
		...ADD_EAST,
		{
			op: "delete",
			type: "lines",
			name: "c-s",
			cascade: false,
			referrers: [],
		},
	]);

	// Act
	await openMap();

	// Assert
	await waitFor(() => expect(names("buses")).toContain("East"));
	expect(names("branches")).toEqual(expect.arrayContaining(["n-c", "n-e"]));
	expect(names("branches")).not.toContain("c-s");
	expect(mapDouble.mounts).toBe(1);
});

test("an edit redraws the map without moving the camera", async () => {
	// Arrange
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("North"));
	mapDouble.ref.fitBounds.mockClear();

	// Act
	act(() => {
		writeDraft("gb", "zonal", { baseVersion: "v2", entries: ADD_EAST });
	});

	// Assert
	await waitFor(() => expect(names("buses")).toContain("East"));
	expect(names("branches")).toContain("n-e");
	expect(mapDouble.mounts).toBe(1);
	expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
});

test("a first rename keeps the map drawn while the framework's types are read, then draws the new name", async () => {
	// Arrange
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await held;
			return { items: PYPSA };
		}),
	);
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("North"));

	// Act
	act(() => {
		writeDraft("gb", "zonal", { baseVersion: "v2", entries: [RENAME_NORTH] });
	});
	await act(async () => delay(50));

	// Assert
	expect(screen.getByTestId("map")).toBeInTheDocument();
	expect(names("buses")).toContain("North");

	// Act
	release();

	// Assert
	await waitFor(() => expect(names("buses")).toContain("N2"));
	expect(names("buses")).not.toContain("North");
	expect(names("branches")).toContain("n-c");
	expect(mapDouble.mounts).toBe(1);
});

test("a draft the network has moved past draws the saved current map", async () => {
	// Arrange
	seed(ADD_EAST, { baseVersion: "v1" });

	// Act
	await openMap();

	// Assert
	await screen.findByRole("region", { name: "Draft behind" });
	expect(names("buses")).toEqual(["North", "Capital", "South"]);
	expect(names("branches")).not.toContain("n-e");
	expect(mapReads).not.toContain("v1");
});

test("a draft whose series rest on another version draws the saved current map", async () => {
	// Arrange
	seed(ADD_EAST, { seriesBaseVersion: "v1" });

	// Act
	await openMap();

	// Assert
	await screen.findByRole("region", { name: "Draft behind" });
	expect(names("buses")).toEqual(["North", "Capital", "South"]);
	expect(names("branches")).not.toContain("n-e");
});

test("an earlier version draws no draft", async () => {
	// Arrange
	seed(ADD_EAST);
	await loadDraft("gb", "zonal");

	// Act
	await openMap(`${NETWORK}/versions/v1/map`);
	await act(async () => delay(100));

	// Assert
	expect(names("buses")).toEqual(["North", "Capital", "South"]);
	expect(mapReads).toEqual(["v1"]);
});

test("another tab's write redraws the map", async () => {
	// Arrange
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("North"));

	// Act
	seed(ADD_EAST, { stamp: "another tab" });
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage(draftKey("gb", "zonal"));
	other.close();

	// Assert
	await waitFor(() => expect(names("buses")).toContain("East"));
	expect(mapDouble.mounts).toBe(1);
});

test("a draft whose rename cannot be read offers Try again, which draws it", async () => {
	// Arrange
	let fail = true;
	server.use(
		http.get(TYPES_URL, () =>
			fail ? unavailable() : HttpResponse.json({ items: PYPSA }),
		),
	);
	seed([RENAME_NORTH]);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	const again = await screen.findByRole("button", { name: "Try again" });

	// Act
	fail = false;
	await userEvent.click(again);

	// Assert
	await waitFor(() => expect(names("buses")).toContain("N2"));
});

test("a rename made mid-visit whose types cannot be read keeps the map, with Retry", async () => {
	// Arrange
	let fail = true;
	server.use(
		http.get(TYPES_URL, () =>
			fail ? unavailable() : HttpResponse.json({ items: PYPSA }),
		),
	);
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("North"));

	// Act
	act(() => {
		writeDraft("gb", "zonal", { baseVersion: "v2", entries: [RENAME_NORTH] });
	});

	// Assert
	const retry = await screen.findByRole("button", {
		name: "Retry the map refresh",
	});
	expect(names("buses")).toContain("North");

	// Act
	fail = false;
	await userEvent.click(retry);

	// Assert
	await waitFor(() => expect(names("buses")).toContain("N2"));
	expect(mapDouble.mounts).toBe(1);
});

// The batch writes v3, whose map answers once `release` is called, and fails to
// while `failing` is set. Once v3 is written, the network's read fails while
// `failingNetwork` is set.
function serveSave() {
	let current = "v2";
	let failing = false;
	let failingNetwork = false;
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const saved = networkMap({
		buses: [
			{ name: "North", x: 10, y: 54 },
			{ name: "Capital", x: 11, y: 51 },
			{ name: "South", x: 11.5, y: 48 },
			{ name: "East", x: 14, y: 52 },
		],
	});
	server.use(
		getGetNetworkMockHandler(({ params }) => {
			if (failingNetwork && current === "v3") throw unavailable();
			return getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
				timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
			});
		}),
		...mapHandlers(async ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			mapReads.push(version);
			if (version !== "v3") return { ...MAP, version_id: version ?? "v2" };
			await held;
			if (failing) throw unavailable();
			return { ...saved, version_id: "v3" };
		}),
		getEditComponentsWithJsonMockHandler(() => {
			current = "v3";
			return { version_id: "v3", components: [], warnings: [], removed: [] };
		}),
		getEditComponentsWithFormDataMockHandler(() => {
			current = "v3";
			return { version_id: "v3", components: [], warnings: [], removed: [] };
		}),
	);
	return {
		release,
		failReads: (fail: boolean) => {
			failing = fail;
		},
		failNetworkReads: (fail: boolean) => {
			failingNetwork = fail;
		},
	};
}

async function saveVersion() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
}

test("Save keeps the draft drawn until the saved version's map is", async () => {
	// Arrange
	seed(ADD_EAST);
	const { release } = serveSave();
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("East"));
	const drawings: string[][] = [];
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

	// Act
	await saveVersion();
	await waitFor(() => expect(mapReads).toContain("v3"));
	await act(async () => delay(50));
	release();

	// Assert
	await waitFor(() => expect(names("branches")).not.toContain("n-e"));
	expect(drawings.length).toBeGreaterThan(0);
	expect(drawings.filter((each) => !each.includes("East"))).toEqual([]);
	expect(mapDouble.mounts).toBe(1);
});

test("while Save lands, the Split table, its count and the inspector keep the draft the map draws", async () => {
	// Arrange
	seed(ADD_EAST);
	serveSave();
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Split" }));
	await row("Buses", /^East/);

	// Act
	await saveVersion();
	await waitFor(() => expect(mapReads).toContain("v3"));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await act(async () => delay(50));

	// Assert
	expect(names("buses")).toContain("East");
	expect(tab(/^Buses/)).toHaveTextContent("Buses4");
	const east = await row("Buses", /^East/);
	expect(screen.queryByRole("button", { name: "Add a row" })).toBeNull();

	// Act
	click("buses", named("buses", "East"));

	// Assert
	await waitFor(() => expect(east).toHaveAttribute("aria-selected", "true"));

	// Act
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: within(east).getAllByRole("gridcell")[0] as HTMLElement,
	});
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Open in inspector",
		}),
	);

	// Assert
	const panel = await screen.findByRole("complementary", { name: "East" });
	expect(
		await within(panel).findByText("Added in the draft; edit it in Components"),
	).toBeVisible();
});

test("a failed read of the saved version's map keeps the draft drawn with Retry, which draws the saved version", async () => {
	// Arrange
	seed(ADD_EAST);
	const { release, failReads } = serveSave();
	release();
	failReads(true);
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("East"));

	// Act
	await saveVersion();

	// Assert
	const retry = await screen.findByRole("button", {
		name: "Retry the map refresh",
	});
	expect(names("branches")).toContain("n-e");

	// Act
	failReads(false);
	await userEvent.click(retry);

	// Assert
	await waitFor(() => expect(names("branches")).not.toContain("n-e"));
	expect(names("buses")).toContain("East");
	expect(mapDouble.mounts).toBe(1);
});

test("a failed read of the network after Save still draws the saved version", async () => {
	// Arrange
	seed(ADD_EAST);
	const { release, failNetworkReads } = serveSave();
	release();
	failNetworkReads(true);
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("East"));

	// Act
	await saveVersion();

	// Assert
	await waitFor(() => expect(names("branches")).not.toContain("n-e"));
	expect(names("buses")).toContain("East");
	expect(mapReads).toContain("v3");
});

test("clearing the only plotted bus's coordinates keeps the canvas, and clearing the draft redraws it without refitting", async () => {
	// Arrange
	server.use(
		...mapHandlers(({ request }) => ({
			...networkMap({
				buses: [
					{ name: "North", x: 10, y: 54 },
					{ name: "Capital", x: null, y: null },
				],
			}),
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
	);
	await openMap();
	await waitFor(() => expect(names("buses")).toEqual(["North"]));
	mapDouble.ref.fitBounds.mockClear();

	// Act
	act(() => {
		writeDraft("gb", "zonal", {
			baseVersion: "v2",
			entries: [
				{
					op: "update",
					type: "buses",
					name: "North",
					patch: { x: null, y: null },
					before: { x: 10, y: 54 },
				},
			],
		});
	});

	// Assert
	await waitFor(() => expect(names("buses")).toEqual([]));
	expect(screen.getByTestId("map")).toBeInTheDocument();

	// Act
	act(() => {
		writeDraft("gb", "zonal", undefined);
	});

	// Assert
	await waitFor(() => expect(names("buses")).toEqual(["North"]));
	expect(mapDouble.mounts).toBe(1);
	expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
});

test("a cleared draft draws the saved map at once", async () => {
	// Arrange
	seed(ADD_EAST);
	await openMap();
	await waitFor(() => expect(names("buses")).toContain("East"));

	// Act
	act(() => {
		writeDraft("gb", "zonal", undefined);
	});

	// Assert
	await waitFor(() => expect(names("buses")).not.toContain("East"));
	expect(mapDouble.mounts).toBe(1);
});

describe("selection", () => {
	test("a bus the draft adds selects by its draft name and opens view only", async () => {
		// Arrange
		seed(ADD_EAST);
		const { router } = await openMap();
		await waitFor(() => expect(names("buses")).toContain("East"));

		// Act
		click("buses", named("buses", "East"));

		// Assert
		expect(router.state.location.search).toEqual({ selected: "buses/East" });
		const panel = await screen.findByRole("complementary", { name: "East" });
		expect(
			await within(panel).findByText(
				"Added in the draft; edit it in Components",
			),
		).toBeVisible();
	});

	test("a bus the draft renames selects by its saved name", async () => {
		// Arrange
		seed([RENAME_NORTH]);
		const { router } = await openMap();
		await waitFor(() => expect(names("buses")).toContain("N2"));

		// Act
		click("buses", named("buses", "N2"));

		// Assert
		expect(router.state.location.search).toEqual({ selected: "buses/North" });
		expect(
			await screen.findByRole("complementary", { name: "Edit N2" }),
		).toBeVisible();
		expect(named("buses", "N2")?.properties.selected).toBe(true);
	});

	test("a link to a renamed bus's saved name draws its new name selected", async () => {
		// Arrange
		seed([RENAME_NORTH]);

		// Act
		await openMap(`${NETWORK}/map?selected=buses/North`);

		// Assert
		await waitFor(() =>
			expect(named("buses", "N2")?.properties.selected).toBe(true),
		);
		expect(named("buses", "Capital")?.properties.selected).toBe(false);
	});
});

test("a renamed bus's new name as a key selects nothing, as the inspector finds nothing", async () => {
	// Arrange
	seed([RENAME_NORTH]);

	// Act
	await openMap(`${NETWORK}/map?selected=buses/N2`);
	act(() => fireMapEvent("onLoad", {}));

	// Assert
	const panel = await screen.findByRole("complementary", { name: "N2" });
	expect(await within(panel).findByText("Component not found")).toBeVisible();
	expect(named("buses", "N2")?.properties.selected).toBe(false);
	expect(features("buses").filter((each) => each.properties.selected)).toEqual(
		[],
	);
});

test("while Save lands, the inspector keeps the draft's series", async () => {
	// Arrange
	seed(
		[
			...ADD_EAST,
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { bus: "East", p_nom: 5 },
			},
		],
		{ values: { generators: { p_nom: { G9: new Float64Array([1, 2]) } } } },
	);
	const { release } = serveSave();
	await openMap(`${NETWORK}/map?selected=generators/G9`);
	act(() => fireMapEvent("onLoad", {}));
	const panel = within(
		await screen.findByRole("complementary", { name: "G9" }),
	);
	const badge = async () =>
		(await panel.findByText("p_nom")).closest("div")?.parentElement;
	await waitFor(async () =>
		expect(await badge()).toHaveTextContent("Time series"),
	);

	// Act
	await saveVersion();
	await waitFor(() => expect(mapReads).toContain("v3"));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await act(async () => delay(50));

	// Assert
	expect(names("buses")).toContain("East");
	expect(await badge()).toHaveTextContent("Time series");
	release();
});

test("Discard of the draft that gave the only coordinates keeps the canvas and its camera", async () => {
	// Arrange
	server.use(
		...mapHandlers(({ request }) => ({
			...networkMap({
				buses: [
					{ name: "North", x: null, y: null },
					{ name: "Capital", x: null, y: null },
				],
			}),
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
	);
	seed([
		{
			op: "update",
			type: "buses",
			name: "North",
			patch: { x: 10, y: 54 },
			before: { x: null, y: null },
		},
	]);
	await openMap();
	await waitFor(() => expect(names("buses")).toEqual(["North"]));
	mapDouble.ref.fitBounds.mockClear();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() => expect(names("buses")).toEqual([]));
	expect(screen.getByTestId("map")).toBeInTheDocument();
	expect(mapDouble.mounts).toBe(1);
	expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
});

// A stale draft creates G9 at South; the server has since saved a G9 at North.
function arrangeG9Clash() {
	serveNetwork({
		fields: FIELDS,
		rows: {
			...ROWS,
			generators: [
				...(ROWS.generators ?? []),
				{ component_type: "Generator", name: "G9", bus: "North", p_nom: 5 },
			],
		},
	});
	server.use(
		...mapHandlers(({ request }) => ({
			...networkMap({
				buses: [
					{ name: "North", x: 10, y: 54 },
					{ name: "Capital", x: 11, y: 51 },
					{ name: "South", x: 11.5, y: 48 },
				],
				generators: [
					{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 },
					{ name: "G9", bus: "North", p_nom: 5 },
				],
			}),
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
	);
	seed(
		[
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { bus: "South", p_nom: 50 },
			},
		],
		{ baseVersion: "v1" },
	);
}

describe("the Split table", () => {
	test("a line the draft leaves with one plotted end neither flies nor names a button", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "buses",
				name: "Capital",
				patch: { x: null, y: null },
				before: { x: 11, y: 51 },
			},
		]);
		await openMap();
		await waitFor(() => expect(names("branches")).not.toContain("n-c"));
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(tab(/^Lines/));
		const line = await row("Lines", /^n-c/);
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(within(line).getByText("n-c"));

		// Assert
		expect(within(line).queryByRole("button", { name: "n-c" })).toBeNull();
		expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
	});

	test("a line a stale draft deletes is struck, does not fly and is left out under a bus filter, though the saved map draws it", async () => {
		// Arrange
		seed(
			[
				{
					op: "delete",
					type: "lines",
					name: "c-s",
					cascade: false,
					referrers: [],
				},
			],
			{ baseVersion: "v1" },
		);
		await openMap();
		await screen.findByRole("region", { name: "Draft behind" });
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(tab(/^Lines/));
		const struck = await row("Lines", /^c-s/);
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(within(struck).getByText("c-s"));

		// Assert
		expect(names("branches")).toContain("c-s");
		expect(within(struck).getByText("c-s")).toHaveClass("line-through");
		expect(within(struck).queryByRole("button", { name: "c-s" })).toBeNull();
		expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
		expect(tab(/^Lines/)).toHaveTextContent("Lines2");

		// Act
		rightClick("buses", named("buses", "Capital"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);
		await userEvent.click(tab(/^Lines/));

		// Assert
		await row("Lines", /^n-c/);
		expect(
			within(screen.getByRole("grid", { name: "Lines" })).queryByText("c-s"),
		).toBeNull();
		expect(tab(/^Lines/)).toHaveTextContent("Lines1");
	});

	test("a saved line the draft deletes neither flies nor names a button", async () => {
		// Arrange
		seed([
			{
				op: "delete",
				type: "lines",
				name: "c-s",
				cascade: false,
				referrers: [],
			},
		]);
		await openMap();
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(tab(/^Lines/));
		const struck = await row("Lines", /^c-s/);
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(within(struck).getByText("c-s"));

		// Assert
		expect(within(struck).queryByRole("button", { name: "c-s" })).toBeNull();
		expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
		expect(tab(/^Lines/)).toHaveTextContent("Lines1");
	});

	test("a generator a stale draft adds is not a button, not counted, and not under a bus filter", async () => {
		// Arrange
		seed(
			[
				{
					op: "create",
					type: "generators",
					name: "G9",
					body: { bus: "North", p_nom: 50 },
				},
			],
			{ baseVersion: "v1" },
		);
		await openMap();
		await screen.findByRole("region", { name: "Draft behind" });
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(tab(/^Generators/));

		// Act
		const added = await row("Generators", /^G9/);

		// Assert
		expect(within(added).queryByRole("button", { name: "G9" })).toBeNull();
		expect(tab(/^Generators/)).toHaveTextContent("Generators1");

		// Act
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);
		await userEvent.click(tab(/^Generators/));

		// Assert
		await row("Generators", /^wind/);
		expect(
			within(screen.getByRole("grid", { name: "Generators" })).queryByText(
				"G9",
			),
		).toBeNull();
	});

	test("a stale draft's create sharing a saved name is neither listed under the filter nor a button", async () => {
		// Arrange
		arrangeG9Clash();
		await openMap();
		await screen.findByRole("region", { name: "Draft behind" });
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);

		// Act
		await userEvent.click(tab(/^Generators/));

		// Assert
		const grid = await screen.findByRole("grid", { name: "Generators" });
		await within(grid).findByRole("button", { name: "G9" });
		expect(within(grid).getAllByText("G9")).toHaveLength(1);
		expect(within(grid).queryByText("Added in your draft")).toBeNull();
		expect(tab(/^Generators/)).toHaveTextContent("Generators2");
	});

	test("the inspector on a stale draft's create sharing a saved name shows the create", async () => {
		// Arrange
		arrangeG9Clash();

		// Act
		await openMap(`${NETWORK}/map?selected=generators/G9`);
		act(() => fireMapEvent("onLoad", {}));

		// Assert
		const panel = within(
			await screen.findByRole("complementary", { name: "G9" }),
		);
		expect(await panel.findByDisplayValue("50")).toBeVisible();
		expect(panel.queryByDisplayValue("5")).toBeNull();
	});

	test("a bus the draft adds without coordinates is counted but does not fly", async () => {
		// Arrange
		seed([{ op: "create", type: "buses", name: "Floating", body: {} }]);
		await openMap();
		await userEvent.click(screen.getByRole("button", { name: "Split" }));

		// Act
		const floating = await row("Buses", /^Floating/);

		// Assert
		expect(
			within(floating).queryByRole("button", { name: "Floating" }),
		).toBeNull();
		expect(tab(/^Buses/)).toHaveTextContent("Buses4");
		expect(
			within(await row("Buses", /^Capital/)).getByRole("button", {
				name: "Capital",
			}),
		).toBeInTheDocument();
	});

	test("a bus created under the name another bus is renamed from is counted", async () => {
		// Arrange
		seed([
			RENAME_NORTH,
			{ op: "create", type: "buses", name: "North", body: { x: 12, y: 50 } },
		]);

		// Act
		await openMap();
		await waitFor(() => expect(names("buses")).toContain("N2"));

		// Assert
		expect(tab(/^Buses/)).toHaveTextContent("Buses4");
	});
});

describe("under a bus filter", () => {
	const ENTRIES: DraftEntry[] = [
		{
			op: "create",
			type: "lines",
			name: "n-s",
			body: { bus0: "North", bus1: "South", s_nom: 100 },
		},
		{
			op: "update",
			type: "lines",
			name: "n-c",
			patch: { name: "n-c2" },
			before: { name: "n-c" },
		},
	];

	async function filterNorth() {
		seed(ENTRIES);
		const rendered = await openMap();
		await waitFor(() => expect(names("branches")).toContain("n-c2"));
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);
		await userEvent.click(tab(/^Lines/));
		return rendered;
	}

	test("an added line and a renamed line are counted and listed", async () => {
		// Act
		await filterNorth();

		// Assert
		expect(tab(/^Lines/)).toHaveTextContent("Lines2");
		expect(await row("Lines", /^n-s/)).toBeInTheDocument();
		expect(await row("Lines", /^n-c2/)).toBeInTheDocument();
		expect(
			within(screen.getByRole("grid", { name: "Lines" })).queryByText("c-s"),
		).toBeNull();
	});

	test("an added line's name flies the map and selects it by its draft name", async () => {
		// Arrange
		const { router } = await filterNorth();
		const added = await row("Lines", /^n-s/);
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(within(added).getByRole("button", { name: "n-s" }));

		// Assert
		expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
			[
				[10, 48],
				[11.5, 54],
			],
			expect.anything(),
		);
		expect(router.state.location.search).toEqual({ selected: "lines/n-s" });
		expect(added).toHaveAttribute("aria-selected", "true");
		expect(screen.getAllByText("North bus").length).toBeGreaterThan(0);
	});

	test("a renamed line's name flies the map and selects it by its saved name", async () => {
		// Arrange
		const { router } = await filterNorth();
		const renamed = await row("Lines", /^n-c2/);
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(
			within(renamed).getByRole("button", { name: "n-c2" }),
		);

		// Assert
		expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
			[
				[10, 51],
				[11, 54],
			],
			expect.anything(),
		);
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
		expect(renamed).toHaveAttribute("aria-selected", "true");
	});

	test("a map click on an added line keeps the filter and highlights its row", async () => {
		// Arrange
		const { router } = await filterNorth();

		// Act
		click("branch-lines", named("branches", "n-s"));

		// Assert
		expect(router.state.location.search).toEqual({ selected: "lines/n-s" });
		expect(await row("Lines", /^n-s/)).toHaveAttribute("aria-selected", "true");
		expect(screen.getAllByText("North bus").length).toBeGreaterThan(0);
	});

	test("a filter on a bus the draft then renames follows it", async () => {
		// Arrange
		await filterNorth();

		// Act
		act(() => {
			writeDraft("gb", "zonal", {
				baseVersion: "v2",
				// A rename rewrites the names of it in the draft's other entries.
				entries: [
					{
						op: "create",
						type: "lines",
						name: "n-s",
						body: { bus0: "N2", bus1: "South", s_nom: 100 },
					},
					...ENTRIES.slice(1),
					RENAME_NORTH,
				],
			});
		});

		// Assert
		await waitFor(() => expect(names("buses")).toContain("N2"));
		expect(screen.getAllByText("N2 bus").length).toBeGreaterThan(0);
		expect(tab(/^Lines/)).toHaveTextContent("Lines2");
	});
});

describe("marks and ghosts", () => {
	const remove = (
		type: string,
		name: string,
		referrers: { type: string; name: string }[] = [],
	): DraftEntry => ({
		op: "delete",
		type,
		name,
		cascade: referrers.length > 0,
		referrers,
	});

	const MOVE_CAPITAL: DraftEntry = {
		op: "update",
		type: "buses",
		name: "Capital",
		patch: { x: 12 },
		before: { x: 11 },
	};

	const ghosts = (kind: "buses" | "branches" | "markers") =>
		features(`ghost-${kind}`);

	const ghostNames = (kind: "buses" | "branches" | "markers") =>
		ghosts(kind).map((each) => String(each.properties.name));

	const marked = (id: string) =>
		features(id)
			.filter((each) => each.properties.marked === true)
			.map((each) => String(each.properties.name ?? each.properties.bus));

	const LIGHT = {
		draft: "rgb(161 118 13)",
		selected: "#3568d6",
		foreground: "#1c1917",
	};

	// The ink is read from the stylesheet when the canvas mounts.
	function themed() {
		const sheet = document.createElement("style");
		sheet.textContent = readFileSync(
			resolve(import.meta.dirname, "../../styles.css"),
			"utf8",
		);
		document.head.append(sheet);
		onTestFinished(() => sheet.remove());
	}

	const style = (id: string) =>
		mapDouble.layers.get(id) as {
			layout: Record<string, unknown>;
			paint: Record<string, unknown>;
			filter?: unknown;
		};

	function evaluate(value: unknown, properties: Record<string, unknown>) {
		const parsed = expression.createExpression(value, "test");
		if (parsed.result === "error")
			throw new Error(parsed.value.map((error) => error.message).join("; "));
		return parsed.value.evaluate({ zoom: 8 }, { type: "Point", properties });
	}

	const CHANGE_C_S: DraftEntry = {
		op: "update",
		type: "lines",
		name: "c-s",
		patch: { s_nom: 400 },
		before: { s_nom: 300 },
	};

	const CHANGE_WIND: DraftEntry = {
		op: "update",
		type: "generators",
		name: "wind",
		patch: { p_nom: 150 },
		before: { p_nom: 100 },
	};

	async function draftRows() {
		await userEvent.click(screen.getByRole("button", { name: "Legend" }));
		const legend = within(
			await screen.findByRole("dialog", { name: "Legend" }),
		);
		return legend
			.getAllByRole("listitem")
			.filter(
				(item) =>
					item.closest("section")?.querySelector("h3")?.textContent ===
					"Your draft",
			)
			.map((item) => item.textContent);
	}

	test("added and changed features are marked, with a legend entry", async () => {
		// Arrange
		themed();
		seed([...ADD_EAST, CHANGE_C_S, CHANGE_WIND]);

		// Act
		await openMap();

		// Assert
		await waitFor(() => expect(names("buses")).toContain("East"));
		expect(marked("buses")).toEqual(["East"]);
		expect(marked("branches").sort()).toEqual(["c-s", "n-e"]);
		expect(marked("markers")).toEqual(["North"]);
		const MARKED = { marked: true };
		expect(evaluate(style("branch-lines").paint["line-color"], MARKED)).toBe(
			LIGHT.draft,
		);
		expect(
			evaluate(style("branch-lines").paint["line-color"], { marked: false }),
		).toBe(LIGHT.foreground);
		expect(evaluate(style("link-lines").paint["line-color"], MARKED)).toBe(
			LIGHT.draft,
		);
		expect(evaluate(style("bus-dots").paint["circle-color"], MARKED)).toBe(
			LIGHT.draft,
		);
		expect(evaluate(style("buses").layout["icon-image"], MARKED)).toBe(
			`node|${LIGHT.draft}|fill`,
		);
		expect(
			String(evaluate(style("marker-marks").layout["icon-image"], MARKED)),
		).toMatch(`ring|${LIGHT.draft}|outline|`);
		expect(ghostNames("buses")).toEqual([]);
		expect(await draftRows()).toEqual(["Added or changed"]);
	});

	test("the draft mark is the Split table's, as a colour the map parses, in each theme", async () => {
		// Arrange
		themed();
		seed([CHANGE_C_S]);
		await openMap();
		await waitFor(() => expect(marked("branches")).toEqual(["c-s"]));
		const colour = () =>
			String(
				evaluate(style("branch-lines").paint["line-color"], { marked: true }),
			);
		expect(colour()).toBe(LIGHT.draft);
		expect(Color.parse(colour())).toBeDefined();

		// Act
		onTestFinished(() => document.documentElement.classList.remove("dark"));
		act(() => document.documentElement.classList.add("dark"));

		// Assert
		await waitFor(() => expect(colour()).toBe("rgb(253 148 98)"));
		expect(Color.parse(colour())).toBeDefined();
	});

	test("deleted features draw as ghosts at their saved geometry, with a legend entry", async () => {
		// Arrange
		seed([
			MOVE_CAPITAL,
			remove("lines", "n-c"),
			remove("generators", "wind"),
			remove("buses", "South", [{ type: "lines", name: "c-s" }]),
		]);

		// Act
		await openMap();

		// Assert
		await waitFor(() => expect(ghostNames("buses")).toEqual(["South"]));
		expect(ghosts("buses")[0]?.geometry.coordinates).toEqual([11.5, 48]);
		expect(names("buses")).not.toContain("South");
		expect(ghostNames("branches").sort()).toEqual(["c-s", "n-c"]);
		const line = (name: string) =>
			ghosts("branches").find((each) => each.properties.name === name)?.geometry
				.coordinates;
		expect(line("n-c")).toEqual([
			[11, 51],
			[10, 54],
		]);
		expect(line("c-s")).toEqual([
			[11, 51],
			[11.5, 48],
		]);
		expect(names("branches")).toEqual([]);
		expect(ghosts("markers").map((each) => each.properties.glyph)).toEqual([
			"generator",
		]);
		expect(ghosts("markers")[0]?.geometry.coordinates).toEqual([10, 54]);
		expect(features("markers")).toEqual([]);
		expect(await draftRows()).toEqual(["Added or changed", "Removed"]);
	});

	test("a ghost is drawn in layers the pointer cannot pick", async () => {
		// Arrange
		seed([remove("buses", "South", [{ type: "lines", name: "c-s" }])]);
		const { router } = await openMap();
		await waitFor(() => expect(ghostNames("buses")).toEqual(["South"]));
		const layers = [...mapDouble.layers.entries()]
			.filter(([, layer]) =>
				String((layer as { source?: string }).source).startsWith("ghost-"),
			)
			.map(([id]) => id);

		// Act
		click("ghost-buses", ghosts("buses")[0]);

		// Assert
		expect(layers.length).toBeGreaterThan(0);
		for (const id of layers)
			expect(mapDouble.props?.interactiveLayerIds).not.toContain(id);
		expect(router.state.location.search).toEqual({});
		expect(screen.queryByRole("complementary")).toBeNull();
	});

	test("a bus filter dims every ghost off its bus, and a type's tab dims every ghost but its own type's", async () => {
		// Arrange
		seed([remove("buses", "South", [{ type: "lines", name: "c-s" }])]);
		await openMap();
		await waitFor(() => expect(ghostNames("buses")).toEqual(["South"]));
		expect(ghosts("branches")[0]?.properties.fade).toBe(1);

		// Act
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);

		// Assert
		await waitFor(() =>
			expect(named("buses", "Capital")?.properties.fade).toBeLessThan(1),
		);
		for (const kind of ["buses", "branches"] as const)
			expect(ghosts(kind)[0]?.properties.fade).toBe(
				named("buses", "Capital")?.properties.fade,
			);

		// Act
		await userEvent.click(
			screen.getAllByRole("button", { name: "Clear filter" })[0] as HTMLElement,
		);
		await userEvent.click(tab(/^Lines/));

		// Assert
		await waitFor(() =>
			expect(ghosts("buses")[0]?.properties.fade).toBe(DIM.tab),
		);
		expect(ghosts("branches")[0]?.properties.fade).toBe(1);
	});

	test("the Buses tab dims every ghost but a bus's, and leaves every live bus lit", async () => {
		// Arrange
		seed([
			remove("buses", "South", [{ type: "lines", name: "c-s" }]),
			remove("generators", "wind"),
		]);
		await openMap();
		await waitFor(() => expect(ghostNames("buses")).toEqual(["South"]));

		// Act
		await userEvent.click(tab(/^Buses/));

		// Assert
		await waitFor(() =>
			expect(ghosts("branches")[0]?.properties.fade).toBe(DIM.tab),
		);
		expect(ghosts("markers")[0]?.properties.fade).toBe(DIM.tab);
		expect(ghosts("buses")[0]?.properties.fade).toBe(1);
		expect(features("buses").map((each) => each.properties.fade)).toEqual([
			1, 1,
		]);
	});

	async function hide(...kinds: string[]) {
		await userEvent.click(
			await screen.findByRole("button", { name: "Show on map" }),
		);
		const popover = within(
			await screen.findByRole("dialog", { name: "Show on the map" }),
		);
		for (const kind of kinds)
			await userEvent.click(popover.getByRole("checkbox", { name: kind }));
		await userEvent.keyboard("{Escape}");
	}

	test("hiding lines hides their marks and ghosts, and the legend names neither", async () => {
		// Arrange
		seed([CHANGE_C_S, remove("lines", "n-c")]);
		await openMap();
		await waitFor(() => expect(ghostNames("branches")).toEqual(["n-c"]));

		// Act
		await hide("Lines");

		// Assert
		await waitFor(() => expect(ghosts("branches")).toEqual([]));
		expect(names("branches")).toEqual([]);
		expect(await draftRows()).toEqual([]);
	});

	test("hiding buses and generators hides their ghosts", async () => {
		// Arrange
		seed([
			remove("buses", "South", [{ type: "lines", name: "c-s" }]),
			remove("generators", "wind"),
		]);
		await openMap();
		await waitFor(() => expect(ghostNames("buses")).toEqual(["South"]));
		expect(ghosts("markers")).toHaveLength(1);

		// Act
		await hide("Buses", "Generators");

		// Assert
		await waitFor(() => expect(ghosts("buses")).toEqual([]));
		expect(ghosts("markers")).toEqual([]);
		expect(ghostNames("branches")).toEqual(["c-s"]);
	});

	test("a ghost marker draws only where its saved spot would draw in full, and a ghost bus at every zoom", async () => {
		// Arrange
		server.use(
			...mapHandlers(({ request }) => ({
				...networkMap({
					buses: [
						{ name: "North", x: 10, y: 54 },
						{ name: "Near", x: 10.01, y: 54 },
						{ name: "Gone", x: 10, y: 54.01 },
					],
					generators: [
						{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 },
						{ name: "sun", bus: "Gone", carrier: "solar", p_nom: 50 },
					],
				}),
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		seed([
			remove("generators", "wind"),
			remove("buses", "Gone", [{ type: "generators", name: "sun" }]),
		]);
		const zoom = (to: number) =>
			act(() => fireMapEvent("onZoom", { viewState: { zoom: to } }));
		await openMap();
		await waitFor(() => expect(ghostNames("buses")).toEqual(["Gone"]));

		for (const [to, drawn] of [
			[8, "bubble"],
			[11, "dot"],
		] as const) {
			// Act
			zoom(to);

			// Assert
			await waitFor(() =>
				expect(
					drawn === "bubble"
						? features("bubbles").length
						: features("buses").filter((each) => !each.properties.full).length,
				).toBeGreaterThan(0),
			);
			expect(ghosts("markers")).toEqual([]);
			expect(ghostNames("buses")).toEqual(["Gone"]);
		}

		// Act
		zoom(14);

		// Assert
		await waitFor(() => expect(ghosts("markers")).toHaveLength(2));
		expect(ghostNames("buses")).toEqual(["Gone"]);
	});

	test("ghost markers of deleted buses near each other draw only where the saved map drew their spots in full", async () => {
		// Arrange
		server.use(
			...mapHandlers(({ request }) => ({
				...networkMap({
					buses: [
						{ name: "North", x: 4, y: 54 },
						{ name: "Gone", x: 10, y: 54 },
						{ name: "Went", x: 10.01, y: 54 },
					],
					generators: [
						{ name: "wind", bus: "Gone", carrier: "wind", p_nom: 100 },
						{ name: "sun", bus: "Went", carrier: "solar", p_nom: 50 },
					],
				}),
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		seed([
			remove("buses", "Gone", [{ type: "generators", name: "wind" }]),
			remove("buses", "Went", [{ type: "generators", name: "sun" }]),
		]);
		const zoom = (to: number) =>
			act(() => fireMapEvent("onZoom", { viewState: { zoom: to } }));
		await openMap();
		await waitFor(() => expect(ghostNames("buses")).toEqual(["Gone", "Went"]));

		for (const to of [8, 11]) {
			// Act
			zoom(to);
			await act(async () => delay(20));

			// Assert
			expect(ghosts("markers")).toEqual([]);
			expect(ghostNames("buses")).toEqual(["Gone", "Went"]);
		}

		// Act
		zoom(14);

		// Assert
		await waitFor(() => expect(ghosts("markers")).toHaveLength(2));
	});

	test("a ghost bus at a bus left at its place is outlined a ring wider than it", async () => {
		// Arrange
		server.use(
			...mapHandlers(({ request }) => ({
				...networkMap({
					buses: [
						{ name: "North", x: 10, y: 54 },
						{ name: "North battery", x: 10, y: 54 },
						{ name: "Capital", x: 11, y: 51 },
					],
				}),
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		seed([remove("buses", "North battery")]);

		// Act
		await openMap();

		// Assert
		await waitFor(() => expect(ghostNames("buses")).toEqual(["North battery"]));
		const live = named("buses", "North");
		const ghost = ghosts("buses")[0];
		expect(ghost?.geometry.coordinates).toEqual(live?.geometry.coordinates);
		const size = (id: string, properties: Record<string, unknown>) =>
			Number(evaluate(style(id).layout["icon-size"], properties));
		expect(size("ghost-buses", ghost?.properties ?? {})).toBeGreaterThan(
			size("buses", live?.properties ?? {}),
		);
	});

	test("a deleted generator leaves its marker's group, which selects the one left", async () => {
		// Arrange
		server.use(
			...mapHandlers(({ request }) => ({
				...networkMap({
					buses: [{ name: "North", x: 10, y: 54 }],
					generators: [
						{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 },
						{ name: "gust", bus: "North", carrier: "wind", p_nom: 500 },
					],
				}),
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		seed([remove("generators", "gust")]);
		const { router } = await openMap();
		await waitFor(() => expect(ghosts("markers")).toHaveLength(1));

		// Act
		click("markers", features("markers")[0]);

		// Assert
		expect(features("markers")).toHaveLength(1);
		expect(router.state.location.search).toEqual({
			selected: "generators/wind",
		});
		const live = features("markers")[0]?.properties ?? {};
		const ghost = ghosts("markers")[0]?.properties ?? {};
		const size = (id: string, properties: Record<string, unknown>) =>
			Number(evaluate(style(id).layout["icon-size"], properties));
		const centre = (id: string, properties: Record<string, unknown>) =>
			(evaluate(style(id).layout["icon-offset"], properties) as number[]).map(
				(each) => each * size(id, properties),
			);
		expect(size("ghost-markers", ghost)).toBeGreaterThan(size("markers", live));
		const [gx = 0, gy = 0] = centre("ghost-markers", ghost);
		const [lx = 0, ly = 0] = centre("markers", live);
		expect(gx).toBeCloseTo(lx);
		expect(gy).toBeCloseTo(ly);
	});

	test("a ghost line keeps the side its saved line drew on, in a reversed parallel pair", async () => {
		// Arrange
		server.use(
			...mapHandlers(({ request }) => ({
				...networkMap({
					buses: [
						{ name: "Alpha", x: 10, y: 54 },
						{ name: "Zulu", x: 11, y: 51 },
					],
					lines: [
						{ name: "l1", bus0: "Zulu", bus1: "Alpha", s_nom: 100 },
						{ name: "l2", bus0: "Zulu", bus1: "Alpha", s_nom: 100 },
					],
				}),
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		await openMap();
		await waitFor(() => expect(names("branches")).toContain("l1"));
		const saved = named("branches", "l1");

		// Act
		act(() => {
			writeDraft("gb", "zonal", {
				baseVersion: "v2",
				entries: [remove("lines", "l1")],
			});
		});

		// Assert
		await waitFor(() => expect(ghostNames("branches")).toEqual(["l1"]));
		expect(saved?.properties.offsetInPixels).not.toBe(0);
		expect(ghosts("branches")[0]?.geometry.coordinates).toEqual(
			saved?.geometry.coordinates,
		);
		expect(ghosts("branches")[0]?.properties.offsetInPixels).toBe(
			saved?.properties.offsetInPixels,
		);
	});

	test("selecting a changed line or marker keeps its draft mark", async () => {
		// Arrange
		themed();
		seed([CHANGE_C_S, CHANGE_WIND]);
		await openMap();
		await waitFor(() => expect(marked("branches")).toEqual(["c-s"]));

		// Act
		click("branch-hits", named("branches", "c-s"));

		// Assert
		await waitFor(() =>
			expect(named("branches", "c-s")?.properties.selected).toBe(true),
		);
		const line = named("branches", "c-s")?.properties ?? {};
		expect(line.marked).toBe(true);
		expect(evaluate(style("branch-selection").paint["line-color"], line)).toBe(
			LIGHT.draft,
		);
		expect(
			Number(evaluate(style("branch-selection").paint["line-opacity"], line)),
		).toBeGreaterThan(0);
		const link = { selected: true, marked: true, fade: 1 };
		expect(evaluate(style("link-selection").paint["line-color"], link)).toBe(
			LIGHT.draft,
		);

		// Act
		click("markers", features("markers")[0]);

		// Assert
		await waitFor(() =>
			expect(features("markers")[0]?.properties.selected).toBe(true),
		);
		const marker = features("markers")[0]?.properties ?? {};
		expect(marker.marked).toBe(true);
		expect(evaluate(style("marker-ring").layout["icon-image"], marker)).toBe(
			`ring|${LIGHT.selected}|outline|${LIGHT.draft}`,
		);
	});

	test("a kept marker's mark draws above the bubbles, as its glyph does", async () => {
		// Arrange
		seed([CHANGE_WIND]);

		// Act
		await openMap();
		await waitFor(() => expect(marked("markers")).toEqual(["North"]));

		// Assert
		const kept = { marked: true, kept: true, selected: false };
		expect(evaluate(style("marker-marks").filter, kept)).toBe(false);
		expect(evaluate(style("marker-marks-kept").filter, kept)).toBe(true);
		const order = [...mapDouble.layers.keys()];
		expect(order.indexOf("marker-marks-kept")).toBeGreaterThan(
			order.indexOf("markers-kept"),
		);
		expect(order.indexOf("marker-marks-kept")).toBeGreaterThan(
			order.indexOf("bubbles"),
		);
	});

	test("an edit drawn nowhere on the canvas names no mark in the legend", async () => {
		// Arrange
		server.use(
			...mapHandlers(({ request }) => ({
				...networkMap({
					buses: [
						{ name: "North", x: 10, y: 54 },
						{ name: "Nowhere", x: null, y: null },
					],
					loads: [{ name: "demand", bus: "Nowhere", p_set: 10 }],
				}),
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		seed([
			{
				op: "update",
				type: "loads",
				name: "demand",
				patch: { p_set: 20 },
				before: { p_set: 10 },
			},
		]);

		// Act
		await openMap();
		await waitFor(() => expect(names("buses")).toEqual(["North"]));

		// Assert
		expect(await draftRows()).toEqual([]);
	});

	test("deleting every bus still draws the canvas, fitted to their ghosts", async () => {
		// Arrange
		seed([
			remove("buses", "North", [
				{ type: "lines", name: "n-c" },
				{ type: "generators", name: "wind" },
			]),
			remove("buses", "Capital", [{ type: "lines", name: "c-s" }]),
			remove("buses", "South"),
		]);

		// Act
		await openMap();

		// Assert
		await waitFor(() =>
			expect(ghostNames("buses")).toEqual(["North", "Capital", "South"]),
		);
		expect(names("buses")).toEqual([]);
		expect(screen.getByTestId("map")).toBeInTheDocument();
		expect(screen.queryByText("This network has no buses")).toBeNull();
		expect(mapDouble.props?.initialViewState?.bounds).toEqual([
			[10, 48],
			[11.5, 54],
		]);
	});

	test("a line the draft adds and a cascade then takes leaves no ghost", async () => {
		// Arrange
		seed([
			...ADD_EAST,
			remove("buses", "North", [
				{ type: "lines", name: "n-c" },
				{ type: "lines", name: "n-e" },
				{ type: "generators", name: "wind" },
			]),
		]);

		// Act
		await openMap();

		// Assert
		await waitFor(() => expect(ghostNames("buses")).toEqual(["North"]));
		expect(ghostNames("branches")).toEqual(["n-c"]);
		expect(names("branches")).toEqual(["c-s"]);
	});

	test("a stale draft draws no marks and no ghosts", async () => {
		// Arrange
		seed([...ADD_EAST, remove("lines", "c-s")], { baseVersion: "v1" });

		// Act
		await openMap();

		// Assert
		await screen.findByRole("region", { name: "Draft behind" });
		expect(names("branches")).toContain("c-s");
		expect(ghostNames("branches")).toEqual([]);
		expect(marked("buses")).toEqual([]);
		expect(marked("branches")).toEqual([]);
	});

	test("Save keeps the marks and ghosts drawn until the saved version's map is loaded", async () => {
		// Arrange
		seed([...ADD_EAST, remove("lines", "c-s")]);
		const { release } = serveSave();
		await openMap();
		await waitFor(() => expect(ghostNames("branches")).toEqual(["c-s"]));

		// Act
		await saveVersion();
		await waitFor(() => expect(mapReads).toContain("v3"));
		await act(async () => delay(50));

		// Assert
		expect(ghostNames("branches")).toEqual(["c-s"]);
		expect(marked("buses")).toEqual(["East"]);

		// Act
		release();

		// Assert
		await waitFor(() => expect(ghostNames("branches")).toEqual([]));
		expect(marked("buses")).toEqual([]);
		expect(mapDouble.mounts).toBe(1);
	});
});
