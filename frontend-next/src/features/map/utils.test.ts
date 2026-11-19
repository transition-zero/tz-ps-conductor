import { describe, expect, test } from "vitest";
import {
	drawNetwork,
	fitPadding,
	isPlausible,
	networkMapQueryOptions,
} from "@/features/map/utils";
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

// Where a branch lands: MapLibre offsets a line to the right of the way it is drawn, and
// the buses' names run west to east, so a line drawn east to west lands the other way.
function screenSide(feature: {
	properties: { offset: number };
	geometry: { coordinates: number[][] };
}) {
	const [[x0 = 0] = [], [x1 = 0] = []] = feature.geometry.coordinates;
	return feature.properties.offset * (x0 < x1 ? 1 : -1);
}

function screenSides(
	features: {
		properties: { name: string; offset: number };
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

	test("draws a line or transformer only when both its buses are drawn", () => {
		// Act
		const drawn = drawNetwork(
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

	test("fans a link with three ports from bus0, one leg to each drawn port, every leg named for the link", () => {
		// Act
		const drawn = drawNetwork(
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
				f.geometry.coordinates,
			]),
		).toEqual([
			[
				"fan",
				[
					[1, 50],
					[2, 51],
				],
			],
			[
				"fan",
				[
					[1, 50],
					[3, 52],
				],
			],
			[
				"stacked",
				[
					[1, 50],
					[2, 51],
				],
			],
		]);
	});

	test("offsets parallel branches between the same two buses to distinct sides, whichever way they run", () => {
		// Act
		const drawn = drawNetwork(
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
			...drawn.links.features,
		]);
		const parallel = ["ab1", "ab2", "ab-link", "ba-link"].map((name) =>
			sides.get(name),
		);
		expect(sides.get("bc")).toBe(0);
		expect(new Set(parallel).size).toBe(4);
		expect(parallel.reduce((sum = 0, side = 0) => sum + side, 0)).toBe(0);
	});

	test("offsets each drawn leg of a link fan against the branches beside it", () => {
		// Act
		const drawn = drawNetwork(
			networkMap({
				buses: FOUR_BUSES,
				lines: [{ name: "ac", bus0: "a", bus1: "c" }],
				links: [
					{ name: "fan", bus0: "a", bus1: "b", bus2: "c" },
					{ name: "ab", bus0: "a", bus1: "b" },
					{ name: "half-drawn", bus0: "c", bus1: "b", bus2: "unset" },
				],
			}),
		);

		// Assert
		const legs = [...drawn.branches.features, ...drawn.links.features].map(
			(f) => ({
				name: f.properties.name,
				ends: f.geometry.coordinates.map(([x]) => x).sort(),
				side: screenSide(f),
			}),
		);
		const between = (x0: number, x1: number) =>
			legs
				.filter(({ ends }) => ends[0] === x0 && ends[1] === x1)
				.map(({ side }) => side);
		expect(new Set(between(1, 2)).size).toBe(2);
		expect(new Set(between(1, 3)).size).toBe(2);
		expect(between(2, 3)).toEqual([0]);
	});

	test("thickens a branch with its rating, from 1 px to 2.5 px for the largest", () => {
		// Act
		const drawn = drawNetwork(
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
		const drawn = drawNetwork(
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
		const drawn = drawNetwork(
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
		const drawn = drawNetwork(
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
			drawn.markers.features.map((f) => f.properties.offset);
		expect(left[0]).toBeLessThan(0);
		expect(right[0]).toBeCloseTo(-left[0]);
		expect(left[1]).toBeLessThan(0);
		expect(right[1]).toBeCloseTo(left[1]);
		expect(alone[0]).toBeCloseTo(0);
		expect(alone[1]).toBeLessThan(0);
	});
});

describe("drawNetwork markers", () => {
	test("sizes a bus's loads by their summed demand, a negative load included", () => {
		// Act
		const drawn = drawNetwork(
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
});

describe("fitPadding", () => {
	test("keeps the design's padding in a large pane", () => {
		// Act / Assert
		expect(fitPadding(1440, 800)).toEqual({
			top: 90,
			bottom: 60,
			left: 120,
			right: 120,
		});
	});

	test("shrinks with a small pane, leaving most of it for the network", () => {
		// Act
		const padding = fitPadding(200, 100);

		// Assert
		expect(padding.top + padding.bottom).toBeLessThan(50);
		expect(padding.left + padding.right).toBeLessThan(50);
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
	const drawn = drawNetwork(map);

	// Assert
	expect(drawn.bounds?.[0]).toEqual([-10, 50]);
	expect(drawn.branches.features).toHaveLength(count - 1);
});

describe("networkMapQueryOptions", () => {
	test("caches a version's map for good, and does not read it again on mount after a failure", () => {
		// Act
		const options = networkMapQueryOptions("gb", "zonal", "v2");

		// Assert
		expect(options.staleTime).toBe("static");
		expect(options.retryOnMount).toBe(false);
	});

	test("lets the current map, read without a version, go stale", () => {
		// Act
		const options = networkMapQueryOptions("gb", "zonal", undefined);

		// Assert
		expect(options.staleTime).not.toBe("static");
		expect(options.retryOnMount).toBe(false);
	});
});
