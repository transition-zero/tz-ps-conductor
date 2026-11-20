import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	BASEMAP_INK,
	GLYPH_HALO,
	MAP_FONT,
	MAP_FONT_BOLD,
	MAP_FONT_BOLD_FACES,
	MAP_FONT_FACES,
} from "@/features/map/constants";
import {
	drawGlyph,
	drawNetwork,
	isPlausible,
	quietBasemap,
} from "@/features/map/utils";
import { networkMap } from "@/test/network-map";

function draw(map: NetworkMap) {
	return drawNetwork(map, String);
}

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

function screenSide(feature: {
	properties: { offsetInPixels: number };
	geometry: { coordinates: number[][] };
}) {
	const [[x0 = 0] = [], [x1 = 0] = []] = feature.geometry.coordinates;
	return feature.properties.offsetInPixels * (x0 < x1 ? 1 : -1);
}

function screenSides(
	features: {
		properties: { name: string; offsetInPixels: number };
		geometry: { coordinates: number[][] };
	}[],
) {
	return new Map(features.map((f) => [f.properties.name, screenSide(f)]));
}

const FOUR_BUSES = [
	{ name: "a", x: 1, y: 50 },
	{ name: "b", x: 2, y: 51 },
	{ name: "c", x: 3, y: 52 },
	{ name: "unset", x: null, y: null },
];

describe("drawNetwork", () => {
	test("draws only plausible buses, counts the rest and fits to the drawn ones", () => {
		// Act
		const drawn = draw(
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
		const drawn = draw(networkMap({ buses: [{ name: "unset" }] }));

		// Assert
		expect(drawn.bounds).toBeNull();
		expect(drawn.hidden).toBe(1);
	});

	test("draws a line or transformer only when both its buses are drawn", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				lines: [
					{ name: "ab", bus0: "a", bus1: "b", s_nom: 100 },
					{ name: "a-unset", bus0: "a", bus1: "unset", s_nom: 100 },
					{ name: "a-missing", bus0: "a", bus1: "", s_nom: 100 },
				],
				transformers: [{ name: "bc", bus0: "b", bus1: "c", s_nom: 50 }],
			}),
		);

		// Assert
		expect(
			drawn.branches.features.map((f) => [
				f.properties.name,
				f.properties.type,
			]),
		).toEqual([
			["ab", "line"],
			["bc", "transformer"],
		]);
		expect(drawn.branches.features[0]?.geometry.coordinates).toEqual([
			[1, 50],
			[2, 51],
		]);
	});

	test("fans a link with three ports from bus0 as one feature holding a leg to each drawn port", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: [...FOUR_BUSES, { name: "a-twin", x: 1, y: 50 }],
				links: [
					{
						name: "fan",
						bus0: "a",
						bus1: "b",
						bus2: "c",
						bus3: null,
						p_nom: 10,
					},
					{
						name: "stacked",
						bus0: "a",
						bus1: "a-twin",
						bus2: "b",
						bus3: "",
						p_nom: 10,
					},
					{ name: "nowhere", bus0: "a", bus1: "a-twin", p_nom: 10 },
				],
			}),
		);

		// Assert
		expect(
			drawn.links.features.map((f) => [
				f.properties.name,
				f.geometry.type,
				f.geometry.coordinates,
				f.properties.offsetInPixels,
			]),
		).toEqual([
			[
				"fan",
				"MultiLineString",
				[
					[
						[1, 50],
						[2, 51],
					],
					[
						[1, 50],
						[3, 52],
					],
				],
				0,
			],
			[
				"stacked",
				"LineString",
				[
					[1, 50],
					[2, 51],
				],
				0,
			],
		]);
	});

	test("offsets parallel branches between the same two buses to distinct sides, whichever way they run", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				lines: [
					{ name: "ab1", bus0: "a", bus1: "b" },
					{ name: "ab2", bus0: "b", bus1: "a" },
					{ name: "bc", bus0: "b", bus1: "c" },
				],
				links: [
					{ name: "ab-link", bus0: "a", bus1: "b" },
					{ name: "ba-link", bus0: "b", bus1: "a" },
				],
			}),
		);

		// Assert
		const sides = screenSides([
			...drawn.branches.features,
			...drawn.links.features.flatMap((f) =>
				f.geometry.type === "LineString"
					? [{ ...f, geometry: f.geometry }]
					: [],
			),
		]);
		const parallel = ["ab1", "ab2", "ab-link", "ba-link"].map((name) =>
			sides.get(name),
		);
		expect(sides.get("bc")).toBe(0);
		expect(new Set(parallel).size).toBe(4);
		expect(parallel.reduce((sum = 0, side = 0) => sum + side, 0)).toBe(0);
	});

	test("offsets a link with one drawn leg against the branch beside it, but not a fan's legs", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				lines: [
					{ name: "ab", bus0: "a", bus1: "b" },
					{ name: "bc", bus0: "b", bus1: "c" },
				],
				links: [
					{ name: "fan", bus0: "a", bus1: "b", bus2: "c" },
					{ name: "half-drawn", bus0: "c", bus1: "b", bus2: "unset" },
				],
			}),
		);

		// Assert
		const offsets = new Map(
			[...drawn.branches.features, ...drawn.links.features].map((f) => [
				f.properties.name,
				f.properties.offsetInPixels,
			]),
		);
		expect(offsets.get("fan")).toBe(0);
		expect(offsets.get("ab")).toBe(0);
		expect(offsets.get("half-drawn")).not.toBe(0);
		expect(offsets.get("bc")).not.toBe(0);
	});

	test("scales branch widths to the largest branch it draws, not one it cannot", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				lines: [
					{ name: "drawn", bus0: "a", bus1: "b", s_nom: 100 },
					{ name: "undrawn", bus0: "a", bus1: "unset", s_nom: 10_000 },
				],
			}),
		);

		// Assert
		expect(drawn.branches.features.map((f) => f.properties.width)).toEqual([
			2.5,
		]);
	});

	test("leaves a branch it does not draw for zero length out of the width scale", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: [...FOUR_BUSES, { name: "a-twin", x: 1, y: 50 }],
				lines: [{ name: "drawn", bus0: "a", bus1: "b", s_nom: 100 }],
				transformers: [
					{ name: "stacked", bus0: "a", bus1: "a-twin", s_nom: 10_000 },
				],
			}),
		);

		// Assert
		expect(drawn.branches.features.map((f) => f.properties.width)).toEqual([
			2.5,
		]);
	});

	test("thickens a branch with its rating, from 1 px to 2.5 px for the largest", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				lines: [
					{ name: "big", bus0: "a", bus1: "b", s_nom: 400 },
					{ name: "quarter", bus0: "b", bus1: "c", s_nom: 100 },
					{ name: "unrated", bus0: "a", bus1: "c" },
				],
			}),
		);

		// Assert
		expect(drawn.branches.features.map((f) => f.properties.width)).toEqual([
			2.5, 1.75, 1,
		]);
	});

	test("groups a bus's markers by type and carrier, coloured by the carrier", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				carriers: [
					{ name: "wind", color: "#3b82f6" },
					{ name: "gas", color: "tab:blue" },
					{ name: "H2", color: "" },
				],
				generators: [
					{ name: "w1", bus: "a", carrier: "wind", p_nom: 30 },
					{ name: "w2", bus: "a", carrier: "wind", p_nom: 70 },
					{ name: "gas", bus: "a", carrier: "gas", p_nom: 25 },
					{ name: "lost", bus: "unset", carrier: "gas", p_nom: 25 },
				],
				loads: [
					{ name: "l1", bus: "a", p_set: 4 },
					{ name: "l2", bus: "a", p_set: 6 },
				],
				storage_units: [{ name: "battery", bus: "a", p_nom: 5 }],
				stores: [{ name: "tank", bus: "a", carrier: "H2", e_nom: 9 }],
			}),
		);

		// Assert
		expect(
			drawn.markers.features.map(({ properties: p }) => [
				p.glyph,
				p.color,
				p.outline,
				p.count,
			]),
		).toEqual([
			["generator", "#3b82f6", false, 2],
			["generator", null, false, 1],
			["load", null, false, 2],
			["storage_unit", null, false, 1],
			["storage_unit", null, true, 1],
		]);
		expect(
			new Set(drawn.markers.features.map((f) => f.properties.bus)),
		).toEqual(new Set(["a"]));
	});

	test("sizes markers 9 to 20 px by the square root of their share of the largest", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				generators: [
					{ name: "big", bus: "a", carrier: "gas", p_nom: 400 },
					{ name: "quarter", bus: "b", carrier: "gas", p_nom: 100 },
					{ name: "unrated", bus: "c", carrier: "gas" },
				],
				loads: [{ name: "only-load", bus: "a", p_set: 1 }],
			}),
		);

		// Assert
		expect(drawn.markers.features.map((f) => f.properties.size)).toEqual([
			20, 20, 14.5, 9,
		]);
	});

	test("spreads a bus's markers on an arc above it, centred over the bus", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				generators: [
					{ name: "g", bus: "a", carrier: "gas", p_nom: 1 },
					{ name: "s", bus: "b", carrier: "solar", p_nom: 1 },
				],
				loads: [{ name: "l", bus: "a", p_set: 1 }],
			}),
		);

		// Assert
		const [left = [0, 0], right = [0, 0], alone = [0, 0]] =
			drawn.markers.features.map((f): [number, number] => [
				f.properties.offsetXInIconUnits,
				f.properties.offsetYInIconUnits,
			]);
		expect(left[0]).toBeLessThan(0);
		expect(right[0]).toBeCloseTo(-left[0]);
		expect(left[1]).toBeLessThan(0);
		expect(right[1]).toBeCloseTo(left[1]);
		expect(alone[0]).toBeCloseTo(0);
		expect(alone[1]).toBeLessThan(0);
	});
});

describe("drawNetwork branch symbols", () => {
	const symbols = (drawn: ReturnType<typeof drawNetwork>) =>
		drawn.symbols.features.map(
			({
				geometry,
				properties: { offsetXInIconUnits, offsetYInIconUnits, ...rest },
			}) => ({
				at: geometry.coordinates,
				...rest,
				offset: [offsetXInIconUnits, offsetYInIconUnits],
			}),
		);

	test("puts one upright transformer symbol at each transformer's midpoint", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				transformers: [{ name: "t", bus0: "a", bus1: "c" }],
			}),
		);

		// Assert
		expect(symbols(drawn)).toMatchObject([
			{ glyph: "transformer", rotate: 0, offset: [0, 0] },
		]);
	});

	test("puts a symbol on its leg as MapLibre draws it, straight on the Mercator map", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: [
					{ name: "south-west", x: 5, y: 47 },
					{ name: "north-east", x: 15, y: 55 },
				],
				transformers: [{ name: "t", bus0: "south-west", bus1: "north-east" }],
			}),
		);

		// Assert
		const mercatorY = (lat: number) =>
			-Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
		const [at] = symbols(drawn).map((symbol) => symbol.at);
		expect(at?.[0]).toBeCloseTo(10);
		expect(mercatorY(at?.[1] ?? 0)).toBeCloseTo(
			(mercatorY(47) + mercatorY(55)) / 2,
		);
		expect(at?.[1]).not.toBeCloseTo(51);
	});

	test("draws neither a transformer between buses at one spot nor its symbol", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: [...FOUR_BUSES, { name: "a-twin", x: 1, y: 50 }],
				transformers: [{ name: "t", bus0: "a", bus1: "a-twin" }],
			}),
		);

		// Assert
		expect(drawn.branches.features).toEqual([]);
		expect(drawn.symbols.features).toEqual([]);
	});

	test("draws no link or arrow between buses MapLibre puts at one spot near the pole", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: [
					{ name: "north", x: 1, y: 86 },
					{ name: "further-north", x: 1, y: 87 },
				],
				links: [{ name: "polar", bus0: "north", bus1: "further-north" }],
			}),
		);

		// Assert
		expect(drawn.links.features).toEqual([]);
		expect(drawn.symbols.features).toEqual([]);
	});

	test("moves the symbols of parallel transformers apart, as their lines are", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				transformers: [
					{ name: "t1", bus0: "a", bus1: "b" },
					{ name: "t2", bus0: "b", bus1: "a" },
				],
			}),
		);

		// Assert
		const [first, second] = symbols(drawn).map(({ offset }) => offset);
		expect(first).not.toEqual([0, 0]);
		expect(second?.[0]).toBeCloseTo(-(first?.[0] ?? 0));
		expect(second?.[1]).toBeCloseTo(-(first?.[1] ?? 0));
	});

	test("points a link's arrow from bus0 to bus1, beside its line when offset", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				links: [
					{ name: "east", bus0: "a", bus1: "b" },
					{ name: "west", bus0: "b", bus1: "a" },
				],
			}),
		);

		// Assert
		const [east, west] = symbols(drawn);
		expect(east?.glyph).toBe("arrow");
		expect(east?.rotate).toBeLessThan(0);
		expect(east?.rotate).toBeGreaterThan(-90);
		expect(west?.rotate).toBeCloseTo((east?.rotate ?? 0) + 180);
		expect(east?.offset[1]).not.toBe(0);
		expect(west?.offset[1]).toBeCloseTo(east?.offset[1] ?? 0);
	});

	test("points an arrow along a link between buses at the pole", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: [
					{ name: "pole-west", x: 1, y: -90 },
					{ name: "pole-east", x: 2, y: -90 },
				],
				links: [{ name: "polar", bus0: "pole-west", bus1: "pole-east" }],
			}),
		);

		// Assert
		const [arrow] = symbols(drawn);
		expect(arrow?.rotate).toBeCloseTo(0);
		expect(arrow?.at.every(Number.isFinite)).toBe(true);
	});

	test("gives each leg of a fan its own arrow at the leg's midpoint", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				links: [{ name: "fan", bus0: "a", bus1: "b", bus2: "c" }],
			}),
		);

		// Assert
		expect(symbols(drawn).map(({ offset }) => offset)).toEqual([
			[0, 0],
			[0, 0],
		]);
	});
});

describe("drawNetwork markers", () => {
	test("labels a marker's count with the formatter it is given", () => {
		// Act
		const drawn = drawNetwork(
			networkMap({
				buses: FOUR_BUSES,
				generators: [
					{ name: "g1", bus: "a", carrier: "gas" },
					{ name: "g2", bus: "a", carrier: "gas" },
				],
			}),
			(count) => `n=${count}`,
		);

		// Assert
		expect(drawn.markers.features[0]?.properties).toMatchObject({
			count: 2,
			label: "n=2",
		});
	});

	test("sizes a bus's loads by their summed demand, a negative load included", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				loads: [
					{ name: "demand", bus: "a", p_set: 100 },
					{ name: "feed-in", bus: "a", p_set: -90 },
					{ name: "small", bus: "b", p_set: 10 },
				],
			}),
		);

		// Assert
		expect(drawn.markers.features.map((f) => f.properties.size)).toEqual([
			20, 20,
		]);
	});
});

test("draws more buses and lines than a function call takes arguments", () => {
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

	map.lines = {
		name: Array.from({ length: count - 1 }, (_, i) => `l${i}`),
		bus0: Array.from({ length: count - 1 }, (_, i) => `b${i}`),
		bus1: Array.from({ length: count - 1 }, (_, i) => `b${i + 1}`),
		s_nom: Array.from({ length: count - 1 }, (_, i) => i),
		length: Array.from({ length: count - 1 }, () => null),
	};

	// Act
	const drawn = draw(map);

	// Assert
	expect(drawn.bounds?.[0]).toEqual([-10, 50]);
	expect(drawn.branches.features).toHaveLength(count - 1);
}, 30_000);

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

		// Act / Assert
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

	test("declares regular and bold Figtree for the map's own text", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		expect(quiet["font-faces"]?.[MAP_FONT]).toEqual(MAP_FONT_FACES);
		expect(quiet["font-faces"]?.[MAP_FONT_BOLD]).toEqual(MAP_FONT_BOLD_FACES);
		expect(
			[...MAP_FONT_FACES, ...MAP_FONT_BOLD_FACES].map(
				(face) => face.url.split("/").at(-1)?.split("?")[0],
			),
		).toEqual([
			"figtree-latin-wght-normal.woff2",
			"figtree-latin-ext-wght-normal.woff2",
			"figtree-latin-700-normal.woff2",
			"figtree-latin-ext-700-normal.woff2",
		]);
		expect(MAP_FONT_BOLD_FACES.map((face) => face["unicode-range"])).toEqual(
			MAP_FONT_FACES.map((face) => face["unicode-range"]),
		);
	});

	test("leaves the style's sources and glyphs as they are", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		expect(quiet.sources).toBe(STYLE.sources);
		expect(quiet.glyphs).toBe(STYLE.glyphs);
	});
});
