import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";
import type {
	LayerSpecification,
	StyleSpecification,
} from "@vis.gl/react-maplibre";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	BASEMAP_INK,
	CLUSTER_MAX_ZOOM,
	GLYPH_HALO,
	MAP_FONT,
	MAP_FONT_FACES,
	MAX_ZOOM,
	TABLE_PX,
} from "@/features/map/constants";
import {
	atBuses,
	clusterIndex,
	drawGlyph,
	drawNetwork,
	drawZoom,
	holds,
	isPlausible,
	quietBasemap,
	settleTable,
} from "@/features/map/utils";
import { networkMap } from "@/test/network-map";

const FORMAT = {
	count: (count: number) => String(count),
	buses: (count: number) => `${count} buses`,
};

function draw(map: NetworkMap, format = FORMAT) {
	return drawZoom(drawNetwork(map, format), MAX_ZOOM, null);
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
		const network = drawNetwork(
			networkMap({ buses: [...FOUR_BUSES, { name: "far", x: 200, y: 10 }] }),
			FORMAT,
		);
		const drawn = drawZoom(network, MAX_ZOOM, null);

		// Assert
		expect(drawn.buses.features.map((f) => f.properties.name)).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(drawn.buses.features[0]?.geometry.coordinates).toEqual([1, 50]);
		expect(network.hidden).toBe(2);
		expect(network.bounds).toEqual([
			[1, 50],
			[3, 52],
		]);
	});

	test("has no bounds when no bus is plausible", () => {
		// Act
		const drawn = drawNetwork(
			networkMap({ buses: [{ name: "unset" }] }),
			FORMAT,
		);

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
	const symbols = (drawn: ReturnType<typeof draw>) =>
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
	test.each([
		"var(--x, url(https://example.test/a.png))",
		"VAR(--x, url(https://example.test/a.png))",
		"env(safe-area-inset-top, url(https://example.test/a.png))",
		"Env(x)",
	])(
		"drops a carrier colour that refers to a variable, which could resolve to an image: %s",
		(color) => {
			// Act
			const network = drawNetwork(
				networkMap({
					buses: FOUR_BUSES,
					generators: [{ name: "g", bus: "a", carrier: "gas" }],
					carriers: [{ name: "gas", color }],
				}),
				FORMAT,
			);

			// Assert
			expect(network.carriers.get("gas")?.color).toBeNull();
			expect(network.markers[0]?.properties.color).toBeNull();
		},
	);

	test("labels a marker's count with the formatter it is given", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				generators: [
					{ name: "g1", bus: "a", carrier: "gas" },
					{ name: "g2", bus: "a", carrier: "gas" },
				],
			}),
			{ ...FORMAT, count: (count) => `n=${count}` },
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
	const network = drawNetwork(map, FORMAT);
	const drawn = drawZoom(network, MAX_ZOOM, null);
	const clustered = drawZoom(network, 5, clusterIndex(network, new Set()));

	// Assert
	expect(network.bounds?.[0]).toEqual([-10, 50]);
	expect(drawn.branches.features).toHaveLength(count - 1);
	expect(clustered.bubbles.features).not.toEqual([]);
}, 30_000);

const NONE = new Set<string>();

function grid(
	prefix: string,
	count: number,
	step: number,
	[x, y]: [number, number] = [6, 47.5],
) {
	return Array.from({ length: count }, (_, i) => ({
		name: `${prefix}${String(i).padStart(3, "0")}`,
		x: x + (i % 10) * step,
		y: y + Math.floor(i / 10) * step,
	}));
}

function drawAt(
	map: NetworkMap,
	zoom: number,
	keep: ReadonlySet<string> = NONE,
) {
	const network = drawNetwork(map, FORMAT);
	return drawZoom(network, zoom, clusterIndex(network, keep));
}

const busNames = (drawn: ReturnType<typeof drawAt>) =>
	drawn.buses.features.map((f) => f.properties.name);

const busCount = (drawn: ReturnType<typeof drawAt>) =>
	[...drawn.buses.features, ...drawn.bubbles.features].reduce(
		(sum, f) => sum + f.properties.buses,
		0,
	);

describe("clustering", () => {
	test("a network of 60 buses or fewer never clusters, and draws every bus in full", () => {
		// Arrange
		const small = drawNetwork(
			networkMap({ buses: grid("b", 60, 0.001) }),
			FORMAT,
		);

		// Act
		const index = clusterIndex(small, NONE);
		const drawn = drawZoom(small, 0, index);

		// Assert
		expect(index).toBeNull();
		expect(drawn.bubbles.features).toEqual([]);
		expect(drawn.buses.features).toHaveLength(60);
		expect(drawn.buses.features.every((f) => f.properties.full)).toBe(true);
		expect(
			drawAt(networkMap({ buses: grid("b", 61, 0.001) }), 0).bubbles.features,
		).toHaveLength(1);
	});

	test("counts buses without coordinates towards the 60-bus limit", () => {
		// Arrange
		const unplaced = Array.from({ length: 59 }, (_, i) => ({
			name: `u${i}`,
			x: null,
			y: null,
		}));
		const map = networkMap({ buses: [...grid("b", 2, 0.0001), ...unplaced] });

		// Act
		const drawn = drawAt(map, 0);

		// Assert
		expect(drawn.bubbles.features).toHaveLength(1);
	});

	test("gathers buses by their distance on screen at the current zoom", () => {
		// Arrange
		const wide = networkMap({ buses: grid("b", 100, 1) });
		const tight = networkMap({ buses: grid("b", 100, 0.5) });

		// Act / Assert
		expect(drawAt(wide, 5).bubbles.features).not.toEqual([]);
		expect(drawAt(wide, 6).bubbles.features).toEqual([]);
		expect(busNames(drawAt(wide, 6))).toHaveLength(100);
		expect(drawAt(tight, 6).bubbles.features).not.toEqual([]);
		expect(drawAt(tight, 7).bubbles.features).toEqual([]);
	});

	test("stops gathering buses past one fixed zoom", () => {
		// Arrange
		const map = networkMap({ buses: grid("b", 100, 0.0001) });

		// Act / Assert
		expect(drawAt(map, CLUSTER_MAX_ZOOM).bubbles.features).toHaveLength(1);
		expect(drawAt(map, CLUSTER_MAX_ZOOM + 1).bubbles.features).toEqual([]);
	});

	test("gathers buses on the world's edges too, and accounts for every bus at every zoom", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("b", 64, 1),
				{ name: "east", x: 180, y: 10 },
				{ name: "east2", x: 179.999, y: 10 },
				{ name: "west", x: -180, y: -10 },
				{ name: "west2", x: -179.999, y: -10 },
				{ name: "north", x: 30, y: 90 },
				{ name: "south", x: -30, y: -90 },
			],
		});

		// Act / Assert
		expect(busNames(drawAt(map, 3))).not.toEqual(
			expect.arrayContaining(["east"]),
		);
		expect(busNames(drawAt(map, 3))).not.toEqual(
			expect.arrayContaining(["west"]),
		);
		for (let zoom = 0; zoom <= MAX_ZOOM; zoom += 1)
			expect(busCount(drawAt(map, zoom))).toBe(70);
	});

	test("a bubble counts its buses, sized 22 to 64 px by the square root of its share of the largest installed MW", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
			],
			generators: [
				{ name: "g1", bus: "w000", p_nom: 300 },
				{ name: "g2", bus: "e000", p_nom: 100 },
			],
			storage_units: [{ name: "s1", bus: "w001", p_nom: 100 }],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		const network = drawNetwork(map, FORMAT);
		const index = clusterIndex(network, NONE);
		for (const { properties } of drawn.bubbles.features)
			expect(properties.expansion).toBe(
				index?.getClusterExpansionZoom(properties.id),
			);
		expect(
			drawn.bubbles.features
				.map((f) => f.properties)
				.sort((a, b) => b.size - a.size),
		).toEqual([
			expect.objectContaining({ buses: 40, label: "40", size: 64 }),
			expect.objectContaining({ buses: 40, label: "40", size: 43 }),
		]);
	});

	test("a bubble without installed MW is sized by its share of the buses", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 10, 0.001, [12, 50]),
				...grid("n", 10, 0.001, [12, 55]),
				...grid("s", 10, 0.001, [12, 45]),
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.bubbles.features.map((f) => f.properties.size).sort()).toEqual(
			[43, 43, 43, 64],
		);
	});

	test("buses at identical coordinates show as one bus, labelled with their count, at every zoom", () => {
		// Arrange
		const twins = [
			{ name: "b000-hydrogen", x: 6, y: 47.5 },
			{ name: "b000-heat", x: 6, y: 47.5 },
		];
		const small = networkMap({ buses: [...FOUR_BUSES, ...twins] });
		const large = networkMap({ buses: [...grid("b", 70, 1), ...twins] });

		// Act
		const drawn = draw(
			networkMap({
				buses: [...FOUR_BUSES, { name: "a-twin", x: 1, y: 50 }],
			}),
		);

		// Assert
		expect(drawn.buses.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({ name: "a", label: "2 buses", buses: 2 }),
			expect.objectContaining({ name: "b", label: "b", buses: 1 }),
			expect.objectContaining({ name: "c", label: "c", buses: 1 }),
		]);
		expect(busNames(drawAt(small, 0))).toHaveLength(4);
		for (let zoom = 0; zoom <= MAX_ZOOM; zoom += 1) {
			const drawnAt = drawAt(large, zoom);
			const names = busNames(drawnAt);
			expect(names).not.toContain("b000-hydrogen");
			expect(names).not.toContain("b000-heat");
			expect(busCount(drawnAt)).toBe(72);
		}
		expect(
			drawAt(large, MAX_ZOOM).buses.features.map((f) => f.properties),
		).toContainEqual(
			expect.objectContaining({ name: "b000", buses: 3, label: "3 buses" }),
		);
	});

	test("hides lines inside a bubble and merges the rest between two ends, thickened 1 to 4 px by summed capacity", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
				{ name: "solo", x: 9, y: 54 },
			],
			lines: [
				{ name: "inside", bus0: "w000", bus1: "w001", s_nom: 1000 },
				{ name: "across", bus0: "w000", bus1: "e000", s_nom: 300 },
				{ name: "to-solo", bus0: "solo", bus1: "e005", s_nom: 200 },
			],
			transformers: [{ name: "t", bus0: "w002", bus1: "e001", s_nom: 100 }],
			links: [{ name: "dc", bus0: "e002", bus1: "w003", p_nom: 400 }],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.branches.features).toEqual([]);
		expect(drawn.links.features).toEqual([]);
		const merged = drawn.merged.features.sort(
			(a, b) => a.properties.width - b.properties.width,
		);
		expect(merged.map((f) => f.properties.width)).toEqual([2.5, 4]);
		expect(merged[0]?.geometry.coordinates).toContainEqual([9, 54]);
	});

	test("a merged line counts its lines, transformers and links apart, each with its own capacity", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
			],
			lines: [
				{ name: "a", bus0: "w000", bus1: "e000", s_nom: 300 },
				{ name: "b", bus0: "e001", bus1: "w001", s_nom: 200 },
				{ name: "inside", bus0: "w000", bus1: "w001", s_nom: 999 },
			],
			transformers: [{ name: "a", bus0: "w002", bus1: "e001", s_nom: 100 }],
			links: [
				{ name: "fan", bus0: "w003", bus1: "e002", bus2: "e003", p_nom: 400 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.merged.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({
				lines: 2,
				lineCapacity: 500,
				transformers: 1,
				transformerCapacity: 100,
				links: 1,
				linkCapacity: 400,
			}),
		]);
	});

	test("a merged line keeps the width scale of every branch when a type is hidden, and sizes itself by what is left", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [
					...grid("w", 40, 0.001, [6, 50]),
					...grid("e", 40, 0.001, [12, 50]),
				],
				lines: [{ name: "a", bus0: "w000", bus1: "e000", s_nom: 900 }],
				links: [{ name: "k", bus0: "e001", bus1: "w001", p_nom: 100 }],
			}),
			FORMAT,
		);
		const index = clusterIndex(network, NONE);

		// Act
		const shown = drawZoom(network, 5, index);
		const linksOnly = drawZoom(network, 5, index, new Set(["lines"]));

		// Assert
		expect(shown.merged.features[0]?.properties.width).toBe(4);
		expect(linksOnly.merged.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({
				lines: 0,
				lineCapacity: 0,
				links: 1,
				linkCapacity: 100,
				width: 1 + 3 * Math.sqrt(0.1),
			}),
		]);
	});

	test("hiding buses keeps their features for their names, marked as not shown", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({ buses: [{ name: "North", x: 10, y: 54 }] }),
			FORMAT,
		);

		// Act
		const drawn = drawZoom(network, MAX_ZOOM, null, new Set(["buses"]));

		// Assert
		expect(drawn.buses.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({
				name: "North",
				label: "North",
				buses: 1,
				full: true,
				shown: false,
				kept: false,
				selected: false,
				fade: 1,
			}),
		]);
	});

	test("joins two bubbles by their only intertie, with or without a lone bus elsewhere", () => {
		// Arrange
		const buses = [
			...grid("w", 40, 0.001, [6, 50]),
			...grid("e", 40, 0.001, [12, 50]),
		];
		const lines = [{ name: "across", bus0: "w000", bus1: "e000", s_nom: 300 }];

		// Act
		const bubblesOnly = drawAt(networkMap({ buses, lines }), 5);
		const withLoneBus = drawAt(
			networkMap({ buses: [...buses, { name: "solo", x: 9, y: 54 }], lines }),
			5,
		);

		// Assert
		expect(bubblesOnly.bubbles.features).toHaveLength(2);
		expect(bubblesOnly.merged.features).toHaveLength(1);
		expect(withLoneBus.merged.features).toHaveLength(1);
	});

	test("counts a fan's capacity once between the same two ends", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 40, 0.001, [6, 50]),
				...grid("e", 40, 0.001, [12, 50]),
				{ name: "solo", x: 9, y: 54 },
			],
			lines: [{ name: "west", bus0: "solo", bus1: "w000", s_nom: 100 }],
			links: [
				{ name: "fan", bus0: "solo", bus1: "e000", bus2: "e001", p_nom: 100 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.merged.features.map((f) => f.properties.width)).toEqual([
			4, 4,
		]);
	});

	test("draws a fan's leg between two lone buses as the link, and merges its leg into a bubble", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 60, 0.001, [6, 50]),
				{ name: "solo", x: 9, y: 54 },
				{ name: "solo2", x: 14, y: 56 },
			],
			links: [
				{ name: "fan", bus0: "solo", bus1: "solo2", bus2: "w000", p_nom: 100 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.links.features).toEqual([
			expect.objectContaining({
				geometry: {
					type: "LineString",
					coordinates: [
						[9, 54],
						[14, 56],
					],
				},
			}),
		]);
		expect(drawn.symbols.features).toHaveLength(1);
		expect(drawn.merged.features).toHaveLength(1);
		expect(drawn.merged.features[0]?.geometry.coordinates).toContainEqual([
			9, 54,
		]);
	});

	test("draws a bus in full only when nothing else is within 64 px, and its markers only then", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("f", 60, 1, [-100, 30]),
				{ name: "near", x: 10, y: 50 },
				{ name: "near2", x: 10.02, y: 50 },
				{ name: "alone", x: 11, y: 50 },
				{ name: "far", x: 12, y: 50 },
			],
			generators: [
				{ name: "g1", bus: "near", p_nom: 10 },
				{ name: "g2", bus: "alone", p_nom: 10 },
			],
			transformers: [
				{ name: "dot-to-full", bus0: "near", bus1: "alone" },
				{ name: "full-to-full", bus0: "alone", bus1: "far" },
			],
		});

		// Act
		const drawn = drawAt(map, CLUSTER_MAX_ZOOM + 1);

		// Assert
		const full = new Map(
			drawn.buses.features.map((f) => [f.properties.name, f.properties.full]),
		);
		expect([full.get("near"), full.get("near2"), full.get("alone")]).toEqual([
			false,
			false,
			true,
		]);
		expect(drawn.markers.features.map((f) => f.properties.bus)).toEqual([
			"alone",
		]);
		expect(drawn.branches.features).toHaveLength(2);
		expect(drawn.symbols.features).toHaveLength(1);
		expect(drawn.symbols.features[0]?.geometry.coordinates[0]).toBeCloseTo(
			11.5,
		);
	});

	test("draws a lone bus beside a bubble as a dot", () => {
		// Arrange
		const map = networkMap({
			buses: [
				...grid("w", 70, 0.001, [6, 50]),
				{ name: "beside", x: 7.32, y: 50.0045 },
			],
		});

		// Act
		const drawn = drawAt(map, 5);

		// Assert
		expect(drawn.bubbles.features).toHaveLength(1);
		expect(drawn.buses.features.map((f) => f.properties)).toEqual([
			expect.objectContaining({ name: "beside", full: false }),
		]);
	});

	test("keeps the given buses out of bubbles, so a selected line's buses are drawn with it", () => {
		// Arrange
		const map = networkMap({
			buses: grid("w", 70, 0.001, [6, 50]),
			lines: [{ name: "selected", bus0: "w000", bus1: "w001" }],
		});

		// Act
		const drawn = drawAt(map, 5, new Set(["w000", "w001"]));

		// Assert
		expect(busNames(drawn)).toEqual(["w000", "w001"]);
		expect(drawn.branches.features.map((f) => f.properties.name)).toEqual([
			"selected",
		]);
		expect(drawn.bubbles.features.map((f) => f.properties.buses)).toEqual([68]);
	});
});

describe("settleTable", () => {
	test("a table let go below the closing height closes, and opens next at the default", () => {
		expect(settleTable(TABLE_PX.close - 1)).toEqual({
			split: false,
			height: TABLE_PX.default,
		});
	});

	test("a table let go at or above the closing height keeps its height", () => {
		expect(settleTable(TABLE_PX.close)).toEqual({ height: TABLE_PX.close });
		expect(settleTable(412)).toEqual({ height: 412 });
	});
});

describe("atBuses", () => {
	const network = drawNetwork(
		networkMap({
			buses: [
				{ name: "A", x: 1, y: 1 },
				{ name: "B", x: 2, y: 2 },
				{ name: "C", x: 3, y: 3 },
				{ name: "D", x: 0, y: 0 },
			],
			lines: [
				{ name: "a-b", bus0: "A", bus1: "B" },
				{ name: "b-c", bus0: "B", bus1: "C" },
			],
			links: [{ name: "fan", bus0: "B", bus1: "A", bus2: "C" }],
			generators: [
				{ name: "at c", bus: "C" },
				{ name: "at d", bus: "D" },
			],
		}),
		FORMAT,
	);

	test("a branch counts when any of its ports is at the buses, including a link's extra ports", () => {
		const at = new Set(["C"]);
		expect(atBuses(network, "lines", at)).toEqual(new Set(["b-c"]));
		expect(atBuses(network, "links", at)).toEqual(new Set(["fan"]));
		expect(atBuses(network, "generators", at)).toEqual(new Set(["at c"]));
		expect(atBuses(network, "buses", at)).toEqual(new Set(["C"]));
	});

	test("a bus without coordinates still counts", () => {
		expect(atBuses(network, "generators", new Set(["D"]))).toEqual(
			new Set(["at d"]),
		);
	});
});

describe("fading", () => {
	const fadesOf = (
		features: { properties: { name?: unknown; fade: number } }[],
	) =>
		Object.fromEntries(
			features.map((f) => [f.properties.name, f.properties.fade]),
		);

	test("only buses fade when edges are left alone, and a marker follows its bus", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [
					{ name: "A", x: 1, y: 50 },
					{ name: "B", x: 2, y: 51 },
				],
				lines: [{ name: "a-b", bus0: "A", bus1: "B" }],
				generators: [{ name: "g", bus: "B", carrier: "wind", p_nom: 5 }],
			}),
			FORMAT,
		);

		// Act
		const drawn = drawZoom(network, MAX_ZOOM, null, new Set(), null, {
			lit: new Set(["A"]),
			fade: 0.35,
			edges: false,
		});

		// Assert
		expect(fadesOf(drawn.buses.features)).toEqual({ A: 1, B: 0.35 });
		expect(fadesOf(drawn.branches.features)).toEqual({ "a-b": 1 });
		expect(drawn.markers.features.map((f) => f.properties.fade)).toEqual([
			0.35,
		]);
	});

	test("with edges, a branch fades unless every end is lit", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [
					{ name: "A", x: 1, y: 50 },
					{ name: "B", x: 2, y: 51 },
					{ name: "C", x: 3, y: 52 },
				],
				lines: [
					{ name: "a-b", bus0: "A", bus1: "B" },
					{ name: "b-c", bus0: "B", bus1: "C" },
				],
			}),
			FORMAT,
		);

		// Act
		const drawn = drawZoom(network, MAX_ZOOM, null, new Set(), null, {
			lit: new Set(["A", "B"]),
			fade: 0.15,
			edges: true,
		});

		// Assert
		expect(fadesOf(drawn.branches.features)).toEqual({ "a-b": 1, "b-c": 0.15 });
	});

	test("a bubble stays lit while it holds a lit bus, and a merged line while both its ends are lit", () => {
		// Arrange
		const buses = [
			...grid("w", 40, 0.001, [6, 50]),
			...grid("e", 40, 0.001, [12, 50]),
		];
		const lines = [{ name: "across", bus0: "w000", bus1: "e000", s_nom: 300 }];
		const network = drawNetwork(networkMap({ buses, lines }), FORMAT);
		const index = clusterIndex(network, NONE);
		const at = (lit: string[]) =>
			drawZoom(network, 5, index, new Set(), null, {
				lit: new Set(lit),
				fade: 0.15,
				edges: true,
			});

		// Act
		const one = at(["w001"]);
		const both = at(["w001", "e002"]);

		// Assert
		expect(one.bubbles.features.map((f) => f.properties.fade).sort()).toEqual([
			0.15, 1,
		]);
		expect(one.merged.features.map((f) => f.properties.fade)).toEqual([0.15]);
		expect(both.merged.features.map((f) => f.properties.fade)).toEqual([1]);
	});
});

test("a marker fades by its own components' buses, not its spot's", () => {
	// Arrange
	const network = drawNetwork(
		networkMap({
			buses: [
				{ name: "Electricity", x: 1, y: 50 },
				{ name: "Heat", x: 1, y: 50 },
			],
			generators: [
				{ name: "g", bus: "Electricity", carrier: "wind", p_nom: 5 },
			],
			loads: [{ name: "l", bus: "Heat", p_set: 3 }],
		}),
		FORMAT,
	);

	// Act
	const drawn = drawZoom(network, MAX_ZOOM, null, new Set(), null, {
		lit: new Set(["Electricity"]),
		fade: 0.35,
		edges: false,
	});

	// Assert
	expect(
		Object.fromEntries(
			drawn.markers.features.map((f) => [f.properties.type, f.properties.fade]),
		),
	).toEqual({ generator: 1, load: 0.35 });
});

describe("holds", () => {
	test("refuses a hit from an earlier drawing, such as a marker just switched off", () => {
		// Arrange
		const network = drawNetwork(
			networkMap({
				buses: [{ name: "North", x: 10, y: 54 }],
				generators: [{ name: "g", bus: "North", carrier: "wind", p_nom: 5 }],
			}),
			FORMAT,
		);
		const before = drawZoom(network, MAX_ZOOM, null);
		const [marker] = before.markers.features;
		const [bus] = before.buses.features;

		// Act
		const after = drawZoom(network, MAX_ZOOM, null, new Set(["generators"]));

		// Assert
		expect(holds(before, "markers", { ...marker?.properties })).toBe(true);
		expect(holds(after, "markers", { ...marker?.properties })).toBe(false);
		expect(holds(after, "buses", { ...bus?.properties })).toBe(false);
	});
});

describe("drawNetwork legend", () => {
	test("lists a carrier in use that no Carrier row declares, under its own name", () => {
		// Act
		const { legend } = drawNetwork(
			networkMap({
				buses: [{ name: "North", x: 10, y: 54, carrier: "" }],
				generators: [{ name: "g", bus: "North", carrier: "wind", p_nom: 5 }],
			}),
			FORMAT,
		);

		// Assert
		expect(legend).toEqual([{ name: "wind", label: "wind", color: null }]);
	});
});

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

	test("declares Figtree for the map's own text", () => {
		// Act
		const quiet = quietBasemap(STYLE, BASEMAP_INK.light);

		// Assert
		expect(quiet["font-faces"]?.[MAP_FONT]).toEqual(MAP_FONT_FACES);
		expect(
			MAP_FONT_FACES.map((face) => face.url.split("/").at(-1)?.split("?")[0]),
		).toEqual([
			"figtree-latin-wght-normal.woff2",
			"figtree-latin-ext-wght-normal.woff2",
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
