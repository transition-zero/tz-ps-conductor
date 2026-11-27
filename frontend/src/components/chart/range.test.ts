import { expect, test } from "vitest";
import { roundTicks, valueRange } from "@/components/chart/range";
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
		{ stacked: true },
	);

	// Assert
	expect(range).toEqual([-4, 14]);
});

test("an unstacked range runs from the lowest value to the highest", () => {
	// Act
	const range = valueRange(
		[[entry([6, 2], [0, 0]), entry([8, 0], [0, -3])], [entry([3, 17], [0, 0])]],
		{ stacked: false },
	);

	// Assert
	expect(range).toEqual([-3, 17]);
});

test("the range always holds zero", () => {
	// Act
	const range = valueRange([[entry([1010, 1040], [0, 0])]], { stacked: false });

	// Assert
	expect(range).toEqual([0, 1040]);
});

test("values all at zero give no range", () => {
	// Act
	const range = valueRange([[entry([0, 0], [0, 0])], []], { stacked: false });

	// Assert
	expect(range).toBeUndefined();
});

test.each([
	[[0, 6047], 2, [0, 5000, 10_000]],
	[[-1430, 5230], 4, [-2000, 0, 2000, 4000, 6000]],
	[[0, 1.3], 3, [0, 0.5, 1, 1.5]],
	[
		[0, 1.3],
		13,
		[0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3],
	],
	[[0, 0.07], 7, [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07]],
] as const)(
	"%j in about %d steps is ticked %j, ending on both ends",
	(range, count, ticks) => {
		// Act
		const rounded = roundTicks(range, count);

		// Assert
		expect(rounded).toEqual(ticks);
	},
);

test("a position only below zero counts towards the range", () => {
	// Act
	const range = valueRange([[entry([], [-5, -2])]], { stacked: false });

	// Assert
	expect(range).toEqual([-5, 0]);
});

test("a banded range counts a band and a reference longer than the values", () => {
	// Arrange
	const banded: ChartEntry = {
		...entry([10, 10], []),
		band: { lower: [0, 0, 0, 0], upper: [20, 20, 20, 400] },
		reference: [0, 0, -50],
	};

	// Act
	const range = valueRange([[banded]], { stacked: false, banded: true });

	// Assert
	expect(range).toEqual([-50, 400]);
});
