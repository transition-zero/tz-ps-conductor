import { expect, test } from "vitest";
import {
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
