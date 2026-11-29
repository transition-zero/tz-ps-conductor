import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMapMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { DraftEntry } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	loadDraft,
	writeDraft,
} from "@/features/drafts/store";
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
		getGetNetworkMapMockHandler(({ request }) => {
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
	await act(() => delay(50));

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
	await screen.findByRole("region", { name: "Stale draft" });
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
	await screen.findByRole("region", { name: "Stale draft" });
	expect(names("buses")).toEqual(["North", "Capital", "South"]);
	expect(names("branches")).not.toContain("n-e");
});

test("an earlier version draws no draft", async () => {
	// Arrange
	seed(ADD_EAST);
	await loadDraft("gb", "zonal");

	// Act
	await openMap(`${NETWORK}/versions/v1/map`);
	await act(() => delay(100));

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
// while `failing` is set.
function serveSave() {
	let current = "v2";
	let failing = false;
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
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
				timesteps: ["2030-01-01T00:00", "2030-01-01T01:00"],
			}),
		),
		getGetNetworkMapMockHandler(async ({ request }) => {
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
	await act(() => delay(50));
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
	await act(() => delay(50));

	// Assert
	expect(names("buses")).toContain("East");
	expect(tab(/^Buses/)).toHaveTextContent("Buses4");
	const east = await row("Buses", /^East/);

	// Act
	click("buses", named("buses", "East"));

	// Assert
	await waitFor(() => expect(east).toHaveAttribute("aria-selected", "true"));

	// Act
	within(east).getByRole("button", { name: "East row actions" }).focus();
	await userEvent.keyboard("{Enter}");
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

test("clearing the only plotted bus's coordinates keeps the canvas, and clearing the draft redraws it without refitting", async () => {
	// Arrange
	server.use(
		getGetNetworkMapMockHandler(({ request }) => ({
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
			await screen.findByRole("complementary", { name: "N2" }),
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
	await act(() => delay(50));

	// Assert
	expect(names("buses")).toContain("East");
	expect(await badge()).toHaveTextContent("Time series");
	release();
});

test("Discard of the draft that gave the only coordinates keeps the canvas and its camera", async () => {
	// Arrange
	server.use(
		getGetNetworkMapMockHandler(({ request }) => ({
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
		await screen.findByRole("region", { name: "Stale draft" });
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
		await screen.findByRole("region", { name: "Stale draft" });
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
			getGetNetworkMapMockHandler(({ request }) => ({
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
		await openMap();
		await screen.findByRole("region", { name: "Stale draft" });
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
