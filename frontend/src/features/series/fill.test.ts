import { expect, test } from "vitest";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import { type Fill, fillGaps } from "./fill";

const LABELS = ["t0", "t1", "t2", "t3", "t4", "t5"];

const _ = undefined;

function filled(values: (ExtendedFloat | undefined)[], fill: Fill) {
	return fillGaps(values, LABELS.slice(0, values.length), fill);
}

test("a series with no gaps is kept as it is, whatever the fill", () => {
	// Act
	const result = filled([1, "NaN", 3], { method: "refuse" });

	// Assert
	expect(result).toEqual({
		values: [1, "NaN", 3],
		filled: [false, false, false],
		count: 0,
	});
});

test("refuse, the default, fills nothing and says so", () => {
	// Act
	const result = filled([1, _, 3], { method: "refuse" });

	// Assert
	expect(result).toEqual({
		problem: "Choose a fill, or upload a file with a value for every timestep.",
	});
});

test("forward fill gives each gap the value before it", () => {
	// Act
	const result = filled([1, _, _, 4, _, 6], { method: "forward" });

	// Assert
	expect(result).toEqual({
		values: [1, 1, 1, 4, 4, 6],
		filled: [false, true, true, false, true, false],
		count: 3,
	});
});

test("forward fill carries NaN and infinities as they are", () => {
	// Act
	const result = filled(["NaN", _, "-Infinity", _], { method: "forward" });

	// Assert
	expect(result).toMatchObject({
		values: ["NaN", "NaN", "-Infinity", "-Infinity"],
	});
});

test("forward fill refuses a gap at the start, which has no value before it", () => {
	// Act
	const result = filled([_, _, 3, _], { method: "forward" });

	// Assert
	expect(result).toEqual({
		problem:
			"No value comes before t0, so forward fill cannot fill the first 2 timesteps. Back fill or a constant can.",
	});
});

test("back fill gives each gap the value after it", () => {
	// Act
	const result = filled([_, 2, _, _, 5, 6], { method: "back" });

	// Assert
	expect(result).toEqual({
		values: [2, 2, 5, 5, 5, 6],
		filled: [true, false, true, true, false, false],
		count: 3,
	});
});

test("back fill refuses a gap at the end, which has no value after it", () => {
	// Act
	const result = filled([1, _, 3, _], { method: "back" });

	// Assert
	expect(result).toEqual({
		problem:
			"No value comes after t3, so back fill cannot fill the last timestep. Forward fill or a constant can.",
	});
});

test("linear interpolation puts each gap on the straight line between its neighbours", () => {
	// Act
	const result = filled([0, _, _, 3, _, 1], { method: "linear" });

	// Assert
	expect(result).toEqual({
		values: [0, 1, 2, 3, 2, 1],
		filled: [false, true, true, false, true, false],
		count: 3,
	});
});

test.each([
	[
		"the start",
		[_, 1, 2],
		"No value comes before t0, so linear interpolation cannot fill the first timestep. A constant can.",
	],
	[
		"the end",
		[1, 2, _, _],
		"No value comes after t3, so linear interpolation cannot fill the last 2 timesteps. A constant can.",
	],
])(
	"linear interpolation refuses a gap at %s rather than hold the nearest value",
	(_label, values, problem) => {
		// Act
		const result = filled(values, { method: "linear" });

		// Assert
		expect(result).toEqual({ problem });
	},
);

test.each<[string, ExtendedFloat]>([
	["NaN", "NaN"],
	["Infinity", "Infinity"],
	["-Infinity", "-Infinity"],
])(
	"linear interpolation refuses a gap beside %s, which has no line through it",
	(_label, beside) => {
		// Act
		const result = filled([1, _, beside], { method: "linear" });

		// Assert
		expect(result).toEqual({
			problem: `Linear interpolation needs a number either side of t1; t2 holds ${beside}. Forward fill, back fill or a constant can fill it.`,
		});
	},
);

test("a constant fills every gap, the ends included, and may be NaN", () => {
	// Act
	const result = filled([_, 2, _, _], { method: "constant", value: "NaN" });

	// Assert
	expect(result).toEqual({
		values: ["NaN", 2, "NaN", "NaN"],
		filled: [true, false, true, true],
		count: 3,
	});
});

test("a constant that is not a number fills nothing", () => {
	// Act
	const result = filled([1, _], { method: "constant", value: undefined });

	// Assert
	expect(result).toEqual({
		problem:
			"Enter a number for the constant: a value such as 0, NaN or Infinity.",
	});
});
