import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import { describe, expect, test } from "vitest";
import { BASEMAP_INK } from "@/features/map/constants";
import { drawNetwork, isPlausible, quietBasemap } from "@/features/map/utils";
import { networkMap } from "@/test/network-map";

describe("isPlausible", () => {
	test.each([
		[13.4, 52.5, true],
		[0, 51.5, true],
		[-180, -90, true],
		[0, 0, false],
		[null, null, false],
		[180.5, 10, false],
		[10, -90.5, false],
	])("x %s, y %s is %s", (x, y, plausible) => {
		// Act / Assert
		expect(isPlausible(x, y)).toBe(plausible);
	});

	test("an unset coordinate counts as PyPSA's default of 0", () => {
		// Act / Assert
		expect(isPlausible(null, 51.5)).toBe(true);
		expect(isPlausible(0, null)).toBe(false);
	});
});

const FOUR_BUSES = [
	{ name: "a", x: 1, y: 50 },
	{ name: "b", x: 2, y: 51 },
	{ name: "c", x: 3, y: 52 },
	{ name: "unset", x: null, y: null },
];

describe("drawNetwork", () => {
	test("draws only plausible buses, counts the rest and fits to the drawn ones", () => {
		// Act
		const drawn = drawNetwork(
			networkMap({ buses: [...FOUR_BUSES, { name: "far", x: 200, y: 10 }] }),
		);

		// Assert
		expect(drawn.buses.features.map((f) => f.properties.name)).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(drawn.buses.features[0]?.geometry.coordinates).toEqual([1, 50]);
		expect(drawn.hidden).toBe(2);
		expect(drawn.bounds).toEqual([
			[1, 50],
			[3, 52],
		]);
	});

	test("has no bounds when no bus is plausible", () => {
		// Act
		const drawn = drawNetwork(networkMap({ buses: [{ name: "unset" }] }));

		// Assert
		expect(drawn.bounds).toBeNull();
		expect(drawn.hidden).toBe(1);
	});
});

test("finds the bounds of more buses than a function call takes arguments", () => {
	// Arrange
	const count = 200_000;
	const map = networkMap({});
	map.buses = {
		name: Array.from({ length: count }, (_, i) => `b${i}`),
		x: Array.from({ length: count }, (_, i) => -10 + (20 * i) / count),
		y: Array.from({ length: count }, () => 50),
		carrier: Array.from({ length: count }, () => null),
		v_nom: Array.from({ length: count }, () => null),
	};

	// Act
	const drawn = drawNetwork(map);

	// Assert
	expect(drawn.bounds?.[0]).toEqual([-10, 50]);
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
			expect(layer.layout?.["text-font"]).toEqual(["Noto Sans Regular"]);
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

	test("leaves the style's sources and glyphs as they are", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		expect(quiet.sources).toBe(STYLE.sources);
		expect(quiet.glyphs).toBe(STYLE.glyphs);
	});
});
