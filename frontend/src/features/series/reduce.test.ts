import { expect, test } from "vitest";
import { reduceBuckets } from "@/features/series/reduce";

test("the same values and bucket starts reduced to another end reduce again", () => {
	// Arrange
	const values = [1, 1, 1, 9, 9, 9];
	const starts = [0];
	reduceBuckets(values, starts, 3);

	// Act
	const reduced = reduceBuckets(values, starts, 6);

	// Assert
	expect(reduced.max).toEqual([9]);
});
