import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getGetComponentColumnsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import type { ResourceType } from "maplibre-gl";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
	BASEMAP_FALLBACK,
	BASEMAP_INK,
	BASEMAP_STYLE,
	BUS_PX,
	FIT_MAX_ZOOM,
	GLYPH_PX,
	MAP_FONT_BOLD,
	MAPLIBRE_MIN_ZOOM,
	MAX_ZOOM,
	TOOLTIP_ROOM_PX,
} from "@/features/map/constants";
import { clusterIndex } from "@/features/map/draw-zoom";
import { MapPage } from "@/features/map/map-page";
import type { MapData } from "@/features/map/map-reads";
import { drawNetwork } from "@/features/map/network";
import { useMapLayout } from "@/features/map/use-map-layout";
import { PYPSA } from "@/test/components";
import {
	type DrawnFeature,
	features,
	fireMapEvent,
	mapDouble,
	named,
} from "@/test/maplibre";
import {
	buildColumnsBody,
	mapHandlers,
	NETWORK,
	networkMap,
	openMap,
	serveMap,
	serveNetwork,
} from "@/test/network-map";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	fireEvent,
	renderWithQuery,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const AURELIA = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54 },
		{ name: "Capital", x: 11, y: 51 },
		{ name: "South", x: 11.5, y: 48 },
		{ name: "Unplaced", x: null, y: null },
	],
	lines: [{ name: "n-c", bus0: "North", bus1: "Capital", s_nom: 500 }],
	transformers: [{ name: "t", bus0: "Capital", bus1: "South", s_nom: 300 }],
	links: [
		{
			name: "hvdc",
			bus0: "North",
			bus1: "South",
			bus2: "Capital",
			p_nom: 200,
		},
	],
	generators: [{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 }],
	loads: [{ name: "demand", bus: "Capital", p_set: 50 }],
	storage_units: [{ name: "battery", bus: "South", p_nom: 20 }],
	stores: [{ name: "tank", bus: "South", e_nom: 40 }],
});

beforeEach(() => {
	serveNetwork();
});

function sourceNames(id: string) {
	const { data } = mapDouble.sources.get(id) as unknown as {
		data: {
			features: { properties: { name?: string; bus?: string } }[];
		};
	};
	return data.features.map((f) => f.properties.name ?? f.properties.bus);
}

test("the map draws every plausible bus with its lines, links, transformers and markers", async () => {
	// Arrange
	const requested = serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(await screen.findByTestId("map")).toBeVisible();
	expect(sourceNames("buses")).toEqual(["North", "Capital", "South"]);
	expect(sourceNames("branches")).toEqual(["n-c", "t"]);
	expect(sourceNames("links")).toEqual(["hvdc"]);
	expect(sourceNames("markers")).toEqual([
		"North",
		"Capital",
		"South",
		"South",
	]);
	expect(requested.map((url) => url.searchParams.get("version"))).toEqual([
		"v2",
	]);
});

test("the map reads every type it draws in one request, at the network's version", async () => {
	// Arrange
	const requested = serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	const [url] = requested;
	expect(requested).toHaveLength(1);
	expect(url?.searchParams.getAll("type")).toEqual([
		"buses",
		"lines",
		"transformers",
		"links",
		"generators",
		"loads",
		"storage_units",
		"stores",
		"carriers",
	]);
	expect(url?.searchParams.getAll("attribute")).toContain("buses.v_nom");
	expect(url?.searchParams.getAll("port_family")).toEqual(["links.bus"]);
	expect(url?.searchParams.getAll("aggregate")).toEqual(["mean"]);
	expect(url?.searchParams.get("version")).toBe("v2");
});

test("a load the network holds as a series takes its average demand from the aggregates the read answers", async () => {
	// Arrange
	server.use(
		getGetComponentColumnsMockHandler(({ request }) => ({
			...buildColumnsBody(
				networkMap({
					buses: [{ name: "North", x: 10, y: 54, carrier: "AC", v_nom: 380 }],
					loads: [{ name: "demand", bus: "North", p_set: null }],
				}),
				new URL(request.url),
			),
			aggregates: { mean: { loads: { p_set: { demand: 42.2 } } } },
		})),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover("buses", named("buses", "North"));

	// Assert
	expect(tooltip().getByText("Avg load").nextSibling).toHaveTextContent(
		"42 MW",
	);
});

test("from zoom 7 to 12 a bus and its markers grow up to 1.6 times and the markers fan out to 2.2 times as far, the selection ring growing with the bus", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	const layer = (id: string) =>
		mapDouble.layers.get(id) as {
			layout: Record<string, unknown>;
			paint: Record<string, unknown>;
		};
	expect(layer("buses").layout["icon-size"]).toEqual([
		"interpolate",
		["linear"],
		["zoom"],
		7,
		BUS_PX / GLYPH_PX,
		12,
		(1.6 * BUS_PX) / GLYPH_PX,
	]);
	expect(layer("markers").layout["icon-size"]).toEqual([
		"interpolate",
		["linear"],
		["zoom"],
		7,
		["*", 1 / 20, ["get", "size"]],
		12,
		["*", 1.6 / 20, ["get", "size"]],
	]);
	expect(layer("markers").layout["icon-offset"]).toEqual([
		"interpolate",
		["linear"],
		["zoom"],
		7,
		[
			"semiliteral",
			[
				["*", 1, ["number", ["get", "offsetXInIconUnits"]]],
				["*", 1, ["number", ["get", "offsetYInIconUnits"]]],
			],
		],
		12,
		[
			"semiliteral",
			[
				["*", 2.2 / 1.6, ["number", ["get", "offsetXInIconUnits"]]],
				["*", 2.2 / 1.6, ["number", ["get", "offsetYInIconUnits"]]],
			],
		],
	]);
	const full = (radius: unknown) =>
		Number(((radius as unknown[])[2] as number).toFixed(1));
	const ring = layer("bus-selection").paint["circle-radius"] as unknown[];
	expect(ring.slice(3).filter((_, i) => i % 2 === 0)).toEqual([6, 7, 8, 12]);
	expect(
		ring
			.slice(4)
			.filter((_, i) => i % 2 === 0)
			.map(full),
	).toEqual([17.5, 17.5, 19.2, 26.2]);
});

test("an earlier version's framework is read at that version", async () => {
	// Arrange: the network read answers the version it is asked for, so the Map tab must
	// ask for the one it draws. The current version's framework draws no map.
	const requested: (string | null)[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			requested.push(version);
			return HttpResponse.json({
				...getGetNetworkResponseMock(),
				name: "aurelia",
				framework: version === null ? "calliope" : "pypsa",
				version_id: version ?? "v9",
			});
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1/map` });

	// Assert
	await waitFor(() => expect(requested).toContain("v1"));
});

test("an earlier version's map is read at that version", async () => {
	// Arrange
	const requested = serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1/map` });

	// Assert
	expect(await screen.findByTestId("map")).toBeVisible();
	expect(requested.map((url) => url.searchParams.get("version"))).toEqual([
		"v1",
	]);
});

test("the map opens on the light basemap fitted to the network, no closer than zoom 8, and zooms no closer than 14", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
	expect(mapDouble.props?.maxZoom).toBe(MAX_ZOOM);
	expect(MAX_ZOOM).toBe(14);
	expect(mapDouble.props?.initialViewState?.bounds).toEqual([
		[10, 48],
		[11.5, 54],
	]);
	expect(mapDouble.props?.initialViewState?.fitBoundsOptions?.maxZoom).toBe(
		FIT_MAX_ZOOM,
	);
	expect(FIT_MAX_ZOOM).toBe(8);
});

test("the map stops the zoom out where one world fills the pane", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const pane = await screen.findByTestId("map");
	Object.defineProperty(pane, "clientWidth", {
		value: 2048,
		configurable: true,
	});
	mapDouble.camera.zoom = 0;

	// Act
	act(() => {
		fireMapEvent("onResize", {});
	});

	// Assert
	expect(mapDouble.instance.setMinZoom).toHaveBeenLastCalledWith(2);
	expect(mapDouble.camera.zoom).toBe(2);
	expect(mapDouble.props?.renderWorldCopies).not.toBe(false);
});

test("a narrower pane lets the user zoom out one level further", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const pane = await screen.findByTestId("map");
	const resizePaneTo = (width: number) => {
		Object.defineProperty(pane, "clientWidth", {
			value: width,
			configurable: true,
		});
		act(() => {
			fireMapEvent("onResize", {});
		});
	};
	resizePaneTo(2048);

	// Act
	resizePaneTo(1024);

	// Assert
	expect(mapDouble.instance.setMinZoom).toHaveBeenLastCalledWith(1);
});

test("the map caps the zoom out as soon as it attaches", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(2048);
	serveMap(AURELIA);
	mapDouble.camera.zoom = 0;

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(mapDouble.instance.setMinZoom).toHaveBeenCalledWith(2);
	expect(mapDouble.camera.zoom).toBe(2);
});

test("a pane of no width caps the zoom out at the lowest zoom MapLibre takes", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(mapDouble.instance.setMinZoom).toHaveBeenCalledWith(MAPLIBRE_MIN_ZOOM);
});

test("in dark mode the map opens on the dark basemap", async () => {
	// Arrange
	localStorage.setItem("vite-ui-theme", "dark");
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.dark);
});

test("the basemap is quietened in the current theme's colours as it loads", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const style = {
		version: 8 as const,
		sources: {},
		layers: [{ id: "background", type: "background" as const }],
	};
	const transform = mapDouble.props?.transformStyle;

	// Act
	const light = transform?.(undefined, style);
	act(() => document.documentElement.classList.add("dark"));
	const dark = transform?.(undefined, style);

	// Assert
	expect(light?.layers[0]?.paint).toEqual({
		"background-color": BASEMAP_INK.light.land,
	});
	expect(dark?.layers[0]?.paint).toEqual({
		"background-color": BASEMAP_INK.dark.land,
	});
});

test("Zoom in, Zoom out and Fit to network move the map, Fit stopping at zoom 8", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Zoom in" }));
	await userEvent.click(screen.getByRole("button", { name: "Zoom out" }));
	await userEvent.click(screen.getByRole("button", { name: "Fit to network" }));

	// Assert
	expect(mapDouble.ref.zoomIn).toHaveBeenCalledOnce();
	expect(mapDouble.ref.zoomOut).toHaveBeenCalledOnce();
	expect(mapDouble.ref.fitBounds).toHaveBeenCalledWith(
		[
			[10, 48],
			[11.5, 54],
		],
		expect.objectContaining({ maxZoom: 8 }),
	);
});

test("buses without coordinates are counted over the map", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(await screen.findByText("1 bus not shown")).toBeVisible();
});

test("several buses without coordinates are counted in the plural", async () => {
	// Arrange
	serveMap(
		networkMap({
			buses: [
				{ name: "a", x: 1, y: 50 },
				{ name: "b", x: 0, y: 0 },
				{ name: "c", x: 500, y: 0 },
			],
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(await screen.findByText("2 buses not shown")).toBeVisible();
});

test("a network without buses draws the map with its table open", async () => {
	// Arrange
	serveMap(networkMap({}));

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(await screen.findByTestId("map")).toBeInTheDocument();
	expect(
		await screen.findByRole("region", { name: "Component table" }),
	).toBeVisible();
	useMapLayout.setState({ split: false });
});

test("a network whose buses all lack coordinates says so instead of drawing a map", async () => {
	// Arrange
	serveMap(networkMap({ buses: [{ name: "a" }, { name: "b", x: 0, y: 0 }] }));

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(
		await screen.findByText("This network's buses have no coordinates"),
	).toBeVisible();
	expect(screen.queryByTestId("map")).toBeNull();
});

test.each([
	["both axes out of range", { x: 508272.65, y: 361092.57 }],
	["x set and y missing", { x: 508272.65, y: null }],
	["y set and x missing", { x: null, y: 361092.57 }],
])(
	"a network whose coordinates are not longitude and latitude (%s) says so instead of drawing a map",
	async (_, coordinates) => {
		// Arrange
		serveMap(
			networkMap({
				buses: [{ name: "a" }, { name: "Z10", ...coordinates }],
			}),
		);

		// Act
		await renderWithRouter({ initialLocation: `${NETWORK}/map` });

		// Assert
		expect(
			await screen.findByText(
				"This network's coordinates are not longitude and latitude",
			),
		).toBeVisible();
		expect(screen.queryByTestId("map")).toBeNull();
	},
);

test("a framework that declares no buses says maps are for PyPSA networks", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler({
			items: PYPSA.filter((type) => type.url_token !== "buses"),
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(
		await screen.findByText("Maps are available for PyPSA networks"),
	).toBeVisible();
	expect(
		screen.getByText("This network's framework describes no buses to draw."),
	).toBeVisible();
});

test("a framework with no buses shows no failure before its component types answer", async () => {
	// Arrange
	let answerTypes = () => {};
	const typesAnswered = new Promise<void>((resolve) => {
		answerTypes = resolve;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await typesAnswered;
			return { items: PYPSA.filter((type) => type.url_token !== "buses") };
		}),
		http.get("*/projects/:project/networks/:name/components\\:columns", () =>
			HttpResponse.json(
				{
					type: "unknown-component-type",
					title: "Unknown component type",
					status: 422,
					detail: "no component type 'buses'",
				},
				{ status: 422 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
	answerTypes();
	expect(
		await screen.findByText("Maps are available for PyPSA networks"),
	).toBeVisible();
});

test("a failed component types read shows the failure instead of staying blank", async () => {
	// Arrange
	server.use(
		http.get("*/frameworks/:framework/component-types", () =>
			HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			),
		),
		http.get("*/projects/:project/networks/:name/components\\:columns", () =>
			HttpResponse.json(
				{
					type: "unknown-component-type",
					title: "Unknown component type",
					status: 422,
					detail: "no component type 'buses'",
				},
				{ status: 422 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Try again" }),
	).toBeVisible();
});

test("a failed component types read shows the failure although the map answers", async () => {
	// Arrange
	server.use(
		http.get("*/frameworks/:framework/component-types", () =>
			HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Try again" }),
	).toBeVisible();
});

test("a failed read offers Try again, which reads the map again", async () => {
	// Arrange
	let failing = true;
	let reads = 0;
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components\\:columns",
			({ request }) => {
				reads += 1;
				return failing
					? HttpResponse.json(
							{ type: "about:blank", title: "Boom", status: 500 },
							{ status: 500 },
						)
					: HttpResponse.json(buildColumnsBody(AURELIA, new URL(request.url)));
			},
		),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const retry = await screen.findByRole("button", { name: "Try again" });
	failing = false;

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await screen.findByTestId("map")).toBeVisible();
	expect(reads).toBe(2);
});

test("a basemap that fails to load leaves the network on the dot grid with Try again", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent("Map tiles didn't load");
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_FALLBACK);
	expect(sourceNames("buses")).toEqual(["North", "Capital", "South"]);
});

test("a device without WebGL2 says it can't draw the map, with no Try again", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const error = Object.assign(new Error("WebGL2 is required"), {
		name: "GPUInitializationError",
	});

	// Act
	act(() => fireMapEvent("onError", { error }));

	// Assert
	expect(screen.getByText("This device can't draw the map")).toBeVisible();
	expect(screen.getByText(/hardware acceleration/)).toBeVisible();
	expect(screen.queryByTestId("map")).toBeNull();
	expect(screen.queryByText("Map tiles didn't load")).toBeNull();
	expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("Try again mounts the basemap again", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	const mounts = mapDouble.mounts;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
	expect(mapDouble.mounts).toBeGreaterThan(mounts);
});

test("a map read slower than the pending delay builds the map once", async () => {
	// Arrange
	server.use(
		...mapHandlers(async () => {
			await delay(450);
			return AURELIA;
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	await act(async () => delay(400));

	// Assert
	expect(mapDouble.mounts).toBe(1);
});

test("a basemap that fails to load on a change of theme falls back with Try again", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));
	onTestFinished(() => document.documentElement.classList.remove("dark"));
	act(() => document.documentElement.classList.add("dark"));
	const error = Object.assign(new Error("style failed"), {
		url: BASEMAP_STYLE.dark,
	});

	// Act
	act(() => fireMapEvent("onError", { error }));

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent("Map tiles didn't load");
	expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a basemap tile that fails after load shows Try again and keeps the basemap", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));
	const mounts = mapDouble.mounts;
	const error = Object.assign(new Error("Failed to fetch"), {
		url: "https://tiles.openfreemap.org/planet/20251119/10/544/335.pbf",
	});

	// Act
	act(() => fireMapEvent("onError", { error }));

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent("Map tiles didn't load");
	expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
	expect(mapDouble.mounts).toBe(mounts);
});

test("an error from elsewhere after the basemap has loaded shows nothing", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));

	// Act
	act(() => fireMapEvent("onError", { error: new Error("layer failed") }));

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
});

test("Try again after a tile failure clears the pill and mounts the basemap again", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));
	const error = Object.assign(new Error("Failed to fetch"), {
		url: "https://tiles.openfreemap.org/planet/20251119/10/544/335.pbf",
	});
	act(() => fireMapEvent("onError", { error }));
	const mounts = mapDouble.mounts;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(mapDouble.mounts).toBeGreaterThan(mounts);
});

test("links dash 5 px on and 4 px off at any width", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	const links = mapDouble.layers.get("link-lines") as {
		paint: Record<string, unknown>;
	};
	expect(links.paint["line-dasharray"]).toEqual([
		"semiliteral",
		[
			["/", 5, ["get", "width"]],
			["/", 4, ["get", "width"]],
		],
	]);
});

test("Full view fills the window under a bar naming the map, and Esc closes it", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const mounts = mapDouble.mounts;

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);

	// Assert
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Exit full view" })).toBeVisible();
	expect(
		screen.getByRole("button", { name: "Full view", pressed: true }),
	).toBeVisible();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
	expect(
		screen.getByRole("button", { name: "Full view", pressed: false }),
	).toBeVisible();
	expect(mapDouble.mounts).toBe(mounts);
});

test("the pressed Full view button closes Full view", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Full view", pressed: true }),
	);

	// Assert
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("in Full view a file dragged over the window shows no overlay, and a drop does nothing", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const dataTransfer = {
		types: ["Files"],
		files: [new File(["x"], "grid.nc")],
		items: [{ webkitGetAsEntry: () => ({ isDirectory: false }) }],
	};

	// Act
	fireEvent.dragEnter(document.body, { dataTransfer });
	fireEvent.drop(document.body, { dataTransfer });

	// Assert
	expect(screen.queryByText("Drop to import a network")).toBeNull();
	expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull();
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("the map's icon buttons name themselves in a tooltip, inside Full view too", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const dialog = screen.getByRole("dialog", { name: "Map, full view" });

	// Act
	await userEvent.hover(
		within(dialog).getByRole("button", { name: "Zoom in" }),
	);

	// Assert
	expect(await within(dialog).findByText("Zoom in")).toBeVisible();
	expect(
		within(dialog).getByRole("button", { name: "Zoom in" }),
	).not.toHaveAttribute("title");
});

test("the map names its own controls through the app's translations", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(mapDouble.props?.locale).toEqual({
		"Map.Title": "Map",
		"AttributionControl.ToggleAttribution": "Toggle attribution",
		"AttributionControl.MapFeedback": "Map feedback",
	});
});

test("the plain background drawn after a basemap failure stays the same style across renders", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	const fallback = mapDouble.props?.mapStyle;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));

	// Assert
	expect(mapDouble.props?.mapStyle).toBe(fallback);
});

test("the map's own text is set in bold Figtree, falling back to the style's glyphs", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	const texts = [...mapDouble.layers.values()].flatMap((layer) => {
		const layout = (layer as { layout?: Record<string, unknown> }).layout;
		return layout?.["text-field"] === undefined ? [] : [layout["text-font"]];
	});
	const glyphs = mapDouble.props?.transformRequest?.(
		`https://example.test/fonts/${MAP_FONT_BOLD},Noto Sans Bold/0-255.pbf`,
		"Glyphs" as ResourceType,
	);

	// Assert
	expect(texts.length).toBeGreaterThan(0);
	for (const font of texts)
		expect(font).toEqual([MAP_FONT_BOLD, "Noto Sans Bold"]);
	expect(glyphs).toEqual({
		url: "https://example.test/fonts/Noto Sans Bold/0-255.pbf",
	});
});

test("a change of theme draws the map in the stylesheet's dark type colours", async () => {
	// Arrange
	const root = document.documentElement;
	const style = document.createElement("style");
	style.textContent = readFileSync(
		resolve(import.meta.dirname, "../../styles.css"),
		"utf8",
	);
	document.head.append(style);
	onTestFinished(() => {
		style.remove();
		root.classList.remove("dark");
	});
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const layout = (id: string) =>
		(mapDouble.layers.get(id) as { layout: Record<string, unknown> }).layout;
	const paint = (id: string) =>
		(mapDouble.layers.get(id) as { paint: Record<string, unknown> }).paint;
	const light = {
		bus: layout("buses")["icon-image"],
		transformer: layout("transformer-symbols")["icon-image"],
		link: paint("link-lines")["line-color"],
	};

	// Act
	await act(async () => {
		root.classList.add("dark");
	});

	// Assert
	const MARKED = ["==", ["get", "marked"], true];
	expect(light).toEqual({
		bus: ["case", MARKED, "node|rgb(161 118 13)|fill", "node|#475569|fill"],
		transformer: "transformer|#b06a3e|fill",
		link: ["case", MARKED, "rgb(161 118 13)", "#1f8a80"],
	});
	expect(layout("buses")["icon-image"]).toEqual([
		"case",
		MARKED,
		"node|rgb(253 148 98)|fill",
		"node|#94a3b8|fill",
	]);
	expect(layout("transformer-symbols")["icon-image"]).toBe(
		"transformer|#d3895a|fill",
	);
	expect(paint("link-lines")["line-color"]).toEqual([
		"case",
		MARKED,
		"rgb(253 148 98)",
		"#3fb5a9",
	]);
});

test("the map draws a layer's image when it first asks for it, and nothing for an unknown id", async () => {
	// Arrange
	const image = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
	const context = {
		scale: vi.fn(),
		translate: vi.fn(),
		stroke: vi.fn(),
		fill: vi.fn(),
		fillRect: vi.fn(),
		clearRect: vi.fn(),
		getImageData: () => image,
	};
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
		context as unknown as CanvasRenderingContext2D,
	);
	vi.stubGlobal("Path2D", class {});
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const resolve = mapDouble.instance.setMissingStyleImageResolver.mock
		.calls[0]?.[0] as (id: string) => void;
	const busImage = String(
		(
			(mapDouble.layers.get("buses") as { layout: Record<string, unknown> })
				.layout["icon-image"] as unknown[]
		).at(-1),
	);

	// Act
	resolve(busImage);
	resolve("no-such-glyph|#000|fill");

	// Assert
	expect(mapDouble.instance.addImage).toHaveBeenCalledTimes(1);
	expect(mapDouble.instance.addImage).toHaveBeenCalledWith(busImage, image, {
		pixelRatio: 2,
	});
});

test("a network read that fails offers Try again instead of a blank page", async () => {
	// Arrange
	let failing = true;
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			failing
				? HttpResponse.json(
						{ type: "about:blank", title: "Boom", status: 500 },
						{ status: 500 },
					)
				: HttpResponse.json(
						getGetNetworkResponseMock({ name: "zonal", version_id: "v2" }),
					),
		),
	);
	serveMap(AURELIA);
	renderWithQuery(<MapPage project="gb" name="zonal" onSelect={() => {}} />);
	const retry = await screen.findByRole("button", { name: "Try again" });
	failing = false;

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await screen.findByTestId("map")).toBeVisible();
});

test("a network without a version id has its current map read", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({ name: "zonal", version_id: null }),
		),
	);
	const requested = serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(await screen.findByTestId("map")).toBeVisible();
	expect(requested.map((url) => url.searchParams.has("version"))).toContain(
		false,
	);
});

test("Full view takes focus, so Esc closes it when its trigger never took focus", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const trigger = await screen.findByRole("button", { name: "Full view" });

	// Act
	fireEvent.click(trigger);
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
	expect(trigger).toHaveFocus();
});

test("the version menu opens inside Full view, and Esc closes only the menu", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const view = screen.getByRole("dialog", { name: "Map, full view" });

	// Act
	await userEvent.click(
		await within(view).findByRole("button", { name: "V1, open versions" }),
	);
	await within(view).findByRole("menu");
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("Full view's bar names the project and the network as plain links", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);

	// Assert
	const view = within(screen.getByRole("dialog", { name: "Map, full view" }));
	expect(view.getByRole("link", { name: "gb" })).toHaveAttribute(
		"href",
		"/projects/gb",
	);
	expect(view.getByRole("link", { name: "zonal" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal",
	);
	expect(
		view.queryByRole("button", { name: "Network zonal, switch network" }),
	).toBeNull();
});

test("Esc closes Full view after a click on its bar's text", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const view = screen.getByRole("dialog", { name: "Map, full view" });

	// Act
	await userEvent.click(within(view).getByText("Map", { selector: "span" }));
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("Tab stays inside Full view, and Esc then returns focus to its trigger", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const trigger = await screen.findByRole("button", { name: "Full view" });
	await userEvent.click(trigger);
	const view = screen.getByRole("dialog", { name: "Map, full view" });
	const outside: (Element | null)[] = [];

	// Act
	for (let press = 0; press < 20; press += 1) {
		await userEvent.tab({ shift: press >= 10 });
		if (!view.contains(document.activeElement))
			outside.push(document.activeElement);
	}
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(outside).toEqual([]);
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
	expect(screen.getByRole("button", { name: "Full view" })).toHaveFocus();
});

test("Esc closes Full view after Try again, which leaves with the pill", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	screen.getByRole("button", { name: "Try again" }).focus();

	// Act
	await userEvent.keyboard("{Enter}");
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("a new version mid-visit swaps in its map without closing Full view or refitting", async () => {
	// Arrange
	let version = "v2";
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({ name: "zonal", version_id: version }),
		),
		...mapHandlers(({ request }) => {
			const at = new URL(request.url).searchParams.get("version");
			return at === "v3"
				? networkMap({
						buses: [
							{ name: "North", x: 10, y: 54 },
							{ name: "East", x: 14, y: 52 },
						],
					})
				: AURELIA;
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const mounts = mapDouble.mounts;

	// Act
	version = "v3";
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await waitFor(() => expect(sourceNames("buses")).toEqual(["North", "East"]));
	expect(mapDouble.mounts).toBe(mounts);
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("in a small pane the map fits with padding that leaves it room", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Fit to network" }));

	// Assert
	const opening = mapDouble.props?.initialViewState?.fitBoundsOptions
		?.padding as { top: number; bottom: number; left: number; right: number };
	const fit = mapDouble.ref.fitBounds.mock.calls[0]?.[1].padding;
	for (const padding of [opening, fit]) {
		expect(padding.top + padding.bottom).toBeLessThan(120);
		expect(padding.left + padding.right).toBeLessThan(200);
	}
});

test("in a large pane the map fits with the design's padding", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1440);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(mapDouble.props?.initialViewState?.fitBoundsOptions?.padding).toEqual({
		top: 90,
		bottom: 60,
		left: 120,
		right: 120,
	});
});

test("an earlier version's map is read once, however long the visit", async () => {
	// Arrange
	onTestFinished(() => {
		vi.useRealTimers();
	});
	vi.useFakeTimers({ toFake: ["Date"] });
	const requested = serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1/map`,
	});
	await screen.findByTestId("map");
	vi.setSystemTime(Date.now() + 3_600_000);

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v0/map` }),
	);
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v1/map` }),
	);
	await screen.findByTestId("map");

	// Assert
	expect(
		requested.filter((url) => url.searchParams.get("version") === "v1"),
	).toHaveLength(1);
});

test("the current map of a network without a version id is read again once stale", async () => {
	// Arrange
	onTestFinished(() => {
		vi.useRealTimers();
	});
	vi.useFakeTimers({ toFake: ["Date"] });
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({ name: "zonal", version_id: null }),
		),
	);
	const requested = serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	vi.setSystemTime(Date.now() + 3_600_000);

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v1/map` }),
	);
	await act(async () => router.navigate({ href: `${NETWORK}/map` }));

	// Assert
	await waitFor(() =>
		expect(
			requested.filter((url) => !url.searchParams.has("version")),
		).toHaveLength(2),
	);
});

test("another network opens fitted to its own buses, not the last one's", async () => {
	// Arrange
	server.use(
		...mapHandlers(({ params }) =>
			params.name === "other"
				? networkMap({
						buses: [
							{ name: "West", x: -3, y: 40 },
							{ name: "Far", x: -1, y: 42 },
						],
					})
				: AURELIA,
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");

	// Act
	await act(async () =>
		router.navigate({ href: "/projects/gb/networks/other/map" }),
	);

	// Assert
	await waitFor(() => expect(sourceNames("buses")).toEqual(["West", "Far"]));
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[-3, 40],
		[-1, 42],
	]);
});

test("the tile failure is announced in a status that is there before it fails", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const status = screen.getByRole("status");

	// Act
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));

	// Assert
	expect(status).toHaveTextContent("Map tiles didn't load");
	expect(
		screen.getByRole("button", { name: "Try again" }).closest("[role=status]"),
	).toBeNull();
});

test("the map cannot be rotated by keyboard or a two-finger twist", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(mapDouble.instance.keyboard.disableRotation).toHaveBeenCalled();
	expect(mapDouble.instance.touchZoomRotate.disableRotation).toHaveBeenCalled();
});

test("each earlier version opens fitted to its own buses, cached or not", async () => {
	// Arrange
	server.use(
		...mapHandlers(({ request }) =>
			new URL(request.url).searchParams.get("version") === "v0"
				? networkMap({
						buses: [
							{ name: "West", x: -3, y: 40 },
							{ name: "Far", x: -1, y: 42 },
						],
					})
				: AURELIA,
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1/map`,
	});
	await screen.findByTestId("map");

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v0/map` }),
	);

	// Assert
	await waitFor(() => expect(sourceNames("buses")).toEqual(["West", "Far"]));
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[-3, 40],
		[-1, 42],
	]);

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v1/map` }),
	);

	// Assert
	await waitFor(() =>
		expect(sourceNames("buses")).toEqual(["North", "Capital", "South"]),
	);
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[10, 48],
		[11.5, 54],
	]);
});

const UK = networkMap({
	buses: [
		{ name: "Birmingham", x: -1.9, y: 52.48 },
		{ name: "Cardiff", x: -3.18, y: 51.48 },
		{ name: "Glasgow", x: -4.25, y: 55.86 },
		{ name: "London", x: -0.13, y: 51.51 },
		{ name: "Manchester", x: -2.24, y: 53.48 },
	],
	lines: [{ name: "l1", bus0: "Birmingham", bus1: "Manchester" }],
});

const GERMANY_BUSES = Array.from({ length: 100 }, (_, i) => ({
	name: `b${String(i).padStart(3, "0")}`,
	x: 6 + (i % 10),
	y: 47.5 + Math.floor(i / 10),
}));

const GERMANY = networkMap({
	buses: GERMANY_BUSES,
	lines: GERMANY_BUSES.slice(1).map((bus, i) => ({
		name: `l${i}`,
		bus0: GERMANY_BUSES[i]?.name,
		bus1: bus.name,
		s_nom: 100 * (i + 1),
	})),
});

test("a five-bus UK network draws every bus and no bubble at country zoom", async () => {
	// Arrange
	mapDouble.camera.zoom = 5.4;
	serveMap(UK);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(features("bubbles")).toEqual([]);
	expect(sourceNames("buses")).toHaveLength(5);
	expect(sourceNames("branches")).toEqual(["l1"]);
});

test("a network as dense as SciGRID-DE opens zoomed in with its buses apart, and gathers them into bubbles at country zoom", async () => {
	// Arrange
	mapDouble.camera.zoom = 6.2;
	serveMap({
		...GERMANY,
		buses: networkMap({
			buses: [...GERMANY_BUSES, { name: "b100", x: 6, y: 47.95 }],
		}).buses,
	});
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	expect(features("bubbles")).toEqual([]);
	expect(sourceNames("buses")).toHaveLength(101);
	const full = new Map(
		features("buses").map((f) => [f.properties.name, f.properties.full]),
	);
	expect([full.get("b000"), full.get("b100"), full.get("b055")]).toEqual([
		false,
		false,
		true,
	]);
	const filter = (id: string) =>
		(mapDouble.layers.get(id) as { filter: unknown }).filter;
	expect(filter("bus-dots")).toEqual([
		"all",
		["get", "shown"],
		["!", ["get", "full"]],
		["!", ["get", "kept"]],
	]);
	expect(filter("buses")).toEqual([
		"all",
		["get", "full"],
		["!", ["get", "kept"]],
	]);
	expect(
		(mapDouble.layers.get("bus-dots") as { paint: Record<string, unknown> })
			.paint["circle-radius"],
	).toEqual(["interpolate", ["linear"], ["zoom"], 6, 3.5, 7, 6, 8, 7]);
	expect(mapDouble.layers.get("merged-lines")).toMatchObject({
		paint: { "line-width": ["get", "width"] },
	});

	// Act
	act(() => {
		fireMapEvent("onZoom", { viewState: { zoom: 5.4 } });
	});

	// Assert
	expect(features("bubbles")).not.toEqual([]);
	expect(sourceNames("buses").length).toBeLessThan(101);
	const widths = features("merged").map((f) => Number(f.properties.width));
	expect(widths).not.toEqual([]);
	for (const width of widths) {
		expect(width).toBeGreaterThanOrEqual(1);
		expect(width).toBeLessThanOrEqual(4);
	}
});

test("a camera past the middle of a zoom level draws the next whole zoom", async () => {
	// Arrange
	mapDouble.camera.zoom = 5.6;
	serveMap({
		...GERMANY,
		buses: networkMap({
			buses: [...GERMANY_BUSES, { name: "b100", x: 6, y: 47.95 }],
		}).buses,
	});

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(features("bubbles")).toEqual([]);
	expect(sourceNames("buses")).toHaveLength(101);
});

const PACKED = networkMap({
	buses: Array.from({ length: 100 }, (_, i) => ({
		name: `b${String(i).padStart(3, "0")}`,
		x: 10 + (i % 10) * 0.0001,
		y: 50 + Math.floor(i / 10) * 0.0001,
	})),
});

function bubblesOnly(found: (object | undefined)[]) {
	mapDouble.ref.queryRenderedFeatures.mockImplementation((_, options) =>
		(options as { layers: string[] }).layers.includes("bubbles")
			? found.map((bubble) => ({ ...bubble, layer: { id: "bubbles" } }))
			: [],
	);
}

async function clickBubble(map: MapData) {
	mapDouble.camera.zoom = 1.5;
	serveMap(map);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const [bubble] = features("bubbles");
	bubblesOnly([bubble]);
	act(() => {
		fireMapEvent("onClick", { point: { x: 10, y: 10 }, features: [] });
	});
	return bubble;
}

test("clicking a bubble zooms in at most three levels, centred on it, even in a short pane", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1440);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);

	// Act
	const bubble = await clickBubble(PACKED);

	// Assert
	expect(mapDouble.props?.interactiveLayerIds).toContain("bubbles");
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenCalledWith(
		{ x: 10, y: 10 },
		{ layers: expect.arrayContaining(["bubbles"]) },
	);
	expect(mapDouble.ref.easeTo).toHaveBeenCalledWith({
		center: bubble?.geometry.coordinates,
		zoom: 4.5,
	});
});

test("clicking a bubble that splits sooner zooms just far enough to split it", async () => {
	// Act
	const bubble = await clickBubble(GERMANY);

	// Assert
	const network = drawNetwork(GERMANY, { count: String, buses: String });
	const expansion = clusterIndex(network, new Set())?.getClusterExpansionZoom(
		Number(bubble?.properties.id),
	);
	expect(expansion).toBeGreaterThan(1.5);
	expect(expansion).toBeLessThan(4.5);
	expect(mapDouble.ref.easeTo).toHaveBeenCalledWith({
		center: bubble?.geometry.coordinates,
		zoom: expansion,
	});
});

test("a click acts on the bubble drawn under the pointer now, not the last one hovered", async () => {
	// Arrange
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const [bubble] = features("bubbles");

	// Act
	act(() => {
		fireMapEvent("onClick", {
			point: { x: 10, y: 10 },
			features: [{ layer: { id: "bubbles" }, ...bubble }],
		});
	});

	// Assert
	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
});

test("a merged spot drawn as a dot still reads its count", async () => {
	// Arrange
	mapDouble.camera.zoom = 10.5;
	serveMap(
		networkMap({
			buses: [
				...GERMANY_BUSES,
				{ name: "twin", x: 6.01, y: 47.5 },
				{ name: "twin-heat", x: 6.01, y: 47.5 },
			],
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(features("buses").map((f) => f.properties)).toContainEqual(
		expect.objectContaining({
			name: "twin",
			full: false,
			buses: 2,
			label: "2 buses",
			shown: true,
			kept: false,
			selected: false,
			fade: 1,
		}),
	);
	const labels = mapDouble.layers.get("bus-dot-labels") as {
		filter: unknown;
		layout: Record<string, unknown>;
	};
	expect(labels.filter).toEqual([
		"all",
		["!", ["get", "full"]],
		[">", ["get", "buses"], 1],
		["!", ["get", "kept"]],
	]);
	expect(labels.layout["text-field"]).toEqual(["get", "label"]);
	expect(labels.layout["text-allow-overlap"]).toBe(true);
	expect(labels.layout["text-variable-anchor"]).toEqual([
		"top",
		"bottom",
		"left",
		"right",
	]);
});

test("a click on a bubble still drawn after the camera reached its split zoom is ignored", async () => {
	// Arrange
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	mapDouble.camera.zoom = 3.2;
	bubblesOnly([
		{
			geometry: { type: "Point", coordinates: [9, 50] },
			properties: { id: 987654321, expansion: 3 },
		},
	]);

	// Act
	act(() => {
		fireMapEvent("onClick", { point: { x: 10, y: 10 }, features: [] });
	});

	// Assert
	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
});

test("a click on a rendered bubble that carries no split zoom is ignored", async () => {
	// Arrange
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	bubblesOnly([
		{ geometry: { type: "Point", coordinates: [9, 50] }, properties: {} },
	]);

	// Act
	act(() => {
		fireMapEvent("onClick", { point: { x: 10, y: 10 }, features: [] });
	});

	// Assert
	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
});

test("a bubble takes the pointer cursor while hovered", async () => {
	// Arrange
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover("bubbles", features("bubbles")[0]);
	const hovered = mapDouble.props?.cursor;
	await hover("bubbles", undefined);

	// Assert
	expect(hovered).toBe("pointer");
	expect(mapDouble.props?.cursor).toBeUndefined();
});

test("the cursor follows the bubbles redrawn under a pointer that has not moved", async () => {
	// Arrange
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const bubble = { ...features("bubbles")[0], layer: { id: "bubbles" } };
	await hover("bubbles", undefined, { x: 10, y: 10 });

	// Act
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([]);
	act(() => {
		fireMapEvent("onIdle", {});
	});
	const gone = mapDouble.props?.cursor;
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([bubble]);
	act(() => {
		fireMapEvent("onIdle", {});
	});

	// Assert
	expect(gone).toBeUndefined();
	expect(mapDouble.props?.cursor).toBe("pointer");
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenCalledWith(
		{ x: 10, y: 10 },
		{ layers: expect.arrayContaining(["bubbles"]) },
	);
});

test("a bubble redrawn under a still pointer gives up the cursor on the next move off it", async () => {
	// Arrange
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const bubble = { ...features("bubbles")[0], layer: { id: "bubbles" } };
	await hover("bubbles", undefined, { x: 10, y: 10 });
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([bubble]);
	act(() => {
		fireMapEvent("onIdle", {});
	});
	const redrawn = mapDouble.props?.cursor;

	// Act
	await hover("bubbles", undefined, { x: 90, y: 90 });

	// Assert
	expect(redrawn).toBe("pointer");
	expect(mapDouble.props?.cursor).toBeUndefined();
});

test("a pointer that has left the map takes no cursor from a later redraw", async () => {
	// Arrange
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const bubble = { ...features("bubbles")[0], layer: { id: "bubbles" } };
	await hover("bubbles", undefined, { x: 10, y: 10 });
	act(() => {
		fireMapEvent("onMouseOut", {});
	});
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([bubble]);

	// Act
	act(() => {
		fireMapEvent("onIdle", {});
	});

	// Assert
	expect(mapDouble.props?.cursor).toBeUndefined();
});

test("buses at identical coordinates show as one bus named for their count", async () => {
	// Arrange
	serveMap(
		networkMap({
			buses: [
				{ name: "Frankfurt", x: 8.68, y: 50.11 },
				{ name: "Frankfurt DC", x: 8.68, y: 50.11 },
				{ name: "London", x: -0.13, y: 51.51 },
			],
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	expect(features("buses").map((f) => f.properties.label)).toEqual([
		"2 buses",
		"London",
	]);
	const buses = mapDouble.layers.get("buses") as {
		layout: Record<string, unknown>;
	};
	expect(buses.layout["text-field"]).toEqual(["get", "label"]);
});

async function hover(
	layer: string,
	feature: DrawnFeature | undefined,
	point = { x: 100, y: 100 },
) {
	await act(async () => {
		fireMapEvent("onMouseMove", {
			point,
			features: feature ? [{ ...feature, layer: { id: layer } }] : [],
			originalEvent: { buttons: 0 },
		});
	});
}

function tooltip() {
	return within(screen.getByRole("tooltip"));
}

function room() {
	return screen
		.getByRole("tooltip")
		.parentElement?.style.getPropertyValue("--available-height");
}

function placed() {
	const tip = screen.getByRole("tooltip");
	return [tip.dataset.side, tip.parentElement?.style.transform];
}

const TIPS = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54, carrier: "AC", v_nom: 380 },
		{ name: "Capital", x: 11, y: 51, v_nom: 220 },
		{ name: "South", x: 11.5, y: 48, carrier: "DC" },
		{ name: "Isle", x: 12, y: 50 },
	],
	lines: [
		{
			name: "n-c",
			bus0: "North",
			bus1: "Capital",
			s_nom: 1490.4,
			length: 312.2,
		},
	],
	transformers: [{ name: "t", bus0: "Capital", bus1: "South", s_nom: 300 }],
	links: [
		{ name: "hvdc", bus0: "North", bus1: "South", p_nom: 200 },
		{ name: "h2", bus0: "South", bus1: "Capital", carrier: "H2", p_nom: 80 },
	],
	generators: [
		{ name: "wind", bus: "North", carrier: "wind", p_nom: 1200 },
		{ name: "solar", bus: "North", carrier: "solar", p_nom: 300 },
		{ name: "gas", bus: "North", carrier: "gas", p_nom: 50 },
		{ name: "coal", bus: "North", carrier: "coal", p_nom: 20 },
		{ name: "nuclear", bus: "North", carrier: "nuclear", p_nom: 10 },
		{ name: "oil", bus: "North", carrier: "oil", p_nom: 5 },
		...Array.from({ length: 8 }, (_, i) => ({
			name: `farm${i}`,
			bus: "Capital",
			carrier: "wind",
			p_nom: 10 * (i + 1),
		})),
	],
	loads: [
		{ name: "demand", bus: "North", p_set: 57.4 },
		{ name: "industry", bus: "North", p_set: 10 },
		{ name: "city", bus: "Capital", p_set: 42.2 },
	],
	storage_units: [
		{ name: "battery", bus: "South", carrier: "battery", p_nom: 20 },
	],
	stores: [{ name: "tank", bus: "South", carrier: "H2", e_nom: 40 }],
	carriers: [
		{ name: "wind", color: "#235ebc", nice_name: "Onshore wind" },
		{ name: "solar", color: "#f9d002", nice_name: "Solar PV" },
	],
});

async function openTips() {
	serveMap(TIPS);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
}

const marker = (bus: string, glyph: string) =>
	features("markers").find(
		(f) => f.properties.bus === bus && f.properties.glyph === glyph,
	);

test("hovering a bus shows its carrier, voltage, average load and installed mix", async () => {
	// Arrange
	await openTips();

	// Act
	await hover("buses", named("buses", "North"));

	// Assert
	const tip = tooltip();
	expect(tip.getByText("North")).toBeVisible();
	expect(tip.getByText("Carrier").nextSibling).toHaveTextContent("AC");
	expect(tip.getByText("Voltage").nextSibling).toHaveTextContent("380 kV");
	expect(tip.getByText("Avg load").nextSibling).toHaveTextContent("67 MW");
	expect(tip.getByText("1.6")).toBeVisible();
	expect(tip.getByText("GW installed")).toBeVisible();
	expect(tip.getByText("Onshore wind").closest("div")).toHaveTextContent(
		"Onshore wind1.2 GW",
	);
	expect(tip.getByText("Solar PV")).toBeVisible();
	expect(tip.getByText("nuclear")).toBeVisible();
	expect(tip.queryByText("oil")).toBeNull();
	expect(tip.getByText("1 more")).toBeVisible();
});

test("a bus without a carrier reads AC, and one without load hides it and reads 0 MW installed", async () => {
	// Arrange
	await openTips();

	// Act
	await hover("bus-dots", named("buses", "Isle"));
	const isle = screen.getByRole("tooltip").textContent;
	await hover("buses", named("buses", "Capital"));

	// Assert
	expect(isle).toBe("IsleCarrierACVoltage0 kV0MW installed");
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("AC");
	expect(tooltip().getByText("Avg load").nextSibling).toHaveTextContent(
		"42 MW",
	);
});

test("hovering a line shows its rating and length, and a transformer its rating", async () => {
	// Arrange
	await openTips();

	// Act
	await hover("branch-hits", named("branches", "n-c"));
	const line = tooltip();
	const rating = line.getByText("Rating").nextSibling?.textContent;
	const length = line.getByText("Length").nextSibling?.textContent;
	await hover("branch-hits", named("branches", "t"));

	// Assert
	expect([rating, length]).toEqual(["1,490 MVA", "312 km"]);
	expect(tooltip().getByText("t")).toBeVisible();
	expect(tooltip().getByText("Rating").nextSibling).toHaveTextContent(
		"300 MVA",
	);
	expect(tooltip().queryByText("Length")).toBeNull();
});

test("hovering a link shows its carrier, DC when unset, and its capacity", async () => {
	// Arrange
	await openTips();

	// Act
	await hover("link-hits", named("links", "hvdc"));
	const unset = tooltip().getByText("Carrier").nextSibling?.textContent;
	await hover("link-hits", named("links", "h2"));

	// Assert
	expect(unset).toBe("DC");
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("H2");
	expect(tooltip().getByText("Capacity").nextSibling).toHaveTextContent(
		"80 MW",
	);
});

test("hovering a marker for one component shows its fields: a load's mean demand, a store's energy", async () => {
	// Arrange
	await openTips();

	// Act
	await hover("markers", marker("Capital", "load"));
	const load = screen.getByRole("tooltip").textContent;
	await hover("markers", marker("North", "generator"));
	const generator = screen.getByRole("tooltip").textContent;
	await hover(
		"markers",
		features("markers").find((f) => f.properties.outline === true),
	);
	const store = screen.getByRole("tooltip").textContent;
	await hover(
		"markers",
		features("markers").find(
			(f) =>
				f.properties.glyph === "storage_unit" && f.properties.outline === false,
		),
	);

	// Assert
	expect(load).toBe("cityBusCapitalDemand42 MW avg");
	expect(generator).toBe("windCarrierOnshore windCapacity1.2 GW");
	expect(store).toBe("tankCarrierH2Energy40 MWh");
	expect(screen.getByRole("tooltip")).toHaveTextContent(
		"batteryCarrierbatteryPower20 MW",
	);
});

test("hovering a marker for several components lists the largest six and counts the rest", async () => {
	// Arrange
	await openTips();

	// Act
	await hover("markers", marker("Capital", "generator"));

	// Assert
	const tip = tooltip();
	expect(tip.getByText("Onshore wind · 8")).toBeVisible();
	expect(tip.getByText("farm7").nextSibling).toHaveTextContent("80 MW");
	expect(tip.getByText("farm2")).toBeVisible();
	expect(tip.queryByText("farm1")).toBeNull();
	expect(tip.getByText("2 more")).toBeVisible();
});

test("hovering a bubble counts its buses and installed capacity, with its top three carriers", async () => {
	// Arrange
	mapDouble.camera.zoom = 5;
	serveMap(
		networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
			],
			generators: [
				{ name: "g1", bus: "w000", carrier: "wind", p_nom: 6000 },
				{ name: "g2", bus: "w001", carrier: "solar", p_nom: 3000 },
				{ name: "g3", bus: "w002", carrier: "gas", p_nom: 700 },
				{ name: "g4", bus: "w003", carrier: "coal", p_nom: 1 },
			],
			carriers: [{ name: "wind", color: "#235ebc", nice_name: "Onshore wind" }],
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover(
		"bubbles",
		features("bubbles").find((f) => Number(f.geometry.coordinates[0]) < 9),
	);

	// Assert
	const tip = tooltip();
	expect(tip.getByText("40 buses · 9.7 GW installed")).toBeVisible();
	expect(tip.getByText("Onshore wind").closest("div")).toHaveTextContent(
		"Onshore wind6 GW",
	);
	expect(tip.getByText("gas").closest("div")).toHaveTextContent("gas700 MW");
	expect(tip.queryByText("coal")).toBeNull();
});

test("hovering a merged line splits its counts and capacity by type, and keeps the default cursor", async () => {
	// Arrange
	mapDouble.camera.zoom = 5;
	const west = grid("w", 40, 0.001, [6, 50]);
	const east = grid("e", 40, 0.001, [12, 50]);
	serveMap(
		networkMap({
			buses: [...west, ...east],
			lines: Array.from({ length: 12 }, (_, i) => ({
				name: `l${i}`,
				bus0: west[i]?.name,
				bus1: east[i]?.name,
				s_nom: 350,
			})),
			transformers: [
				{ name: "t", bus0: west[12]?.name, bus1: east[12]?.name, s_nom: 100 },
			],
			links: Array.from({ length: 3 }, (_, i) => ({
				name: `k${i}`,
				bus0: east[i]?.name,
				bus1: west[i]?.name,
				p_nom: 466.67,
			})),
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover("merged-hits", features("merged")[0]);

	// Assert
	expect(
		tooltip().getByText(
			"12 lines · 4.2 GVA, 1 transformer · 100 MVA, 3 links · 1.4 GW",
		),
	).toBeVisible();
	expect(mapDouble.props?.cursor).toBeUndefined();
	expect(mapDouble.props?.interactiveLayerIds).toContain("merged-hits");
	expect(mapDouble.layers.get("merged-hits")).toMatchObject({
		paint: { "line-opacity": 0, "line-width": 12 },
	});
});

test("buses at identical coordinates list their buses on hover", async () => {
	// Arrange
	serveMap(
		networkMap({
			buses: [
				{ name: "Frankfurt", x: 8.68, y: 50.11, v_nom: 380 },
				{ name: "Frankfurt DC", x: 8.68, y: 50.11, carrier: "DC", v_nom: 1 },
				{ name: "London", x: -0.13, y: 51.51 },
			],
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover("buses", features("buses")[0]);

	// Assert
	const tip = tooltip();
	expect(tip.getByText("2 buses")).toBeVisible();
	expect(tip.getByText("Frankfurt").nextSibling).toHaveTextContent(
		"AC · 380 kV",
	);
	expect(tip.getByText("Frankfurt DC").nextSibling).toHaveTextContent(
		"DC · 1 kV",
	);
});

test("the tooltip sits below the pointer in the map's top half and above it in the bottom half", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
	await openTips();

	// Act
	await hover("buses", named("buses", "North"), { x: 100, y: 100 });
	const below = placed();
	await hover("buses", named("buses", "North"), { x: 990, y: 700 });

	// Assert
	expect(below).toEqual(["bottom", "translate(114px, 114px)"]);
	expect(placed()).toEqual(["top", "translate(1004px, 686px)"]);
});

test("in a pane narrower than the tooltip, the tooltip is no wider than the pane", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
	await openTips();

	// Act
	await hover("buses", named("buses", "North"), { x: 100, y: 100 });

	// Assert
	expect(screen.getByRole("tooltip").style.maxWidth).toBe("200px");
});

test("the tooltip goes when the pointer moves off, presses to drag, or the map moves", async () => {
	// Arrange
	await openTips();
	const north = named("buses", "North");

	// Act
	await hover("buses", north);
	await hover("buses", undefined);
	const afterLeave = screen.queryByRole("tooltip");
	await hover("buses", north);
	act(() => {
		fireMapEvent("onMouseMove", {
			point: { x: 120, y: 100 },
			features: [{ ...north, layer: { id: "buses" } }],
			originalEvent: { buttons: 1 },
		});
	});
	const whileDragging = screen.queryByRole("tooltip");
	await hover("buses", north);
	act(() => {
		fireMapEvent("onMoveStart", {});
	});

	// Assert
	expect(afterLeave).toBeNull();
	expect(whileDragging).toBeNull();
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("every hoverable layer is interactive", async () => {
	// Act
	await openTips();

	// Assert
	expect(mapDouble.props?.interactiveLayerIds).toEqual(
		expect.arrayContaining([
			"bubbles",
			"buses",
			"bus-dots",
			"markers",
			"branch-hits",
			"link-hits",
			"merged-hits",
		]),
	);
});

function grid(
	prefix: string,
	count: number,
	step: number,
	[x, y]: [number, number],
) {
	return Array.from({ length: count }, (_, i) => ({
		name: `${prefix}${String(i).padStart(3, "0")}`,
		x: x + (i % 10) * step,
		y: y + Math.floor(i / 10) * step,
	}));
}

test("on a line beside a link, the stroke under the pointer wins over the link's wider band", async () => {
	// Arrange
	await openTips();
	const band = (id: string, feature: DrawnFeature | undefined) => ({
		...feature,
		layer: { id },
	});

	// Act
	await act(async () => {
		fireMapEvent("onMouseMove", {
			point: { x: 100, y: 100 },
			features: [
				band("link-hits", named("links", "hvdc")),
				band("branch-lines", named("branches", "n-c")),
				band("branch-hits", named("branches", "n-c")),
			],
			originalEvent: { buttons: 0 },
		});
	});

	// Assert
	expect(tooltip().getByText("n-c")).toBeVisible();
	expect(mapDouble.props?.interactiveLayerIds).toEqual(
		expect.arrayContaining(["branch-lines", "link-lines", "merged-lines"]),
	);
});

test("a new version drawn under a still pointer takes the tooltip away", async () => {
	// Arrange
	let version = "v2";
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({ name: "zonal", version_id: version }),
		),
		...mapHandlers(({ request }) =>
			new URL(request.url).searchParams.get("version") === "v3"
				? networkMap({ buses: [{ name: "North", x: 10, y: 54 }] })
				: TIPS,
		),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	await hover("buses", named("buses", "Capital"));
	expect(screen.getByRole("tooltip")).toBeVisible();

	// Act
	version = "v3";
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await waitFor(() => expect(sourceNames("buses")).toEqual(["North"]));
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("a bubble or merged line still drawn from the last version shows no tooltip until the new one is drawn", async () => {
	// Arrange
	mapDouble.camera.zoom = 5;
	const west = grid("w", 40, 0.001, [6, 50]);
	const east = grid("e", 40, 0.001, [12, 50]);
	const at = (version: "v2" | "v3") =>
		networkMap({
			buses: [...west, ...east],
			lines:
				version === "v2"
					? [{ name: "l", bus0: "w000", bus1: "e000", s_nom: 350 }]
					: [],
			generators: [
				{
					name: "g",
					bus: "w000",
					carrier: "wind",
					p_nom: version === "v2" ? 100 : 200,
				},
			],
		});
	let version = "v2";
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({ name: "zonal", version_id: version }),
		),
		...mapHandlers(({ request }) =>
			at(
				new URL(request.url).searchParams.get("version") === "v3" ? "v3" : "v2",
			),
		),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	const westOf = (id: string) =>
		features(id).find((f) => Number(f.geometry.coordinates[0]) < 9);
	const oldBubble = westOf("bubbles");
	const [oldMerged] = features("merged");
	version = "v3";
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await waitFor(() => expect(features("merged")).toEqual([]));

	// Act
	await hover("bubbles", oldBubble);
	const bubble = screen.queryByRole("tooltip");
	await hover("merged-hits", oldMerged);
	const merged = screen.queryByRole("tooltip");
	await hover("bubbles", westOf("bubbles"));

	// Assert
	expect(bubble).toBeNull();
	expect(merged).toBeNull();
	expect(tooltip().getByText("40 buses · 200 MW installed")).toBeVisible();
});

test("the tooltip goes when the pointer leaves the map for a control over it", async () => {
	// Arrange
	await openTips();
	await hover("buses", named("buses", "North"));

	// Act
	act(() => {
		fireMapEvent("onMouseOut", {});
	});

	// Assert
	expect(screen.queryByRole("tooltip")).toBeNull();
});

const UNSET = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54, carrier: "" },
		{ name: "South", x: 11, y: 48 },
		{ name: "Twin", x: 12, y: 50 },
		{ name: "Twin heat", x: 12, y: 50 },
	],
	links: [{ name: "dc", bus0: "North", bus1: "South", carrier: "", p_nom: 5 }],
	generators: [
		{ name: "g", bus: "North", carrier: "", p_nom: 5 },
		{ name: "big", bus: "South", carrier: "gas", p_nom: 999.6 },
		{ name: "small", bus: "South", carrier: "gas", p_nom: 1 },
		...Array.from({ length: 1006 }, (_, i) => ({
			name: `w${i}`,
			bus: "Twin",
			carrier: "wind",
			p_nom: 1,
		})),
	],
	loads: [
		{ name: "plant", bus: "North", p_set: 1500 },
		{ name: "export", bus: "South", p_set: -20 },
		{ name: "power", bus: "Twin", p_set: 30 },
		{ name: "heat", bus: "Twin heat", p_set: 12 },
	],
});

async function openUnset() {
	serveMap(UNSET);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
}

test("an empty carrier reads as unset: DC on a link, AC on a bus, a dash on a generator", async () => {
	// Arrange
	await openUnset();

	// Act
	await hover("link-hits", named("links", "dc"));
	const link = tooltip().getByText("Carrier").nextSibling?.textContent;
	await hover("buses", named("buses", "North"));
	const bus = tooltip().getByText("Carrier").nextSibling?.textContent;
	await hover("markers", marker("North", "generator"));

	// Assert
	expect([link, bus]).toEqual(["DC", "AC"]);
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("—");
});

test("a bus with a negative average load shows it", async () => {
	// Arrange
	await openUnset();

	// Act
	await hover("buses", named("buses", "South"));

	// Assert
	expect(tooltip().getByText("Avg load").nextSibling).toHaveTextContent(
		"-20 MW",
	);
});

test("loads grouped at buses sharing one spot each keep their bus", async () => {
	// Arrange
	await openUnset();

	// Act
	await hover("markers", marker("Twin", "load"));

	// Assert
	const tip = tooltip();
	expect(tip.getByText("Load · 2")).toBeVisible();
	expect(tip.getByText("power").nextSibling).toHaveTextContent(
		"Twin · 30 MW avg",
	);
	expect(tip.getByText("heat").nextSibling).toHaveTextContent(
		"Twin heat · 12 MW avg",
	);
});

test("a count past a thousand reads in the app's number format", async () => {
	// Arrange
	await openUnset();

	// Act
	await hover("markers", marker("Twin", "generator"));

	// Assert
	expect(tooltip().getByText("wind · 1,006")).toBeVisible();
	expect(tooltip().getByText("1,000 more")).toBeVisible();
});

test("a value that rounds to a thousand reads in the larger unit", async () => {
	// Arrange
	await openUnset();

	// Act
	await hover("markers", marker("South", "generator"));
	const big = tooltip().getByText("big").nextSibling?.textContent;
	const small = tooltip().getByText("small").nextSibling?.textContent;
	await hover("buses", named("buses", "North"));

	// Assert
	expect([big, small]).toEqual(["1 GW", "1 MW"]);
	expect(tooltip().getByText("Avg load").nextSibling).toHaveTextContent(
		"1.5 GW",
	);
});

test("the tooltip is no wider than the room its placement keeps", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1440);
	mapDouble.camera.zoom = 5;
	serveMap(
		networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
			],
			lines: [{ name: "across", bus0: "w000", bus1: "e000", s_nom: 1 }],
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover("bubbles", features("bubbles")[0]);
	const bubble = screen.getByRole("tooltip").style.maxWidth;
	await hover("merged-hits", features("merged")[0]);

	// Assert
	expect(bubble).toBe(`${TOOLTIP_ROOM_PX.bubble}px`);
	expect(screen.getByRole("tooltip").style.maxWidth).toBe(
		`${TOOLTIP_ROOM_PX.component}px`,
	);
});

const SMALL = networkMap({
	buses: [
		{ name: "Low", x: 10, y: 54, v_nom: 0.4 },
		{ name: "Far", x: 11, y: 50 },
		{ name: "Idle", x: 12, y: 52 },
	],
	lines: [{ name: "short", bus0: "Low", bus1: "Far", length: 0.3 }],
	generators: [{ name: "plant", bus: "Far", carrier: "gas", p_nom: 1500 }],
	loads: [
		{ name: "tiny", bus: "Low", p_set: 0.004 },
		{ name: "off", bus: "Idle", p_set: 0 },
	],
});

async function openSmall() {
	serveMap(SMALL);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
}

test("values under one keep their leading digits, and a zero average load hides", async () => {
	// Arrange
	await openSmall();

	// Act
	await hover("buses", named("buses", "Low"));
	const bus = screen.getByRole("tooltip").textContent;
	await hover("branch-hits", named("branches", "short"));
	const line = tooltip().getByText("Length").nextSibling?.textContent;
	await hover("markers", marker("Low", "load"));
	const load = tooltip().getByText("Demand").nextSibling?.textContent;
	await hover("buses", named("buses", "Idle"));

	// Assert
	expect(bus).toBe("LowCarrierACVoltage0.4 kVAvg load0.004 MW0MW installed");
	expect([line, load]).toEqual(["0.3 km", "0.004 MW avg"]);
	expect(tooltip().queryByText("Avg load")).toBeNull();
});

test("a lone component's capacity reads in the same unit as in a group", async () => {
	// Arrange
	await openSmall();

	// Act
	await hover("markers", marker("Far", "generator"));

	// Assert
	expect(tooltip().getByText("Capacity").nextSibling).toHaveTextContent(
		"1.5 GW",
	);
});

test("a hit the current drawing does not hold opens no tooltip, and the next one under the pointer is read instead", async () => {
	// Arrange
	await openTips();
	const stale = {
		...marker("North", "generator"),
		properties: { id: "gone" },
		layer: { id: "markers" },
	};

	// Act
	act(() => {
		fireMapEvent("onMouseMove", {
			point: { x: 100, y: 100 },
			features: [stale],
			originalEvent: { buttons: 0 },
		});
	});
	const alone = screen.queryByRole("tooltip");
	await act(async () => {
		fireMapEvent("onMouseMove", {
			point: { x: 100, y: 100 },
			features: [stale, { ...named("buses", "North"), layer: { id: "buses" } }],
			originalEvent: { buttons: 0 },
		});
	});

	// Assert
	expect(alone).toBeNull();
	expect(tooltip().getByText("North")).toBeVisible();
});

test("a drag takes the tooltip away, and the next idle reads what lies under the release point", async () => {
	// Arrange
	await openTips();
	await hover("buses", named("buses", "North"), { x: 100, y: 100 });

	// Act
	act(() => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
	});
	const pressed = screen.queryByRole("tooltip");
	act(() => {
		fireMapEvent("onMouseUp", {
			point: { x: 300, y: 200 },
			originalEvent: { buttons: 0 },
		});
		fireMapEvent("onIdle", {});
	});

	// Assert
	expect(pressed).toBeNull();
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenLastCalledWith(
		{ x: 300, y: 200 },
		expect.anything(),
	);
});

function release(buttons = 0) {
	fireMapEvent("onMouseUp", {
		point: { x: 100, y: 100 },
		features: [{ ...named("buses", "North"), layer: { id: "buses" } }],
		originalEvent: { buttons },
	});
}

test("a click without a drag shows the tooltip again for what the map draws under the pointer now", async () => {
	// Arrange
	await openTips();
	await hover("buses", named("buses", "North"));
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "South"), layer: { id: "buses" } },
	]);

	// Act
	act(() => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
	});
	const pressed = screen.queryByRole("tooltip");
	await act(async () => {
		release();
	});

	// Assert
	expect(pressed).toBeNull();
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenLastCalledWith(
		{ x: 100, y: 100 },
		expect.anything(),
	);
	expect(tooltip().getByText("South")).toBeVisible();
});

test("a release while the map still glides, or with another button held, opens no tooltip", async () => {
	// Arrange
	await openTips();
	await hover("buses", named("buses", "North"));
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "North"), layer: { id: "buses" } },
	]);

	// Act
	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(true);
	await act(async () => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
		release();
	});
	const gliding = screen.queryByRole("tooltip");
	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(false);
	await act(async () => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
		release(2);
		fireMapEvent("onIdle", {});
	});

	// Assert
	expect(gliding).toBeNull();
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("a move while the map still glides opens no tooltip, and the next idle reads under the pointer", async () => {
	// Arrange
	await openTips();
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "South"), layer: { id: "buses" } },
	]);

	// Act
	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(true);
	await hover("buses", named("buses", "North"), { x: 300, y: 200 });
	const gliding = screen.queryByRole("tooltip");
	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(false);
	await act(async () => {
		fireMapEvent("onIdle", {});
	});

	// Assert
	expect(gliding).toBeNull();
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenLastCalledWith(
		{ x: 300, y: 200 },
		expect.anything(),
	);
	expect(tooltip().getByText("South")).toBeVisible();
});

test("an idle while the button is held opens no tooltip", async () => {
	// Arrange
	await openTips();
	await hover("buses", named("buses", "North"));
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "North"), layer: { id: "buses" } },
	]);

	// Act
	act(() => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
		fireMapEvent("onIdle", {});
	});

	// Assert
	expect(screen.queryByRole("tooltip")).toBeNull();
	expect(mapDouble.ref.queryRenderedFeatures).not.toHaveBeenCalled();
});

test("a click released while the map glides shows, at the next idle, the tooltip of what lies under the release point", async () => {
	// Arrange
	await openTips();
	await hover("buses", named("buses", "North"), { x: 100, y: 100 });
	const south = named("buses", "South");
	mapDouble.ref.queryRenderedFeatures.mockImplementation((point) =>
		(point as { x: number }).x === 300
			? [{ ...south, layer: { id: "buses" } }]
			: [],
	);

	// Act
	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(true);
	act(() => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
		fireMapEvent("onMoveStart", {});
		fireMapEvent("onMouseUp", {
			point: { x: 300, y: 200 },
			originalEvent: { buttons: 0 },
		});
	});
	const gliding = screen.queryByRole("tooltip");
	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(false);
	await act(async () => {
		fireMapEvent("onIdle", {});
	});

	// Assert
	expect(gliding).toBeNull();
	expect(tooltip().getByText("South")).toBeVisible();
});

test("a dot's count and a transformer's symbol are hovered as their bus and their transformer", async () => {
	// Arrange
	await openTips();
	const symbol = features("branch-symbols").find(
		(f) => f.properties.glyph === "transformer",
	);

	// Act
	act(() => {
		fireMapEvent("onMouseMove", {
			point: { x: 100, y: 100 },
			features: [
				{ ...symbol, layer: { id: "transformer-symbols" } },
				{ ...named("branches", "n-c"), layer: { id: "branch-lines" } },
			],
			originalEvent: { buttons: 0 },
		});
	});
	const transformer = tooltip().getByText("Rating").nextSibling?.textContent;
	const title = screen.getByRole("tooltip").firstChild?.textContent;
	await hover("bus-dot-labels", named("buses", "South"));

	// Assert
	expect([title, transformer]).toEqual(["t", "300 MVA"]);
	expect(tooltip().getByText("South")).toBeVisible();
	expect(mapDouble.props?.interactiveLayerIds).toEqual(
		expect.arrayContaining(["bus-dot-labels", "transformer-symbols"]),
	);
});

test("in a short pane the tooltip is kept to the room on its side of the pointer", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
	await openTips();

	// Act
	await hover("markers", marker("Capital", "generator"), { x: 100, y: 100 });
	const below = room();
	await hover("markers", marker("Capital", "generator"), { x: 100, y: 250 });

	// Assert
	expect(below).toBe("201px");
	expect(room()).toBe("231px");
});

test("a tall tooltip opens on the side with more room in the window, kept to it", async () => {
	// Arrange
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
		function (this: HTMLElement) {
			return this === document.documentElement ? 800 : 320;
		},
	);
	const card = (element: HTMLElement) =>
		element.firstElementChild?.getAttribute("role") === "tooltip";
	vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
		function (this: HTMLElement) {
			return card(this) ? 150 : 0;
		},
	);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
		function (this: HTMLElement) {
			return card(this) ? 300 : 0;
		},
	);
	await openTips();

	// Act
	await hover("markers", marker("Capital", "generator"), { x: 100, y: 250 });

	// Assert
	expect(placed()[0]).toBe("bottom");
	expect(room()).toBe("531px");
});

test("a link's arrow is hovered as its link", async () => {
	// Arrange
	await openTips();
	const arrow = features("branch-symbols").find(
		(f) => f.properties.glyph === "arrow" && f.properties.name === "hvdc",
	);

	// Act
	await hover("link-arrows", arrow);

	// Assert
	expect(tooltip().getByText("hvdc")).toBeVisible();
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("DC");
	expect(mapDouble.props?.interactiveLayerIds).toEqual(
		expect.arrayContaining(["link-arrows"]),
	);
});

const NOMINAL = networkMap({
	buses: [
		{ name: "Feeder", x: 10, y: 54, v_nom: 1.5 },
		{ name: "Twin", x: 12, y: 50, v_nom: 1.5 },
		{ name: "Twin DC", x: 12, y: 50, carrier: "DC", v_nom: 0 },
	],
	loads: [
		{ name: "a", bus: "Feeder", p_set: 0.1 },
		{ name: "b", bus: "Feeder", p_set: 0.2 },
		{ name: "c", bus: "Feeder", p_set: -0.3 },
	],
});

test("a fractional voltage keeps its fraction, alone and at a shared spot, and an unset one reads 0 kV", async () => {
	// Arrange
	serveMap(NOMINAL);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover("buses", named("buses", "Feeder"));
	const alone = tooltip().getByText("Voltage").nextSibling?.textContent;
	await hover("buses", named("buses", "Twin"));

	// Assert
	expect(alone).toBe("1.5 kV");
	expect(tooltip().getByText("Twin").nextSibling).toHaveTextContent(
		"AC · 1.5 kV",
	);
	expect(tooltip().getByText("Twin DC").nextSibling).toHaveTextContent(
		"DC · 0 kV",
	);
});

test("loads that sum to float noise hide the average load", async () => {
	// Arrange
	serveMap(NOMINAL);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	await hover("buses", named("buses", "Feeder"));

	// Assert
	expect(tooltip().queryByText("Avg load")).toBeNull();
});

async function openShowOnMap() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Show on map" }),
	);
	return within(await screen.findByRole("dialog", { name: "Show on the map" }));
}

const markerTypes = () =>
	features("markers").map((f) =>
		f.properties.glyph === "storage_unit" && f.properties.outline
			? "store"
			: String(f.properties.glyph),
	);

test("Show on map holds one toggle per type in the table's order, then Bus names, every one on", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Act
	const popover = await openShowOnMap();

	// Assert
	const toggles = popover.getAllByRole("checkbox");
	expect(toggles.map((toggle) => toggle.closest("label")?.textContent)).toEqual(
		[
			"Buses",
			"Lines",
			"Links",
			"Transformers",
			"Generators",
			"Loads",
			"Storage units",
			"Stores",
			"Bus names",
		],
	);
	for (const toggle of toggles) expect(toggle).toBeChecked();
	expect(popover.queryByRole("button", { name: "Reset" })).toBeNull();
});

test.each([
	[
		"Buses",
		() => features("buses").map((f) => f.properties.shown),
		[false, false, false],
	],
	["Lines", () => sourceNames("branches"), ["t"]],
	["Transformers", () => sourceNames("branches"), ["n-c"]],
	["Links", () => sourceNames("links"), []],
	["Generators", markerTypes, ["load", "storage_unit", "store"]],
	["Loads", markerTypes, ["generator", "storage_unit", "store"]],
	["Storage units", markerTypes, ["generator", "load", "store"]],
	["Stores", markerTypes, ["generator", "load", "storage_unit"]],
	[
		"Bus names",
		() => features("buses").map((f) => f.properties.label),
		["", "", ""],
	],
])("unticking %s hides it from the map", async (label, drawn, expected) => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();

	// Act
	await userEvent.click(popover.getByRole("checkbox", { name: label }));

	// Assert
	expect(popover.getByRole("checkbox", { name: label })).not.toBeChecked();
	expect(drawn()).toEqual(expected);
});

test("unticking Buses hides the bubbles, and unticking every branch type hides the merged lines", async () => {
	// Arrange
	mapDouble.camera.zoom = 5.4;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	expect(features("bubbles")).not.toEqual([]);
	expect(features("merged")).not.toEqual([]);
	const popover = await openShowOnMap();

	// Act
	await userEvent.click(popover.getByRole("checkbox", { name: "Buses" }));
	await userEvent.click(popover.getByRole("checkbox", { name: "Lines" }));

	// Assert
	expect(features("bubbles")).toEqual([]);
	expect(features("buses").some((f) => f.properties.shown)).toBe(false);
	expect(features("merged")).toEqual([]);
});

test("Reset appears once a type is hidden and shows every type again", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("checkbox", { name: "Lines" }));
	await userEvent.click(popover.getByRole("checkbox", { name: "Loads" }));

	// Act
	await userEvent.click(popover.getByRole("button", { name: "Reset" }));

	// Assert
	for (const toggle of popover.getAllByRole("checkbox"))
		expect(toggle).toBeChecked();
	expect(popover.queryByRole("button", { name: "Reset" })).toBeNull();
	expect(sourceNames("branches")).toEqual(["n-c", "t"]);
	expect(markerTypes()).toContain("load");
});

test("Only shows just that type", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();

	// Act
	await userEvent.click(popover.getByRole("button", { name: "Only Links" }));

	// Assert
	const ticked = popover
		.getAllByRole("checkbox")
		.filter((toggle) => toggle.getAttribute("aria-checked") === "true")
		.map((toggle) => toggle.closest("label")?.textContent);
	expect(ticked).toEqual(["Links"]);
	expect(sourceNames("links")).toEqual(["hvdc"]);
	expect(features("buses").map((f) => f.properties)).toEqual(
		Array.from({ length: 3 }, () =>
			expect.objectContaining({ shown: false, label: "" }),
		),
	);
	expect(sourceNames("branches")).toEqual([]);
	expect(features("markers")).toEqual([]);
});

test("the toggles are not remembered: the map shows every type on the next visit", async () => {
	// Arrange
	overviewReads();
	serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	const popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("checkbox", { name: "Lines" }));
	await userEvent.keyboard("{Escape}");

	// Act
	await act(async () => router.navigate({ href: NETWORK }));
	await act(async () => router.navigate({ href: `${NETWORK}/map` }));
	await screen.findByTestId("map");

	// Assert
	expect(sourceNames("branches")).toEqual(["n-c", "t"]);
	for (const toggle of (await openShowOnMap()).getAllByRole("checkbox"))
		expect(toggle).toBeChecked();
});

test.each([
	["Show on map", "Show on the map"],
	["Legend", "Legend"],
])(
	"in Full view %s opens inside the full view, and Esc closes only it",
	async (button, dialog) => {
		// Arrange
		serveMap(AURELIA);
		await renderWithRouter({ initialLocation: `${NETWORK}/map` });
		await userEvent.click(
			await screen.findByRole("button", { name: "Full view" }),
		);

		// Act
		await userEvent.click(screen.getByRole("button", { name: button }));
		const popover = await screen.findByRole("dialog", { name: dialog });
		const inside = screen
			.getByRole("dialog", { name: "Map, full view" })
			.contains(popover);
		await userEvent.keyboard("{Escape}");

		// Assert
		expect(inside).toBe(true);
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: dialog })).toBeNull(),
		);
		expect(
			screen.getByRole("dialog", { name: "Map, full view" }),
		).toBeVisible();
	},
);

async function openLegend(map: MapData) {
	serveMap(map);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(await screen.findByRole("button", { name: "Legend" }));
	return within(await screen.findByRole("dialog", { name: "Legend" }));
}

const legendRows = (
	legend: Awaited<ReturnType<typeof openLegend>>,
	heading: string,
) =>
	legend
		.getAllByRole("listitem")
		.filter(
			(item) =>
				item.closest("section")?.querySelector("h3")?.textContent === heading,
		)
		.map((item) => item.textContent);

test("the Legend lists the types this network has, with their counts, on the map and at each bus", async () => {
	// Act
	const legend = await openLegend(AURELIA);

	// Assert
	expect(legendRows(legend, "On the map")).toEqual([
		"Bus4",
		"Line1",
		"Link1",
		"Transformer1",
	]);
	expect(legendRows(legend, "At each bus")).toEqual([
		"Generator1",
		"Load1",
		"Storage unit1",
		"Store1",
	]);
	expect(legend.getByText("Line").closest("li")).toHaveAttribute(
		"title",
		"AC lines; thicker lines carry more (s_nom)",
	);
});

test("the Legend leaves out the types a network lacks, and explains bubbles even on a network too small to cluster", async () => {
	// Act
	const legend = await openLegend(UK);

	// Assert
	expect(legendRows(legend, "On the map")).toEqual(["Bus5", "Line1"]);
	expect(legend.queryByRole("heading", { name: "At each bus" })).toBeNull();
	expect(legend.queryByRole("heading", { name: "Carriers" })).toBeNull();
	expect(
		legend.getByText("Bubble = nearby buses, sized by installed MW"),
	).toBeVisible();
});

const CARRIERS = networkMap({
	buses: [{ name: "North", x: 10, y: 54, carrier: "AC" }],
	generators: ["coal", "gas", "nuclear", "oil", "solar", "wind", "hydro"].map(
		(carrier, i) => ({
			name: carrier,
			bus: "North",
			carrier,
			p_nom: 100 * (i + 1),
		}),
	),
	links: [
		{ name: "dc", bus0: "North", bus1: "North", carrier: "DC", p_nom: 1 },
	],
	carriers: [
		"AC",
		"DC",
		"coal",
		"gas",
		"hydro",
		"nuclear",
		"oil",
		"solar",
		"unused",
		"wind",
	].map((name) => ({
		name,
		color: "#888888",
		nice_name: name === "wind" ? "Onshore wind" : null,
	})),
});

test("the Legend ranks the carriers in use by capacity, shows six, and Show all adds a search", async () => {
	// Arrange
	const legend = await openLegend(CARRIERS);

	// Assert
	expect(legendRows(legend, "Carriers")).toEqual([
		"hydro",
		"Onshore wind",
		"solar",
		"oil",
		"nuclear",
		"gas",
	]);

	// Act
	await userEvent.click(legend.getByRole("button", { name: "Show all 9" }));

	// Assert
	expect(legendRows(legend, "Carriers")).toHaveLength(9);
	expect(legend.queryByText("unused")).toBeNull();
	const search = legend.getByRole("searchbox", { name: "Search carriers" });
	expect(search).toHaveAttribute("placeholder", "Search 9 carriers");
	expect(search).toHaveFocus();

	// Act
	await userEvent.type(search, "wind");

	// Assert
	expect(legendRows(legend, "Carriers")).toEqual(["Onshore wind"]);

	// Act
	await userEvent.clear(search);
	await userEvent.type(search, "zzz");

	// Assert
	expect(legend.getByText("No carrier matches")).toBeVisible();

	// Act
	await userEvent.click(legend.getByRole("button", { name: "Show fewer" }));

	// Assert
	expect(legendRows(legend, "Carriers")).toHaveLength(6);
	expect(legend.queryByRole("searchbox")).toBeNull();
});

test("with the cursor in the Legend's search, Ctrl+K opens the palette with its box focused, and Esc closes only the palette", async () => {
	// Arrange
	const legend = await openLegend(CARRIERS);
	await userEvent.click(legend.getByRole("button", { name: "Show all 9" }));
	const search = legend.getByRole("searchbox", { name: "Search carriers" });
	await userEvent.type(search, "wind");

	// Act
	await userEvent.keyboard("{Control>}k{/Control}");

	// Assert
	const palette = within(
		await screen.findByRole("dialog", { name: "Command palette" }),
	);
	expect(palette.getByRole("combobox", { name: "Search" })).toHaveFocus();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Command palette" }),
		).toBeNull(),
	);
	expect(screen.getByRole("dialog", { name: "Legend" })).toBeVisible();
	expect(search).toHaveValue("wind");
	await waitFor(() => expect(search).toHaveFocus());
	expect(screen.getByRole("link", { name: "Map" })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test("Ctrl+K in Full view opens no palette and leaves Full view open", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);

	// Act
	await userEvent.keyboard("{Control>}k{/Control}");

	// Assert
	expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("the Legend paints no carrier colour that refers to a variable", async () => {
	// Act
	const legend = await openLegend(
		networkMap({
			buses: [{ name: "North", x: 10, y: 54 }],
			generators: [{ name: "g", bus: "North", carrier: "gas", p_nom: 1 }],
			carriers: [
				{ name: "gas", color: "var(--x, url(https://example.test/a.png))" },
			],
		}),
	);

	// Assert
	const swatch = legend
		.getByText("gas")
		.closest("li")
		?.querySelector<HTMLElement>("span > span");
	expect(swatch?.getAttribute("style")).toBeNull();
});

test("Only Bus names keeps every name on the map and draws no bus glyph or dot", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();

	// Act
	await userEvent.click(
		popover.getByRole("button", { name: "Only Bus names" }),
	);

	// Assert
	expect(features("buses").map((f) => f.properties)).toEqual(
		["North", "Capital", "South"].map((label) =>
			expect.objectContaining({ label, shown: false }),
		),
	);
	const layer = (id: string) =>
		mapDouble.layers.get(id) as {
			filter: unknown;
			paint: Record<string, unknown>;
		};
	expect(layer("bus-dots").filter).toEqual([
		"all",
		["get", "shown"],
		["!", ["get", "full"]],
		["!", ["get", "kept"]],
	]);
	expect(layer("buses").paint["icon-opacity"]).toEqual([
		"case",
		["get", "shown"],
		["get", "fade"],
		0,
	]);
});

test("a hidden bus's name opens no tooltip", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("checkbox", { name: "Buses" }));
	await userEvent.keyboard("{Escape}");

	// Act
	await hover("buses", named("buses", "North"));

	// Assert
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("the Legend's carrier counts read in the app's number format", async () => {
	// Arrange
	const many = Array.from({ length: 1200 }, (_, i) => `c${i}`);
	const legend = await openLegend(
		networkMap({
			buses: [{ name: "North", x: 10, y: 54 }],
			generators: many.map((carrier) => ({
				name: carrier,
				bus: "North",
				carrier,
				p_nom: 1,
			})),
			carriers: many.map((name) => ({ name, color: "#888888" })),
		}),
	);

	// Act
	const showAll = legend.getByRole("button", { name: "Show all 1,200" });
	await userEvent.click(showAll);

	// Assert
	expect(legend.getByRole("searchbox")).toHaveAttribute(
		"placeholder",
		"Search 1,200 carriers",
	);
});

test("Show on map draws Stores as the outlined storage pill the map uses", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Act
	const popover = await openShowOnMap();

	// Assert
	const path = popover
		.getByRole("checkbox", { name: "Stores" })
		.closest("label")
		?.querySelector('svg[viewBox="0 0 12 12"] path');
	expect(path).toHaveAttribute("fill", "none");
	expect(path?.getAttribute("class")).toContain("stroke-type-store");
});

test("Esc closes Full view after a basemap failure replaces a map that had focus", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const canvas = screen.getByTestId("map");
	canvas.tabIndex = 0;
	canvas.focus();

	// Act
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("an earlier version's map is kept after it has gone unused past the cache's timer", async () => {
	// Arrange
	onTestFinished(() => {
		vi.useRealTimers();
	});
	const requested = serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1/map`,
	});
	await screen.findByTestId("map");
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v0/map` }),
	);
	await screen.findByTestId("map");

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
	vi.useRealTimers();
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v1/map` }),
	);
	await screen.findByTestId("map");

	// Assert
	expect(
		requested.filter((url) => url.searchParams.get("version") === "v1"),
	).toHaveLength(1);
});

test("a branch's and a link's hover band sit on their offset strokes", async () => {
	// Arrange
	serveMap(AURELIA);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	const offset = (id: string) =>
		(mapDouble.layers.get(id) as { paint: Record<string, unknown> }).paint[
			"line-offset"
		];
	expect(offset("branch-hits")).toEqual(offset("branch-lines"));
	expect(offset("link-hits")).toEqual(offset("link-lines"));
	expect(offset("branch-lines")).toEqual(["get", "offsetInPixels"]);
});

test("the map's pane never scrolls, so a tooltip that sticks out cannot add a scrollbar that resizes the map", async () => {
	// Arrange
	serveMap(networkMap({ buses: [{ name: "North", x: 10, y: 54 }] }));

	// Act
	await openMap();

	// Assert
	const scroller = document.getElementById("map-pane")?.firstElementChild;
	expect(scroller).toBeInstanceOf(HTMLElement);
	expect((scroller as HTMLElement).style.overflow).toBe("hidden");
});

// Usage events

const sent = (track: ReturnType<typeof startUserpilot>, name: string) =>
	track.mock.calls.filter(([event]) => event === name);

test("Show on map sends map_layers_changed once as it closes, for the last layer changed", async () => {
	// Arrange
	const track = startUserpilot();
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("checkbox", { name: "Links" }));
	await userEvent.click(popover.getByRole("checkbox", { name: "Bus names" }));
	expect(sent(track, "map_layers_changed")).toEqual([]);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(sent(track, "map_layers_changed")).toEqual([
			["map_layers_changed", { layer: "bus_names", shown: "no" }],
		]),
	);
});

test("Only sends map_layers_changed for the layer kept, and Reset sends none", async () => {
	// Arrange
	const track = startUserpilot();
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	let popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("button", { name: "Only Links" }));

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Show on the map" }),
		).toBeNull(),
	);
	popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("button", { name: "Reset" }));
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Show on the map" }),
		).toBeNull(),
	);
	expect(sent(track, "map_layers_changed")).toEqual([
		["map_layers_changed", { layer: "links", shown: "yes" }],
	]);
});

test("opening the Legend sends map_legend_opened", async () => {
	// Arrange
	const track = startUserpilot();

	// Act
	await openLegend(AURELIA);

	// Assert
	expect(sent(track, "map_legend_opened")).toEqual([["map_legend_opened"]]);
});

test("Full view sends full_view_toggled for the button, the bar's Exit and Escape", async () => {
	// Arrange
	const track = startUserpilot();
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const enter = async () =>
		userEvent.click(
			await screen.findByRole("button", { name: "Full view", pressed: false }),
		);

	// Act
	await enter();
	await userEvent.click(
		screen.getByRole("button", { name: "Full view", pressed: true }),
	);
	await enter();
	await userEvent.click(screen.getByRole("button", { name: "Exit full view" }));
	await enter();
	await userEvent.keyboard("{Escape}");

	// Assert
	const map = { where: "map" };
	expect(sent(track, "full_view_toggled")).toEqual([
		["full_view_toggled", { open: "yes", ...map, via: "button" }],
		["full_view_toggled", { open: "no", ...map, via: "button" }],
		["full_view_toggled", { open: "yes", ...map, via: "button" }],
		["full_view_toggled", { open: "no", ...map, via: "exit_bar" }],
		["full_view_toggled", { open: "yes", ...map, via: "button" }],
		["full_view_toggled", { open: "no", ...map, via: "escape" }],
	]);
});
