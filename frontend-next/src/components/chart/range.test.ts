import { expect, test } from "vitest";
import { valueRange } from "@/components/chart/range";
import type { ChartEntry } from "@/components/chart/types";

const entry = (values: number[], negative: number[]): ChartEntry => ({
	label: "Entry",
	colour: "#000000",
	values,
	negative,
});

test("a stacked range runs from the lowest stack below zero to the highest above it, over every panel", () => {
	// Act
	const range = valueRange(
		[
			[entry([6, 2], [0, -1]), entry([8, 1], [-2, -3])],
			[entry([3, 0], [0, -1])],
		],
		true,
	);

	// Assert
	expect(range).toEqual([-4, 14]);
});

test("an unstacked range runs from the lowest value to the highest", () => {
	// Act
	const range = valueRange(
		[[entry([6, 2], [0, 0]), entry([8, 0], [0, -3])], [entry([3, 17], [0, 0])]],
		false,
	);

	// Assert
	expect(range).toEqual([-3, 17]);
});

test("the range always holds zero", () => {
	// Act
	const range = valueRange([[entry([1010, 1040], [0, 0])]], false);

	// Assert
	expect(range).toEqual([0, 1040]);
});

test("values all at zero give no range", () => {
	// Act
	const range = valueRange([[entry([0, 0], [0, 0])], []], false);

	// Assert
	expect(range).toBeUndefined();
});
