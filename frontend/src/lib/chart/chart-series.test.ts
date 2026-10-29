import { expect, test } from "vitest";
import { chartSeries } from "./chart-series";

test("date-only labels are dated at their UTC midnights", () => {
	// Arrange
	const labels = ["2030-01-01", "2030-01-02", "2030-01-03"];

	// Act
	const series = chartSeries(labels, [1, 2, 3]);

	// Assert
	expect(series.isDated).toBe(true);
	expect(Array.from(series.xs)).toEqual([1893456000, 1893542400, 1893628800]);
});
