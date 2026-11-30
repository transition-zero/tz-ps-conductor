import { describe, expect, test } from "vitest";
import { MAX_ZOOM } from "@/features/map/constants";
import { clusterIndex, drawZoom } from "@/features/map/draw-zoom";
import type { MapData } from "@/features/map/map-reads";
import {
	atBuses,
	drawNetwork,
	isPlausible,
	selectionOf,
} from "@/features/map/network";
import { networkMap } from "@/test/network-map";

const FORMAT = {
	count: (count: number) => String(count),
	buses: (count: number) => `${count} buses`,
};

function draw(map: MapData, format = FORMAT) {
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
		expect(isPlausible(x, y)).toBe(plausible);
	});

	test("an unset coordinate counts as PyPSA's default of 0", () => {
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
					{ name: "l1", bus: "a" },
					{ name: "l2", bus: "a" },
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
				loads: [{ name: "only-load", bus: "a" }],
			}),
		);

		// Assert
		expect(drawn.markers.features.map((f) => f.properties.size)).toEqual([
			20, 9, 14.5, 9,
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
				// Two markers of one size, so the arc alone decides the offsets: an
				// offset is in the marker's own icon units, which its size scales.
				storage_units: [{ name: "battery", bus: "a", p_nom: 1 }],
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

describe("selectionOf", () => {
	const network = drawNetwork(
		networkMap({
			buses: [
				{ name: "North", x: 1, y: 50 },
				{ name: "Heat", x: 1, y: 50 },
			],
			generators: [
				{ name: "north wind", bus: "North", carrier: "wind", p_nom: 10 },
				{ name: "heat wind", bus: "Heat", carrier: "wind", p_nom: 90 },
			],
		}),
		FORMAT,
	);
	const id = network.markers[0]?.properties.id;

	test("picks a marker's largest member", () => {
		// Act / Assert
		expect(selectionOf(network, "markers", { id })).toEqual({
			type: "generators",
			name: "heat wind",
		});
	});

	test("picks a marker's largest member at the lit buses when it has one", () => {
		// Act / Assert
		expect(selectionOf(network, "markers", { id }, new Set(["North"]))).toEqual(
			{ type: "generators", name: "north wind" },
		);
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

	test("draws every load marker at the minimum size, as the map reads no demand", () => {
		// Act
		const drawn = draw(
			networkMap({
				buses: FOUR_BUSES,
				loads: [
					{ name: "demand", bus: "a" },
					{ name: "feed-in", bus: "a" },
					{ name: "small", bus: "b" },
				],
			}),
		);

		// Assert
		expect(drawn.markers.features.map((f) => f.properties.size)).toEqual([
			9, 9,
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
