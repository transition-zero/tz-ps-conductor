import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMapMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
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
} from "@/features/map/constants";
import { MapPage } from "@/features/map/map-page";
import { fireMapEvent, mapDouble } from "@/test/maplibre";
import { networkMap } from "@/test/network-map";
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

const NETWORK = "/projects/gb/networks/zonal";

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

let requested: URL[] = [];

function serveMap(map: NetworkMap) {
	server.use(
		getGetNetworkMapMockHandler(({ request }) => {
			requested.push(new URL(request.url));
			return map;
		}),
	);
}

beforeEach(() => {
	requested = [];
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: "v2",
				framework: "pypsa",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: 1,
			}),
		),
	);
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
	serveMap(AURELIA);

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

test("an earlier version's map is read at that version", async () => {
	// Arrange
	serveMap(AURELIA);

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

test("a network without buses says so instead of drawing a map", async () => {
	// Arrange
	serveMap(networkMap({}));

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(await screen.findByText("This network has no buses")).toBeVisible();
	expect(screen.queryByTestId("map")).toBeNull();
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

test("a framework without a map says maps are for PyPSA networks, with the server's detail", async () => {
	// Arrange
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

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(
		await screen.findByText("Maps are available for PyPSA networks"),
	).toBeVisible();
	expect(screen.getByText("Calliope networks have no map.")).toBeVisible();
});

test("a failed read offers Try again, which reads the map again", async () => {
	// Arrange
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

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await screen.findByTestId("map")).toBeVisible();
	expect(reads).toBe(2);
});

test("a basemap that fails to load leaves the network on a plain background with Retry", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Act
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent("Map tiles didn't load");
	expect(mapDouble.props?.mapStyle).not.toHaveProperty("glyphs");
	expect(typeof mapDouble.props?.mapStyle).toBe("object");
	expect(sourceNames("buses")).toEqual(["North", "Capital", "South"]);
});

test("a device without WebGL2 says it can't draw the map, with no Retry", async () => {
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
	expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("Retry mounts the basemap again", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	const mounts = mapDouble.mounts;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Retry" }));

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
	expect(mapDouble.props?.mapStyle).toBe(BASEMAP_STYLE.light);
	expect(mapDouble.mounts).toBeGreaterThan(mounts);
});

test("a map read slower than the pending delay builds the map once", async () => {
	// Arrange
	server.use(
		getGetNetworkMapMockHandler(async () => {
			await delay(450);
			return AURELIA;
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	await act(() => delay(400));

	// Assert
	expect(mapDouble.mounts).toBe(1);
});

test("a basemap that fails to load on a change of theme falls back with Retry", async () => {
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
	expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("a basemap tile that fails after load shows Retry and keeps the basemap", async () => {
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
	expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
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

test("Retry after a tile failure clears the pill and mounts the basemap again", async () => {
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
	await userEvent.click(screen.getByRole("button", { name: "Retry" }));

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
	expect(screen.queryByRole("button", { name: "Full view" })).toBeNull();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
	expect(screen.getByRole("button", { name: "Full view" })).toBeVisible();
	expect(mapDouble.mounts).toBe(mounts);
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
		(mapDouble.layers.get("buses") as { layout: Record<string, unknown> })
			.layout["icon-image"],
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
	renderWithQuery(<MapPage project="gb" name="zonal" />);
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
	serveMap(AURELIA);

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

test.each([
	"Project gb, switch project",
	"Network zonal, switch network",
	"Version 1, open versions",
])(
	"the %s menu opens inside Full view, and Esc closes only the menu",
	async (crumb) => {
		// Arrange
		serveMap(AURELIA);
		await renderWithRouter({ initialLocation: `${NETWORK}/map` });
		await userEvent.click(
			await screen.findByRole("button", { name: "Full view" }),
		);
		const view = screen.getByRole("dialog", { name: "Map, full view" });

		// Act
		await userEvent.click(
			await within(view).findByRole("button", { name: crumb }),
		);
		await within(view).findByRole("menu");
		await userEvent.keyboard("{Escape}");

		// Assert
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(
			screen.getByRole("dialog", { name: "Map, full view" }),
		).toBeVisible();
	},
);

test("Esc closes Full view after a click on its bar's text", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const view = screen.getByRole("dialog", { name: "Map, full view" });

	// Act
	await userEvent.click(within(view).getByText("Map"));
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

test("Esc closes Full view after Retry, which leaves with the pill", async () => {
	// Arrange
	serveMap(AURELIA);
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	screen.getByRole("button", { name: "Retry" }).focus();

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

	// Act
	version = "v3";
	await act(() =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await vi.waitFor(() =>
		expect(sourceNames("buses")).toEqual(["North", "East"]),
	);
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
	serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1/map`,
	});
	await screen.findByTestId("map");
	vi.setSystemTime(Date.now() + 3_600_000);

	// Act
	await act(() => router.navigate({ href: `${NETWORK}/versions/v0/map` }));
	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));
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
	serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	vi.setSystemTime(Date.now() + 3_600_000);

	// Act
	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));
	await act(() => router.navigate({ href: `${NETWORK}/map` }));

	// Assert
	await vi.waitFor(() =>
		expect(
			requested.filter((url) => !url.searchParams.has("version")),
		).toHaveLength(2),
	);
});

test("another network opens fitted to its own buses, not the last one's", async () => {
	// Arrange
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

	// Act
	await act(() => router.navigate({ href: "/projects/gb/networks/other/map" }));

	// Assert
	await vi.waitFor(() => expect(sourceNames("buses")).toEqual(["West", "Far"]));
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
		screen.getByRole("button", { name: "Retry" }).closest("[role=status]"),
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

	// Act
	await act(() => router.navigate({ href: `${NETWORK}/versions/v0/map` }));

	// Assert
	await vi.waitFor(() => expect(sourceNames("buses")).toEqual(["West", "Far"]));
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[-3, 40],
		[-1, 42],
	]);

	// Act
	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));

	// Assert
	await vi.waitFor(() =>
		expect(sourceNames("buses")).toEqual(["North", "Capital", "South"]),
	);
	expect(mapDouble.built?.initialViewState?.bounds).toEqual([
		[10, 48],
		[11.5, 54],
	]);
});

test("a marker's count badge reads the count in the app's number format", async () => {
	// Arrange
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

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");

	// Assert
	const { data } = mapDouble.sources.get("markers") as unknown as {
		data: { features: { properties: { label: string } }[] };
	};
	expect(data.features[0]?.properties.label).toBe("1,200");
	const counts = mapDouble.layers.get("marker-counts") as {
		layout: Record<string, unknown>;
	};
	expect(counts.layout["text-field"]).toEqual(["get", "label"]);
});

test("a marker's count sits on a foreground disc that widens with its digits", async () => {
	// Arrange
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

	// Act
	resolve(String(counts.layout["icon-image"]));

	// Assert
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
	serveMap(AURELIA);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v1/map`,
	});
	await screen.findByTestId("map");
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await act(() => router.navigate({ href: `${NETWORK}/versions/v0/map` }));
	await screen.findByTestId("map");

	// Act
	await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
	vi.useRealTimers();
	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));
	await screen.findByTestId("map");

	// Assert
	expect(
		requested.filter((url) => url.searchParams.get("version") === "v1"),
	).toHaveLength(1);
});
