import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMapMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import type { ResourceType } from "maplibre-gl";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
	BASEMAP_INK,
	BASEMAP_STYLE,
	FIT_MAX_ZOOM,
	MAP_FONT_BOLD,
	MAX_ZOOM,
	TOOLTIP_ROOM_PX,
} from "@/features/map/constants";
import { clusterIndex } from "@/features/map/draw-zoom";
import { MapPage } from "@/features/map/map-page";
import { drawNetwork } from "@/features/map/network";
import {
	type DrawnFeature,
	features,
	fireMapEvent,
	mapDouble,
	named,
} from "@/test/maplibre";
import {
	NETWORK,
	networkMap,
	serveMap,
	serveNetwork,
} from "@/test/network-map";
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
	const requested = serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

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

test("from zoom 7 to 12 a bus and its markers grow up to 1.6 times and the markers fan out to 2.2 times as far, the selection ring growing with the bus", async () => {
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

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
		1,
		12,
		1.6,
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
	).toEqual([13, 13, 14.2, 19]);
});

test("an earlier version's map is read at that version", async () => {
	const requested = serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1/map` });

	expect(await screen.findByTestId("map")).toBeVisible();
	expect(requested.map((url) => url.searchParams.get("version"))).toEqual([
		"v1",
	]);
});

test("the map opens on the light basemap fitted to the network, no closer than zoom 8, and zooms no closer than 14", async () => {
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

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

test("in dark mode the map opens on the dark basemap", async () => {
	localStorage.setItem("vite-ui-theme", "dark");
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.dark);
});

test("the basemap is quietened in the current theme's colours as it loads", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const style = {
		version: 8 as const,
		sources: {},
		layers: [{ id: "background", type: "background" as const }],
	};
	const transform = mapDouble.props?.transformStyle;

	const light = transform?.(undefined, style);
	act(() => document.documentElement.classList.add("dark"));
	const dark = transform?.(undefined, style);

	expect(light?.layers[0]?.paint).toEqual({
		"background-color": BASEMAP_INK.light.land,
	});
	expect(dark?.layers[0]?.paint).toEqual({
		"background-color": BASEMAP_INK.dark.land,
	});
});

test("Zoom in, Zoom out and Fit to network move the map, Fit stopping at zoom 8", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	await userEvent.click(await screen.findByRole("button", { name: "Zoom in" }));
	await userEvent.click(screen.getByRole("button", { name: "Zoom out" }));
	await userEvent.click(screen.getByRole("button", { name: "Fit to network" }));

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
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	expect(await screen.findByText("1 bus not shown")).toBeVisible();
});

test("several buses without coordinates are counted in the plural", async () => {
	serveMap(
		networkMap({
			buses: [
				{ name: "a", x: 1, y: 50 },
				{ name: "b", x: 0, y: 0 },
				{ name: "c", x: 500, y: 0 },
			],
		}),
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	expect(await screen.findByText("2 buses not shown")).toBeVisible();
});

test("a network without buses says so instead of drawing a map", async () => {
	serveMap(networkMap({}));

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	expect(await screen.findByText("This network has no buses")).toBeVisible();
	expect(screen.queryByTestId("map")).toBeNull();
});

test("a network whose buses all lack coordinates says so instead of drawing a map", async () => {
	serveMap(networkMap({ buses: [{ name: "a" }, { name: "b", x: 0, y: 0 }] }));

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	expect(
		await screen.findByText("This network's buses have no coordinates"),
	).toBeVisible();
	expect(screen.queryByTestId("map")).toBeNull();
});

test("a framework without a map says maps are for PyPSA networks, with the server's detail", async () => {
	server.use(
		http.get("*/projects/:project/networks/:name/map", () =>
			HttpResponse.json(
				{
					type: "/problems/map-not-supported",
					title: "Map not supported",
					status: 422,
					detail: "Calliope networks have no map.",
				},
				{ status: 422 },
			),
		),
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	expect(
		await screen.findByText("Maps are available for PyPSA networks"),
	).toBeVisible();
	expect(screen.getByText("Calliope networks have no map.")).toBeVisible();
});

test("a failed read offers Try again, which reads the map again", async () => {
	let failing = true;
	let reads = 0;
	server.use(
		http.get("*/projects/:project/networks/:name/map", () => {
			reads += 1;
			return failing
				? HttpResponse.json(
						{ type: "about:blank", title: "Boom", status: 500 },
						{ status: 500 },
					)
				: HttpResponse.json(AURELIA);
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const retry = await screen.findByRole("button", { name: "Try again" });
	failing = false;

	await userEvent.click(retry);

	expect(await screen.findByTestId("map")).toBeVisible();
	expect(reads).toBe(2);
});

test("a basemap that fails to load leaves the network on a plain background with Retry", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	act(() => fireMapEvent("onError", { error: new Error("style failed") }));

	expect(screen.getByRole("status")).toHaveTextContent("Map tiles didn't load");
	expect(mapDouble.props?.mapStyle).not.toHaveProperty("glyphs");
	expect(typeof mapDouble.props?.mapStyle).toBe("object");
	expect(sourceNames("buses")).toEqual(["North", "Capital", "South"]);
});

test("a device without WebGL2 says it can't draw the map, with no Retry", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const error = Object.assign(new Error("WebGL2 is required"), {
		name: "GPUInitializationError",
	});

	act(() => fireMapEvent("onError", { error }));

	expect(screen.getByText("This device can't draw the map")).toBeVisible();
	expect(screen.getByText(/hardware acceleration/)).toBeVisible();
	expect(screen.queryByTestId("map")).toBeNull();
	expect(screen.queryByText("Map tiles didn't load")).toBeNull();
	expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("Retry mounts the basemap again", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	const mounts = mapDouble.mounts;

	await userEvent.click(screen.getByRole("button", { name: "Retry" }));

	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
	expect(mapDouble.mounts).toBeGreaterThan(mounts);
});

test("a map read slower than the pending delay builds the map once", async () => {
	server.use(
		getGetNetworkMapMockHandler(async () => {
			await delay(450);
			return AURELIA;
		}),
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	await act(() => delay(400));

	expect(mapDouble.mounts).toBe(1);
});

test("a basemap that fails to load on a change of theme falls back with Retry", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));
	onTestFinished(() => document.documentElement.classList.remove("dark"));
	act(() => document.documentElement.classList.add("dark"));
	const error = Object.assign(new Error("style failed"), {
		url: BASEMAP_STYLE.dark,
	});

	act(() => fireMapEvent("onError", { error }));

	expect(screen.getByRole("status")).toHaveTextContent("Map tiles didn't load");
	expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("a basemap tile that fails after load shows Retry and keeps the basemap", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));
	const mounts = mapDouble.mounts;
	const error = Object.assign(new Error("Failed to fetch"), {
		url: "https://tiles.openfreemap.org/planet/20251119/10/544/335.pbf",
	});

	act(() => fireMapEvent("onError", { error }));

	expect(screen.getByRole("status")).toHaveTextContent("Map tiles didn't load");
	expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
	expect(mapDouble.mounts).toBe(mounts);
});

test("an error from elsewhere after the basemap has loaded shows nothing", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));

	act(() => fireMapEvent("onError", { error: new Error("layer failed") }));

	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
});

test("Retry after a tile failure clears the pill and mounts the basemap again", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onLoad", {}));
	const error = Object.assign(new Error("Failed to fetch"), {
		url: "https://tiles.openfreemap.org/planet/20251119/10/544/335.pbf",
	});
	act(() => fireMapEvent("onError", { error }));
	const mounts = mapDouble.mounts;

	await userEvent.click(screen.getByRole("button", { name: "Retry" }));

	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(mapDouble.mounts).toBeGreaterThan(mounts);
});

test("links dash 5 px on and 4 px off at any width", async () => {
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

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
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const mounts = mapDouble.mounts;

	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);

	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Exit full view" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Full view" })).toBeNull();

	await userEvent.keyboard("{Escape}");

	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
	expect(screen.getByRole("button", { name: "Full view" })).toBeVisible();
	expect(mapDouble.mounts).toBe(mounts);
});

test("the map's icon buttons name themselves in a tooltip, inside Full view too", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const dialog = screen.getByRole("dialog", { name: "Map, full view" });

	await userEvent.hover(
		within(dialog).getByRole("button", { name: "Zoom in" }),
	);

	expect(await within(dialog).findByText("Zoom in")).toBeVisible();
	expect(
		within(dialog).getByRole("button", { name: "Zoom in" }),
	).not.toHaveAttribute("title");
});

test("the map names its own controls through the app's translations", async () => {
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	expect(mapDouble.props?.locale).toEqual({
		"Map.Title": "Map",
		"AttributionControl.ToggleAttribution": "Toggle attribution",
		"AttributionControl.MapFeedback": "Map feedback",
	});
});

test("the plain background drawn after a basemap failure stays the same style across renders", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	const fallback = mapDouble.props?.mapStyle;

	await userEvent.click(screen.getByRole("button", { name: "Full view" }));

	expect(mapDouble.props?.mapStyle).toBe(fallback);
});

test("the map's own text is set in bold Figtree, falling back to the style's glyphs", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	const texts = [...mapDouble.layers.values()].flatMap((layer) => {
		const layout = (layer as { layout?: Record<string, unknown> }).layout;
		return layout?.["text-field"] === undefined ? [] : [layout["text-font"]];
	});
	const glyphs = mapDouble.props?.transformRequest?.(
		`https://example.test/fonts/${MAP_FONT_BOLD},Noto Sans Bold/0-255.pbf`,
		"Glyphs" as ResourceType,
	);

	expect(texts.length).toBeGreaterThan(0);
	for (const font of texts)
		expect(font).toEqual([MAP_FONT_BOLD, "Noto Sans Bold"]);
	expect(glyphs).toEqual({
		url: "https://example.test/fonts/Noto Sans Bold/0-255.pbf",
	});
});

test("a change of theme draws the map in the stylesheet's dark type colours", async () => {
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

	await act(async () => {
		root.classList.add("dark");
	});

	expect(light).toEqual({
		bus: "node|#475569|fill",
		transformer: "transformer|#b06a3e|fill",
		link: "#1f8a80",
	});
	expect(layout("buses")["icon-image"]).toBe("node|#94a3b8|fill");
	expect(layout("transformer-symbols")["icon-image"]).toBe(
		"transformer|#d3895a|fill",
	);
	expect(paint("link-lines")["line-color"]).toBe("#3fb5a9");
});

test("the map draws a layer's image when it first asks for it, and nothing for an unknown id", async () => {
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
		(mapDouble.layers.get("buses") as { layout: Record<string, unknown> })
			.layout["icon-image"],
	);

	resolve(busImage);
	resolve("no-such-glyph|#000|fill");

	expect(mapDouble.instance.addImage).toHaveBeenCalledTimes(1);
	expect(mapDouble.instance.addImage).toHaveBeenCalledWith(busImage, image, {
		pixelRatio: 2,
	});
});

test("a network read that fails offers Try again instead of a blank page", async () => {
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

	await userEvent.click(retry);

	expect(await screen.findByTestId("map")).toBeVisible();
});

test("a network without a version id has its current map read", async () => {
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({ name: "zonal", version_id: null }),
		),
	);
	const requested = serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	expect(await screen.findByTestId("map")).toBeVisible();
	expect(requested.map((url) => url.searchParams.has("version"))).toContain(
		false,
	);
});

test("Full view takes focus, so Esc closes it when its trigger never took focus", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const trigger = await screen.findByRole("button", { name: "Full view" });

	fireEvent.click(trigger);
	await userEvent.keyboard("{Escape}");

	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
	expect(trigger).toHaveFocus();
});

test.each([
	"Project gb, switch project",
	"Network zonal, switch network",
	"Version 1, open versions",
])(
	"the %s menu opens inside Full view, and Esc closes only the menu",
	async (crumb) => {
		serveMap(AURELIA);
		await renderWithRouter({ initialLocation: `${NETWORK}/map` });
		await userEvent.click(
			await screen.findByRole("button", { name: "Full view" }),
		);
		const view = screen.getByRole("dialog", { name: "Map, full view" });

		await userEvent.click(
			await within(view).findByRole("button", { name: crumb }),
		);
		await within(view).findByRole("menu");
		await userEvent.keyboard("{Escape}");

		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(
			screen.getByRole("dialog", { name: "Map, full view" }),
		).toBeVisible();
	},
);

test("Esc closes Full view after a click on its bar's text", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const view = screen.getByRole("dialog", { name: "Map, full view" });

	await userEvent.click(within(view).getByText("Map", { selector: "span" }));
	await userEvent.keyboard("{Escape}");

	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("Tab stays inside Full view, and Esc then returns focus to its trigger", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const trigger = await screen.findByRole("button", { name: "Full view" });
	await userEvent.click(trigger);
	const view = screen.getByRole("dialog", { name: "Map, full view" });
	const outside: (Element | null)[] = [];

	for (let press = 0; press < 20; press += 1) {
		await userEvent.tab({ shift: press >= 10 });
		if (!view.contains(document.activeElement))
			outside.push(document.activeElement);
	}
	await userEvent.keyboard("{Escape}");

	expect(outside).toEqual([]);
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
	expect(screen.getByRole("button", { name: "Full view" })).toHaveFocus();
});

test("Esc closes Full view after Retry, which leaves with the pill", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	screen.getByRole("button", { name: "Retry" }).focus();

	await userEvent.keyboard("{Enter}");
	await userEvent.keyboard("{Escape}");

	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("a new version mid-visit swaps in its map without closing Full view or refitting", async () => {
	let version = "v2";
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({ name: "zonal", version_id: version }),
		),
		getGetNetworkMapMockHandler(({ request }) => {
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

	version = "v3";
	await act(() =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	await vi.waitFor(() =>
		expect(sourceNames("buses")).toEqual(["North", "East"]),
	);
	expect(mapDouble.mounts).toBe(mounts);
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("in a small pane the map fits with padding that leaves it room", async () => {
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	await userEvent.click(screen.getByRole("button", { name: "Fit to network" }));

	const opening = mapDouble.props?.initialViewState?.fitBoundsOptions
		?.padding as { top: number; bottom: number; left: number; right: number };
	const fit = mapDouble.ref.fitBounds.mock.calls[0]?.[1].padding;
	for (const padding of [opening, fit]) {
		expect(padding.top + padding.bottom).toBeLessThan(120);
		expect(padding.left + padding.right).toBeLessThan(200);
	}
});

test("in a large pane the map fits with the design's padding", async () => {
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1440);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	expect(mapDouble.props?.initialViewState?.fitBoundsOptions?.padding).toEqual({
		top: 90,
		bottom: 60,
		left: 120,
		right: 120,
	});
});

test("an earlier version's map is read once, however long the visit", async () => {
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

	await act(() => router.navigate({ href: `${NETWORK}/versions/v0/map` }));
	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));
	await screen.findByTestId("map");

	expect(
		requested.filter((url) => url.searchParams.get("version") === "v1"),
	).toHaveLength(1);
});

test("the current map of a network without a version id is read again once stale", async () => {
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

	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));
	await act(() => router.navigate({ href: `${NETWORK}/map` }));

	await vi.waitFor(() =>
		expect(
			requested.filter((url) => !url.searchParams.has("version")),
		).toHaveLength(2),
	);
});

test("another network opens fitted to its own buses, not the last one's", async () => {
	server.use(
		getGetNetworkMapMockHandler(({ params }) =>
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

	await act(() => router.navigate({ href: "/projects/gb/networks/other/map" }));

	await vi.waitFor(() => expect(sourceNames("buses")).toEqual(["West", "Far"]));
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[-3, 40],
		[-1, 42],
	]);
});

test("the tile failure is announced in a status that is there before it fails", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const status = screen.getByRole("status");

	act(() => fireMapEvent("onError", { error: new Error("style failed") }));

	expect(status).toHaveTextContent("Map tiles didn't load");
	expect(
		screen.getByRole("button", { name: "Retry" }).closest("[role=status]"),
	).toBeNull();
});

test("the map cannot be rotated by keyboard or a two-finger twist", async () => {
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	expect(mapDouble.instance.keyboard.disableRotation).toHaveBeenCalled();
	expect(mapDouble.instance.touchZoomRotate.disableRotation).toHaveBeenCalled();
});

test("each earlier version opens fitted to its own buses, cached or not", async () => {
	server.use(
		getGetNetworkMapMockHandler(({ request }) =>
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

	await act(() => router.navigate({ href: `${NETWORK}/versions/v0/map` }));

	await vi.waitFor(() => expect(sourceNames("buses")).toEqual(["West", "Far"]));
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[-3, 40],
		[-1, 42],
	]);

	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));

	await vi.waitFor(() =>
		expect(sourceNames("buses")).toEqual(["North", "Capital", "South"]),
	);
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[10, 48],
		[11.5, 54],
	]);
});

test("a marker's count badge reads the count in the app's number format", async () => {
	serveMap(
		networkMap({
			buses: [{ name: "North", x: 10, y: 54 }],
			generators: Array.from({ length: 1200 }, (_, i) => ({
				name: `g${i}`,
				bus: "North",
				carrier: "wind",
			})),
		}),
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	const { data } = mapDouble.sources.get("markers") as unknown as {
		data: { features: { properties: { label: string } }[] };
	};
	expect(data.features[0]?.properties.label).toBe("1,200");
	const counts = mapDouble.layers.get("marker-counts") as {
		layout: Record<string, unknown>;
	};
	expect(counts.layout["text-field"]).toEqual(["get", "label"]);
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
	mapDouble.camera.zoom = 5.4;
	serveMap(UK);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	expect(features("bubbles")).toEqual([]);
	expect(sourceNames("buses")).toHaveLength(5);
	expect(sourceNames("branches")).toEqual(["l1"]);
});

test("a network as dense as SciGRID-DE opens zoomed in with its buses apart, and gathers them into bubbles at country zoom", async () => {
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

	act(() => {
		fireMapEvent("onZoom", { viewState: { zoom: 5.4 } });
	});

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
	mapDouble.camera.zoom = 5.6;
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

async function clickBubble(map: NetworkMap) {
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
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1440);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);

	const bubble = await clickBubble(PACKED);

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
	const bubble = await clickBubble(GERMANY);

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
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const [bubble] = features("bubbles");

	act(() => {
		fireMapEvent("onClick", {
			point: { x: 10, y: 10 },
			features: [{ layer: { id: "bubbles" }, ...bubble }],
		});
	});

	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
});

test("a merged spot drawn as a dot still reads its count", async () => {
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

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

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

	act(() => {
		fireMapEvent("onClick", { point: { x: 10, y: 10 }, features: [] });
	});

	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
});

test("a click on a rendered bubble that carries no split zoom is ignored", async () => {
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	bubblesOnly([
		{ geometry: { type: "Point", coordinates: [9, 50] }, properties: {} },
	]);

	act(() => {
		fireMapEvent("onClick", { point: { x: 10, y: 10 }, features: [] });
	});

	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
});

test("a bubble takes the pointer cursor while hovered", async () => {
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	await hover("bubbles", features("bubbles")[0]);
	const hovered = mapDouble.props?.cursor;
	await hover("bubbles", undefined);

	expect(hovered).toBe("pointer");
	expect(mapDouble.props?.cursor).toBeUndefined();
});

test("the cursor follows the bubbles redrawn under a pointer that has not moved", async () => {
	mapDouble.camera.zoom = 1.5;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const bubble = { ...features("bubbles")[0], layer: { id: "bubbles" } };
	await hover("bubbles", undefined, { x: 10, y: 10 });

	mapDouble.ref.queryRenderedFeatures.mockReturnValue([]);
	act(() => {
		fireMapEvent("onIdle", {});
	});
	const gone = mapDouble.props?.cursor;
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([bubble]);
	act(() => {
		fireMapEvent("onIdle", {});
	});

	expect(gone).toBeUndefined();
	expect(mapDouble.props?.cursor).toBe("pointer");
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenCalledWith(
		{ x: 10, y: 10 },
		{ layers: expect.arrayContaining(["bubbles"]) },
	);
});

test("a bubble redrawn under a still pointer gives up the cursor on the next move off it", async () => {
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

	await hover("bubbles", undefined, { x: 90, y: 90 });

	expect(redrawn).toBe("pointer");
	expect(mapDouble.props?.cursor).toBeUndefined();
});

test("a pointer that has left the map takes no cursor from a later redraw", async () => {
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

	act(() => {
		fireMapEvent("onIdle", {});
	});

	expect(mapDouble.props?.cursor).toBeUndefined();
});

test("buses at identical coordinates show as one bus named for their count", async () => {
	serveMap(
		networkMap({
			buses: [
				{ name: "Frankfurt", x: 8.68, y: 50.11 },
				{ name: "Frankfurt DC", x: 8.68, y: 50.11 },
				{ name: "London", x: -0.13, y: 51.51 },
			],
		}),
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	expect(features("buses").map((f) => f.properties.label)).toEqual([
		"2 buses",
		"London",
	]);
	const buses = mapDouble.layers.get("buses") as {
		layout: Record<string, unknown>;
	};
	expect(buses.layout["text-field"]).toEqual(["get", "label"]);
});

test("a marker's count sits on a foreground disc that widens with its digits", async () => {
	const image = { width: 26, height: 22, data: new Uint8ClampedArray(4) };
	const context = {
		fillStyle: "",
		scale: vi.fn(),
		beginPath: vi.fn(),
		roundRect: vi.fn(),
		fill: vi.fn(),
		getImageData: () => image,
	};
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
		context as unknown as CanvasRenderingContext2D,
	);
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	const counts = mapDouble.layers.get("marker-counts") as {
		layout: Record<string, unknown>;
		paint: Record<string, unknown>;
	};
	const resolve = mapDouble.instance.setMissingStyleImageResolver.mock
		.calls[0]?.[0] as (id: string) => void;
	const foreground = getComputedStyle(document.documentElement)
		.getPropertyValue("--foreground")
		.trim();

	resolve(String(counts.layout["icon-image"]));

	expect(counts.layout["icon-image"]).toBe(`badge|${foreground}`);
	expect(counts.layout["icon-text-fit"]).toBe("both");
	expect(counts.paint).not.toHaveProperty("text-halo-width");
	expect(context.fillStyle).toBe(foreground);
	expect(mapDouble.instance.addImage).toHaveBeenCalledWith(
		`badge|${foreground}`,
		image,
		{ pixelRatio: 2, stretchX: [[11, 15]], content: [0, 0, 26, 22] },
	);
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
	await openTips();

	await hover("buses", named("buses", "North"));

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
	await openTips();

	await hover("bus-dots", named("buses", "Isle"));
	const isle = screen.getByRole("tooltip").textContent;
	await hover("buses", named("buses", "Capital"));

	expect(isle).toBe("IsleCarrierACVoltage0 kV0MW installed");
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("AC");
	expect(tooltip().getByText("Avg load").nextSibling).toHaveTextContent(
		"42 MW",
	);
});

test("hovering a line shows its rating and length, and a transformer its rating", async () => {
	await openTips();

	await hover("branch-hits", named("branches", "n-c"));
	const line = tooltip();
	const rating = line.getByText("Rating").nextSibling?.textContent;
	const length = line.getByText("Length").nextSibling?.textContent;
	await hover("branch-hits", named("branches", "t"));

	expect([rating, length]).toEqual(["1,490 MVA", "312 km"]);
	expect(tooltip().getByText("t")).toBeVisible();
	expect(tooltip().getByText("Rating").nextSibling).toHaveTextContent(
		"300 MVA",
	);
	expect(tooltip().queryByText("Length")).toBeNull();
});

test("hovering a link shows its carrier, DC when unset, and its capacity", async () => {
	await openTips();

	await hover("link-hits", named("links", "hvdc"));
	const unset = tooltip().getByText("Carrier").nextSibling?.textContent;
	await hover("link-hits", named("links", "h2"));

	expect(unset).toBe("DC");
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("H2");
	expect(tooltip().getByText("Capacity").nextSibling).toHaveTextContent(
		"80 MW",
	);
});

test("hovering a marker for one component shows its fields: a load's mean demand, a store's energy", async () => {
	await openTips();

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

	expect(load).toBe("cityBusCapitalDemand42 MW avg");
	expect(generator).toBe("windCarrierOnshore windCapacity1.2 GW");
	expect(store).toBe("tankCarrierH2Energy40 MWh");
	expect(screen.getByRole("tooltip")).toHaveTextContent(
		"batteryCarrierbatteryPower20 MW",
	);
});

test("hovering a marker for several components lists the largest six and counts the rest", async () => {
	await openTips();

	await hover("markers", marker("Capital", "generator"));

	const tip = tooltip();
	expect(tip.getByText("Onshore wind · 8")).toBeVisible();
	expect(tip.getByText("farm7").nextSibling).toHaveTextContent("80 MW");
	expect(tip.getByText("farm2")).toBeVisible();
	expect(tip.queryByText("farm1")).toBeNull();
	expect(tip.getByText("2 more")).toBeVisible();
});

test("hovering a bubble counts its buses and installed capacity, with its top three carriers", async () => {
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

	await hover(
		"bubbles",
		features("bubbles").find((f) => Number(f.geometry.coordinates[0]) < 9),
	);

	const tip = tooltip();
	expect(tip.getByText("40 buses · 9.7 GW installed")).toBeVisible();
	expect(tip.getByText("Onshore wind").closest("div")).toHaveTextContent(
		"Onshore wind6 GW",
	);
	expect(tip.getByText("gas").closest("div")).toHaveTextContent("gas700 MW");
	expect(tip.queryByText("coal")).toBeNull();
});

test("hovering a merged line splits its counts and capacity by type, and keeps the default cursor", async () => {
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

	await hover("merged-hits", features("merged")[0]);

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

	await hover("buses", features("buses")[0]);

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
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
	await openTips();

	await hover("buses", named("buses", "North"), { x: 100, y: 100 });
	const below = placed();
	await hover("buses", named("buses", "North"), { x: 990, y: 700 });

	expect(below).toEqual(["bottom", "translate(114px, 114px)"]);
	expect(placed()).toEqual(["top", "translate(1004px, 686px)"]);
});

test("in a pane narrower than the tooltip, the tooltip is no wider than the pane", async () => {
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
	await openTips();

	await hover("buses", named("buses", "North"), { x: 100, y: 100 });

	expect(screen.getByRole("tooltip").style.maxWidth).toBe("200px");
});

test("the tooltip goes when the pointer moves off, presses to drag, or the map moves", async () => {
	await openTips();
	const north = named("buses", "North");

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

	expect(afterLeave).toBeNull();
	expect(whileDragging).toBeNull();
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("every hoverable layer is interactive", async () => {
	await openTips();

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
	await openTips();
	const band = (id: string, feature: DrawnFeature | undefined) => ({
		...feature,
		layer: { id },
	});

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

	expect(tooltip().getByText("n-c")).toBeVisible();
	expect(mapDouble.props?.interactiveLayerIds).toEqual(
		expect.arrayContaining(["branch-lines", "link-lines", "merged-lines"]),
	);
});

test("a new version drawn under a still pointer takes the tooltip away", async () => {
	let version = "v2";
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({ name: "zonal", version_id: version }),
		),
		getGetNetworkMapMockHandler(({ request }) =>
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

	version = "v3";
	await act(() =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	await vi.waitFor(() => expect(sourceNames("buses")).toEqual(["North"]));
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("a bubble or merged line still drawn from the last version shows no tooltip until the new one is drawn", async () => {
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
		getGetNetworkMapMockHandler(({ request }) =>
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
	await act(() =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await vi.waitFor(() => expect(features("merged")).toEqual([]));

	await hover("bubbles", oldBubble);
	const bubble = screen.queryByRole("tooltip");
	await hover("merged-hits", oldMerged);
	const merged = screen.queryByRole("tooltip");
	await hover("bubbles", westOf("bubbles"));

	expect(bubble).toBeNull();
	expect(merged).toBeNull();
	expect(tooltip().getByText("40 buses · 200 MW installed")).toBeVisible();
});

test("the tooltip goes when the pointer leaves the map for a control over it", async () => {
	await openTips();
	await hover("buses", named("buses", "North"));

	act(() => {
		fireMapEvent("onMouseOut", {});
	});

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
	await openUnset();

	await hover("link-hits", named("links", "dc"));
	const link = tooltip().getByText("Carrier").nextSibling?.textContent;
	await hover("buses", named("buses", "North"));
	const bus = tooltip().getByText("Carrier").nextSibling?.textContent;
	await hover("markers", marker("North", "generator"));

	expect([link, bus]).toEqual(["DC", "AC"]);
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("—");
});

test("a bus with a negative average load shows it", async () => {
	await openUnset();

	await hover("buses", named("buses", "South"));

	expect(tooltip().getByText("Avg load").nextSibling).toHaveTextContent(
		"-20 MW",
	);
});

test("loads grouped at buses sharing one spot each keep their bus", async () => {
	await openUnset();

	await hover("markers", marker("Twin", "load"));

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
	await openUnset();

	await hover("markers", marker("Twin", "generator"));

	expect(tooltip().getByText("wind · 1,006")).toBeVisible();
	expect(tooltip().getByText("1,000 more")).toBeVisible();
});

test("a value that rounds to a thousand reads in the larger unit", async () => {
	await openUnset();

	await hover("markers", marker("South", "generator"));
	const big = tooltip().getByText("big").nextSibling?.textContent;
	const small = tooltip().getByText("small").nextSibling?.textContent;
	await hover("buses", named("buses", "North"));

	expect([big, small]).toEqual(["1 GW", "1 MW"]);
	expect(tooltip().getByText("Avg load").nextSibling).toHaveTextContent(
		"1.5 GW",
	);
});

test("the tooltip is no wider than the room its placement keeps", async () => {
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

	await hover("bubbles", features("bubbles")[0]);
	const bubble = screen.getByRole("tooltip").style.maxWidth;
	await hover("merged-hits", features("merged")[0]);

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
	await openSmall();

	await hover("buses", named("buses", "Low"));
	const bus = screen.getByRole("tooltip").textContent;
	await hover("branch-hits", named("branches", "short"));
	const line = tooltip().getByText("Length").nextSibling?.textContent;
	await hover("markers", marker("Low", "load"));
	const load = tooltip().getByText("Demand").nextSibling?.textContent;
	await hover("buses", named("buses", "Idle"));

	expect(bus).toBe("LowCarrierACVoltage0.4 kVAvg load0.004 MW0MW installed");
	expect([line, load]).toEqual(["0.3 km", "0.004 MW avg"]);
	expect(tooltip().queryByText("Avg load")).toBeNull();
});

test("a lone component's capacity reads in the same unit as in a group", async () => {
	await openSmall();

	await hover("markers", marker("Far", "generator"));

	expect(tooltip().getByText("Capacity").nextSibling).toHaveTextContent(
		"1.5 GW",
	);
});

test("a hit the current drawing does not hold opens no tooltip, and the next one under the pointer is read instead", async () => {
	await openTips();
	const stale = {
		...marker("North", "generator"),
		properties: { id: "gone" },
		layer: { id: "markers" },
	};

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

	expect(alone).toBeNull();
	expect(tooltip().getByText("North")).toBeVisible();
});

test("a drag takes the tooltip away, and the next idle reads what lies under the release point", async () => {
	await openTips();
	await hover("buses", named("buses", "North"), { x: 100, y: 100 });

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
	await openTips();
	await hover("buses", named("buses", "North"));
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "South"), layer: { id: "buses" } },
	]);

	act(() => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
	});
	const pressed = screen.queryByRole("tooltip");
	await act(async () => {
		release();
	});

	expect(pressed).toBeNull();
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenLastCalledWith(
		{ x: 100, y: 100 },
		expect.anything(),
	);
	expect(tooltip().getByText("South")).toBeVisible();
});

test("a release while the map still glides, or with another button held, opens no tooltip", async () => {
	await openTips();
	await hover("buses", named("buses", "North"));
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "North"), layer: { id: "buses" } },
	]);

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

	expect(gliding).toBeNull();
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("a move while the map still glides opens no tooltip, and the next idle reads under the pointer", async () => {
	await openTips();
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "South"), layer: { id: "buses" } },
	]);

	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(true);
	await hover("buses", named("buses", "North"), { x: 300, y: 200 });
	const gliding = screen.queryByRole("tooltip");
	vi.mocked(mapDouble.ref.isMoving).mockReturnValue(false);
	await act(async () => {
		fireMapEvent("onIdle", {});
	});

	expect(gliding).toBeNull();
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenLastCalledWith(
		{ x: 300, y: 200 },
		expect.anything(),
	);
	expect(tooltip().getByText("South")).toBeVisible();
});

test("an idle while the button is held opens no tooltip", async () => {
	await openTips();
	await hover("buses", named("buses", "North"));
	mapDouble.ref.queryRenderedFeatures.mockReturnValue([
		{ ...named("buses", "North"), layer: { id: "buses" } },
	]);

	act(() => {
		fireMapEvent("onMouseDown", { point: { x: 100, y: 100 } });
		fireMapEvent("onIdle", {});
	});

	expect(screen.queryByRole("tooltip")).toBeNull();
	expect(mapDouble.ref.queryRenderedFeatures).not.toHaveBeenCalled();
});

test("a click released while the map glides shows, at the next idle, the tooltip of what lies under the release point", async () => {
	await openTips();
	await hover("buses", named("buses", "North"), { x: 100, y: 100 });
	const south = named("buses", "South");
	mapDouble.ref.queryRenderedFeatures.mockImplementation((point) =>
		(point as { x: number }).x === 300
			? [{ ...south, layer: { id: "buses" } }]
			: [],
	);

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

	expect(gliding).toBeNull();
	expect(tooltip().getByText("South")).toBeVisible();
});

test("a dot's count and a transformer's symbol are hovered as their bus and their transformer", async () => {
	await openTips();
	const symbol = features("branch-symbols").find(
		(f) => f.properties.glyph === "transformer",
	);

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

	expect([title, transformer]).toEqual(["t", "300 MVA"]);
	expect(tooltip().getByText("South")).toBeVisible();
	expect(mapDouble.props?.interactiveLayerIds).toEqual(
		expect.arrayContaining(["bus-dot-labels", "transformer-symbols"]),
	);
});

test("in a short pane the tooltip is kept to the room on its side of the pointer", async () => {
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
	await openTips();

	await hover("markers", marker("Capital", "generator"), { x: 100, y: 100 });
	const below = room();
	await hover("markers", marker("Capital", "generator"), { x: 100, y: 250 });

	expect(below).toBe("201px");
	expect(room()).toBe("231px");
});

test("a tall tooltip opens on the side with more room in the window, kept to it", async () => {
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

	await hover("markers", marker("Capital", "generator"), { x: 100, y: 250 });

	expect(placed()[0]).toBe("bottom");
	expect(room()).toBe("531px");
});

test("a marker's count badge and a link's arrow are hovered as their marker and their link", async () => {
	await openTips();
	const arrow = features("branch-symbols").find(
		(f) => f.properties.glyph === "arrow" && f.properties.name === "hvdc",
	);

	await hover("marker-counts", marker("Capital", "generator"));
	const badge = screen.getByRole("tooltip").firstChild?.textContent;
	await hover("link-arrows", arrow);

	expect(badge).toBe("Onshore wind · 8");
	expect(tooltip().getByText("hvdc")).toBeVisible();
	expect(tooltip().getByText("Carrier").nextSibling).toHaveTextContent("DC");
	expect(mapDouble.props?.interactiveLayerIds).toEqual(
		expect.arrayContaining(["marker-counts", "link-arrows"]),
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
	serveMap(NOMINAL);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	await hover("buses", named("buses", "Feeder"));
	const alone = tooltip().getByText("Voltage").nextSibling?.textContent;
	await hover("buses", named("buses", "Twin"));

	expect(alone).toBe("1.5 kV");
	expect(tooltip().getByText("Twin").nextSibling).toHaveTextContent(
		"AC · 1.5 kV",
	);
	expect(tooltip().getByText("Twin DC").nextSibling).toHaveTextContent(
		"DC · 0 kV",
	);
});

test("loads that sum to float noise hide the average load", async () => {
	serveMap(NOMINAL);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	await hover("buses", named("buses", "Feeder"));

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
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	const popover = await openShowOnMap();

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
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();

	await userEvent.click(popover.getByRole("checkbox", { name: label }));

	expect(popover.getByRole("checkbox", { name: label })).not.toBeChecked();
	expect(drawn()).toEqual(expected);
});

test("unticking Buses hides the bubbles, and unticking every branch type hides the merged lines", async () => {
	mapDouble.camera.zoom = 5.4;
	serveMap(GERMANY);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	expect(features("bubbles")).not.toEqual([]);
	expect(features("merged")).not.toEqual([]);
	const popover = await openShowOnMap();

	await userEvent.click(popover.getByRole("checkbox", { name: "Buses" }));
	await userEvent.click(popover.getByRole("checkbox", { name: "Lines" }));

	expect(features("bubbles")).toEqual([]);
	expect(features("buses").some((f) => f.properties.shown)).toBe(false);
	expect(features("merged")).toEqual([]);
});

test("Reset appears once a type is hidden and shows every type again", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("checkbox", { name: "Lines" }));
	await userEvent.click(popover.getByRole("checkbox", { name: "Loads" }));

	await userEvent.click(popover.getByRole("button", { name: "Reset" }));

	for (const toggle of popover.getAllByRole("checkbox"))
		expect(toggle).toBeChecked();
	expect(popover.queryByRole("button", { name: "Reset" })).toBeNull();
	expect(sourceNames("branches")).toEqual(["n-c", "t"]);
	expect(markerTypes()).toContain("load");
});

test("Only shows just that type", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();

	await userEvent.click(popover.getByRole("button", { name: "Only Links" }));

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
	serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	const popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("checkbox", { name: "Lines" }));
	await userEvent.keyboard("{Escape}");

	await act(() => router.navigate({ href: NETWORK }));
	await act(() => router.navigate({ href: `${NETWORK}/map` }));
	await screen.findByTestId("map");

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
		serveMap(AURELIA);
		await renderWithRouter({ initialLocation: `${NETWORK}/map` });
		await userEvent.click(
			await screen.findByRole("button", { name: "Full view" }),
		);

		await userEvent.click(screen.getByRole("button", { name: button }));
		const popover = await screen.findByRole("dialog", { name: dialog });
		const inside = screen
			.getByRole("dialog", { name: "Map, full view" })
			.contains(popover);
		await userEvent.keyboard("{Escape}");

		expect(inside).toBe(true);
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: dialog })).toBeNull(),
		);
		expect(
			screen.getByRole("dialog", { name: "Map, full view" }),
		).toBeVisible();
	},
);

async function openLegend(map: NetworkMap) {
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
	const legend = await openLegend(AURELIA);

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
	const legend = await openLegend(UK);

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
	const legend = await openLegend(CARRIERS);

	expect(legendRows(legend, "Carriers")).toEqual([
		"hydro",
		"Onshore wind",
		"solar",
		"oil",
		"nuclear",
		"gas",
	]);

	await userEvent.click(legend.getByRole("button", { name: "Show all 9" }));

	expect(legendRows(legend, "Carriers")).toHaveLength(9);
	expect(legend.queryByText("unused")).toBeNull();
	const search = legend.getByRole("searchbox", { name: "Search carriers" });
	expect(search).toHaveAttribute("placeholder", "Search 9 carriers");
	expect(search).toHaveFocus();

	await userEvent.type(search, "wind");

	expect(legendRows(legend, "Carriers")).toEqual(["Onshore wind"]);

	await userEvent.clear(search);
	await userEvent.type(search, "zzz");

	expect(legend.getByText("No carrier matches")).toBeVisible();

	await userEvent.click(legend.getByRole("button", { name: "Show fewer" }));

	expect(legendRows(legend, "Carriers")).toHaveLength(6);
	expect(legend.queryByRole("searchbox")).toBeNull();
});

test("the Legend paints no carrier colour that refers to a variable", async () => {
	const legend = await openLegend(
		networkMap({
			buses: [{ name: "North", x: 10, y: 54 }],
			generators: [{ name: "g", bus: "North", carrier: "gas", p_nom: 1 }],
			carriers: [
				{ name: "gas", color: "var(--x, url(https://example.test/a.png))" },
			],
		}),
	);

	const swatch = legend
		.getByText("gas")
		.closest("li")
		?.querySelector<HTMLElement>("span > span");
	expect(swatch?.getAttribute("style")).toBeNull();
});

test("Only Bus names keeps every name on the map and draws no bus glyph or dot", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();

	await userEvent.click(
		popover.getByRole("button", { name: "Only Bus names" }),
	);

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
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	const popover = await openShowOnMap();
	await userEvent.click(popover.getByRole("checkbox", { name: "Buses" }));
	await userEvent.keyboard("{Escape}");

	await hover("buses", named("buses", "North"));

	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("the Legend's carrier counts read in the app's number format", async () => {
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

	const showAll = legend.getByRole("button", { name: "Show all 1,200" });
	await userEvent.click(showAll);

	expect(legend.getByRole("searchbox")).toHaveAttribute(
		"placeholder",
		"Search 1,200 carriers",
	);
});

test("Show on map draws Stores as the outlined storage pill the map uses", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	const popover = await openShowOnMap();

	const path = popover
		.getByRole("checkbox", { name: "Stores" })
		.closest("label")
		?.querySelector('svg[viewBox="0 0 12 12"] path');
	expect(path).toHaveAttribute("fill", "none");
	expect(path?.getAttribute("class")).toContain("stroke-type-store");
});

test("Esc closes Full view after a basemap failure replaces a map that had focus", async () => {
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const canvas = screen.getByTestId("map");
	canvas.tabIndex = 0;
	canvas.focus();

	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	await userEvent.keyboard("{Escape}");

	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("an earlier version's map is kept after it has gone unused past the cache's timer", async () => {
	onTestFinished(() => {
		vi.useRealTimers();
	});
	const requested = serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1/map`,
	});
	await screen.findByTestId("map");
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await act(() => router.navigate({ href: `${NETWORK}/versions/v0/map` }));
	await screen.findByTestId("map");

	await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
	vi.useRealTimers();
	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));
	await screen.findByTestId("map");

	expect(
		requested.filter((url) => url.searchParams.get("version") === "v1"),
	).toHaveLength(1);
});

test("a branch's and a link's hover band sit on their offset strokes", async () => {
	serveMap(AURELIA);

	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	const offset = (id: string) =>
		(mapDouble.layers.get(id) as { paint: Record<string, unknown> }).paint[
			"line-offset"
		];
	expect(offset("branch-hits")).toEqual(offset("branch-lines"));
	expect(offset("link-hits")).toEqual(offset("link-lines"));
	expect(offset("branch-lines")).toEqual(["get", "offsetInPixels"]);
});
