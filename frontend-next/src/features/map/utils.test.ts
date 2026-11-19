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
