import { expect, test } from "vitest";
import { sharedRange } from "@/components/chart/range";
import type { ChartEntry } from "@/components/chart/types";

const entry = (values: number[], negative: number[]): ChartEntry => ({
	label: "Entry",
	colour: "#000000",
	values,
	negative,
});

test("a stacked chart runs from the lowest negative sum to the highest positive sum of any panel", () => {
	// Act
	const range = sharedRange("stacked-area", [
		[entry([6, 2], [0, -1]), entry([8, 1], [-2, -3])],
		[entry([3, 0], [0, -1])],
	]);

	// Assert: 14 and -4 on a step of 5.
	expect(range).toEqual([-5, 15]);
});

test("another type runs from the lowest to the highest value", () => {
	// Act
	const range = sharedRange("line", [
		[entry([6, 2], [0, 0]), entry([8, 0], [0, -3])],
		[entry([3, 17], [0, 0])],
	]);

	// Assert
	expect(range).toEqual([-5, 20]);
});

test("the range always holds zero", () => {
	// Act
	const range = sharedRange("line", [[entry([1010, 1040], [0, 0])]]);

	// Assert
	expect(range).toEqual([0, 1200]);
});

test("values all at zero give no range", () => {
	// Act
	const range = sharedRange("column", [[entry([0, 0], [0, 0])], []]);

	// Assert
	expect(range).toBeUndefined();
});
