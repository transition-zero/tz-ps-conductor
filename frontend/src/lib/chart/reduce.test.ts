import { expect, test } from "vitest";
import { reduceLines, reduceMinMax } from "./reduce";

test("a range wider than twice the buckets keeps each bucket's min and max, in order", () => {
	// Arrange
	const ys = Float64Array.from({ length: 1000 }, () => 0.5);
	ys[130] = 9;
	ys[137] = -9;
	ys[520] = -4;
	ys[560] = 4;

	// Act
	const kept = reduceMinMax(ys, 0, 999, 10);

	// Assert
	expect(kept.length).toBeLessThanOrEqual(20);
	expect(kept).toEqual([...kept].sort((a, b) => a - b));
	expect(kept).toEqual(expect.arrayContaining([130, 137, 520, 560]));
});

test("a range of at most twice the buckets is kept whole", () => {
	// Arrange
	const ys = Float64Array.from([1, 2, 3, 4, 5, 6]);

	// Act
	const kept = reduceMinMax(ys, 1, 4, 3);

	// Assert
	expect(kept).toEqual([1, 2, 3, 4]);
});

test("NaN never sets a bucket's extreme, and a bucket of only NaN keeps one point as a gap", () => {
	// Arrange
	const ys = Float64Array.from({ length: 40 }, (_, index) => index);
	ys[0] = Number.NaN;
	ys[9] = Number.NaN;
	ys.fill(Number.NaN, 20, 30);

	// Act
	const kept = reduceMinMax(ys, 0, 39, 4);

	// Assert
	expect(kept).toEqual([1, 8, 10, 19, 20, 30, 39]);
});

test("several lines are reduced over the same buckets, keeping every line's min and max in one ordered set", () => {
	// Arrange
	const first = Float64Array.from({ length: 1000 }, () => 0.5);
	const second = Float64Array.from({ length: 1000 }, () => 0.5);
	first[130] = 9;
	first[137] = -9;
	second[110] = 7;
	second[190] = -7;
	second.fill(Number.NaN, 500, 600);

	// Act
	const kept = reduceLines([first, second], 0, 999, 10);

	// Assert
	expect(kept.length).toBeLessThanOrEqual(40);
	expect(kept).toEqual([...new Set(kept)].sort((a, b) => a - b));
	expect(kept).toEqual(expect.arrayContaining([110, 130, 137, 190]));
	expect(reduceLines([first], 0, 999, 10)).toEqual(
		reduceMinMax(first, 0, 999, 10),
	);
});
