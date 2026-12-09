import { expect, test } from "vitest";
import {
	meanPerStep,
	rampColour,
	scaled,
	scaleOf,
} from "@/features/visualisation/map-views";

test("an unlimited value stays off the scale and takes the ramp's top colour", () => {
	// Act
	const scale = scaleOf(false, [[10, Number.POSITIVE_INFINITY, 20, null]]);

	// Assert
	expect(scale).toEqual({ low: 10, high: 20 });
	expect(
		rampColour(
			false,
			scaled(scale ?? { low: 0, high: 0 }, Number.POSITIVE_INFINITY),
		),
	).toBe(rampColour(false, 1));
	expect(rampColour(false, Number.NaN)).toBe(rampColour(false, 0));
});

test("the timeline's mean skips an unlimited value", () => {
	// Act
	const mean = meanPerStep([
		{
			starts: [0, 1],
			values: new Map([
				["a", [2, Number.POSITIVE_INFINITY]],
				["b", [4, 6]],
			]),
			unit: null,
			ignored: [],
		},
	]);

	// Assert
	expect(mean).toEqual([3, 6]);
});

test("the timeline's mean runs to the last step, empty steps included", async () => {
	// Act
	const mean = meanPerStep([
		{
			starts: [0, 1, 2, 3, 4, 5],
			values: new Map([["a", [null, 5, null, 7, null, null]]]),
			unit: null,
			ignored: [],
		},
	]);

	// Assert
	expect(mean).toEqual([0, 5, 0, 7, 0, 0]);
});
