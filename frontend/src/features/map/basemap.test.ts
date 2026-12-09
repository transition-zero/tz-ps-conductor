import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import { afterEach, describe, expect, test, vi } from "vitest";
import { drawGlyph, quietBasemap } from "@/features/map/basemap";
import {
	BASEMAP_FALLBACK,
	BASEMAP_FONT,
	BASEMAP_INK,
	DOT_GRID,
	GLYPH_HALO,
	MAP_FONT_BOLD,
	MAP_FONT_BOLD_FACES,
} from "@/features/map/constants";

describe("drawGlyph", () => {
	const PIXELS: Record<string, number[]> = {
		"#000000": [0, 0, 0, 255],
		"#ffffff": [255, 255, 255, 255],
	};
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		document.documentElement.classList.remove("dark");
	});

	function haloOf(id: string) {
		const halos: string[] = [];
		const context = {
			fillStyle: "",
			strokeStyle: "",
			lineJoin: "",
			lineWidth: 0,
			scale: vi.fn(),
			translate: vi.fn(),
			fillRect: vi.fn(),
			clearRect: vi.fn(),
			fill: vi.fn(),
			stroke: vi.fn(() => halos.push(context.strokeStyle)),
			getImageData: () => ({
				data: new Uint8ClampedArray(PIXELS[context.fillStyle] ?? []),
			}),
		};
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
			context as unknown as CanvasRenderingContext2D,
		);
		vi.stubGlobal("Path2D", class {});
		drawGlyph(id);
		return halos[0];
	}

	test.each([
		["light", "#000000", GLYPH_HALO.light],
		["light", "#ffffff", GLYPH_HALO.dark],
		["dark", "#000000", GLYPH_HALO.light],
		["dark", "#ffffff", GLYPH_HALO.dark],
	])("in %s mode a %s carrier takes a halo of %s", (theme, color, halo) => {
		// Arrange
		document.documentElement.classList.toggle("dark", theme === "dark");

		expect(haloOf(`generator|${color}|fill`)).toBe(halo);
		expect(haloOf(`store|${color}|outline`)).toBe(halo);
	});
});

describe("quietBasemap", () => {
	const label = (id: string, minzoom?: number): LayerSpecification => ({
		id,
		type: "symbol",
		source: "openmaptiles",
		"source-layer": "place",
		...(minzoom !== undefined && { minzoom }),
		layout: {
			"text-field": [
				"case",
				["has", "name:nonlatin"],
				["concat", ["get", "name:latin"], "\n", ["get", "name:nonlatin"]],
				["get", "name"],
			],
			"text-font": ["Noto Sans Bold"],
		},
		paint: { "text-color": "#000" },
	});
	const fill = (id: string, from: string): LayerSpecification => ({
		id,
		type: "fill",
		source: "openmaptiles",
		"source-layer": from,
		paint: { "fill-color": "#123" },
	});
	const STYLE: StyleSpecification = {
		version: 8,
		glyphs: "https://example.test/fonts/{fontstack}/{range}.pbf",
		sources: { openmaptiles: { type: "vector", url: "https://example.test" } },
		layers: [
			{
				id: "background",
				type: "background",
				paint: { "background-color": "#f00" },
			},
			fill("park", "park"),
			fill("water", "water"),
			fill("landuse_residential", "landuse"),
			fill("building", "building"),
			{
				id: "highway_motorway_subtle",
				type: "line",
				source: "openmaptiles",
				"source-layer": "transportation",
				maxzoom: 6,
			},
			{
				id: "boundary_2",
				type: "line",
				source: "openmaptiles",
				"source-layer": "boundary",
				filter: ["==", ["get", "admin_level"], 2],
				paint: { "line-color": "#b3b3b3", "line-opacity": 0.4 },
			},
			{
				id: "boundary_state",
				type: "line",
				source: "openmaptiles",
				"source-layer": "boundary",
				filter: ["==", ["get", "admin_level"], 4],
			},
			label("label_state", 5),
			label("label_town", 6),
			label("label_village", 9),
			label("highway-name-major", 12),
			label("label_country_1"),
			label("label_city_capital", 3),
			label("label_city", 3),
		],
	};

	test("keeps only country and city names, in Latin, in the theme's greys", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		const symbols = quiet.layers.filter((layer) => layer.type === "symbol");
		expect(symbols.map((layer) => layer.id)).toEqual([
			"label_country_1",
			"label_city_capital",
			"label_city",
		]);
		for (const layer of symbols) {
			expect(JSON.stringify(layer.layout)).not.toContain("nonlatin");
			expect(layer.layout?.["text-font"]).toEqual([BASEMAP_FONT]);
		}
		expect(symbols[0]?.layout?.["text-transform"]).toBe("uppercase");
		expect(symbols[0]?.paint?.["text-color"]).toBe(BASEMAP_INK.light.country);
		expect(symbols[1]?.paint?.["text-color"]).toBe(BASEMAP_INK.light.city);
	});

	test("shows minor cities and roads only from zoom 7", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		const zoom = (id: string) =>
			quiet.layers.find((layer) => layer.id === id)?.minzoom;
		expect(zoom("label_city")).toBe(7);
		expect(zoom("label_city_capital")).toBe(3);
		expect(zoom("highway_motorway_subtle")).toBe(7);
		expect(zoom("boundary_2")).toBeUndefined();
	});

	test("lets a capital's label reach as high a zoom as the city labels", () => {
		// Arrange
		const style: StyleSpecification = {
			...STYLE,
			layers: [
				{ ...label("place_city_large", 3), maxzoom: 12 },
				{ ...label("place_city", 3), maxzoom: 14 },
			],
		};

		// Act
		const quiet = quietBasemap(style, BASEMAP_INK.dark);

		// Assert
		const capital = quiet.layers.find(
			(layer) => layer.id === "place_city_large",
		);
		expect(capital?.maxzoom).toBe(14);
	});

	test("names a city to the left of its dot", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		for (const id of ["label_city_capital", "label_city"]) {
			const layer = quiet.layers.find((each) => each.id === id);
			const layout = layer?.type === "symbol" ? layer.layout : undefined;
			expect(layout?.["text-anchor"]).toBe("right");
			expect(layout?.["icon-image"]).toBe(
				`ring|${BASEMAP_INK.light.cityDot}|fill|${BASEMAP_INK.light.cityDot}`,
			);
		}
	});

	test("names only the largest capitals below zoom 6, whatever the style's own filter", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.dark);

		// Assert
		const filter = (id: string) => {
			const layer = quiet.layers.find((each) => each.id === id);
			return layer && "filter" in layer ? layer.filter : undefined;
		};
		expect(filter("label_city_capital")).toEqual([
			"step",
			["zoom"],
			[
				"all",
				["==", ["get", "class"], "city"],
				["==", ["get", "capital"], 2],
				["<=", ["to-number", ["get", "rank"], 99], 2],
			],
			6,
			["all", ["==", ["get", "class"], "city"], ["==", ["get", "capital"], 2]],
		]);
		expect(filter("label_city")).toEqual([
			"all",
			["==", ["get", "class"], "city"],
			["!", ["==", ["get", "capital"], 2]],
		]);
	});

	test("draws only country borders on land, in the theme's faint border ink", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.dark);

		// Assert
		const borders = quiet.layers.filter(
			(layer) =>
				"source-layer" in layer && layer["source-layer"] === "boundary",
		);
		expect(borders).toHaveLength(2);
		for (const layer of borders) {
			expect("filter" in layer && layer.filter).toEqual([
				"all",
				expect.anything(),
				[
					"all",
					["==", ["get", "admin_level"], 2],
					["!=", ["get", "maritime"], 1],
				],
			]);
			expect(layer.paint).toMatchObject({
				"line-color": BASEMAP_INK.dark.border,
				"line-opacity": 1,
			});
		}
	});

	test("lays the theme's dot grid under a basemap that failed", () => {
		// Act
		const quiet = quietBasemap(BASEMAP_FALLBACK, BASEMAP_INK.dark);

		// Assert
		expect(quiet.layers).toEqual([
			{
				id: DOT_GRID.id,
				type: "fill",
				source: DOT_GRID.id,
				paint: { "fill-pattern": `${DOT_GRID.id}|${BASEMAP_INK.dark.dot}` },
			},
		]);
	});

	test("paints land and water in the theme's colours and drops land cover", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.dark);

		// Assert
		const layer = (id: string) => quiet.layers.find((each) => each.id === id);
		expect(layer("background")?.paint).toEqual({
			"background-color": BASEMAP_INK.dark.land,
		});
		expect(layer("water")?.paint).toEqual({
			"fill-color": BASEMAP_INK.dark.water,
		});
		expect(layer("park")).toBeUndefined();
		expect(layer("landuse_residential")).toBeUndefined();
		expect(layer("building")).toBeDefined();
	});

	test("declares only bold Figtree, the face the map's own text uses", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		expect(quiet["font-faces"]).toEqual({
			[MAP_FONT_BOLD]: MAP_FONT_BOLD_FACES,
		});
		expect(
			MAP_FONT_BOLD_FACES.map(
				(face) => face.url.split("/").at(-1)?.split("?")[0],
			),
		).toEqual([
			"figtree-latin-700-normal.woff2",
			"figtree-latin-ext-700-normal.woff2",
		]);
	});

	test("leaves the style's sources and glyphs as they are", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		expect(quiet.sources).toBe(STYLE.sources);
		expect(quiet.glyphs).toBe(STYLE.glyphs);
	});
});
