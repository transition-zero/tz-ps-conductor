import { expect, test } from "vitest";
import { m4Positions, seriesValues } from "@/components/chart/m4";

test("keeps each column's first, last, lowest and highest", () => {
	const hours = [310, 300, 295, 305, 340, 390, 430, 450, 445, 420];

	const kept = m4Positions([hours], 1);

	expect([...(kept ?? [])].sort((a, b) => a - b)).toEqual([0, 2, 7, 9]);
});

test("keeps every series' extremes, so stacked layers stay aligned", () => {
	const kept = m4Positions(
		[
			[5, 1, 5, 5, 5, 5],
			[5, 5, 5, 5, 9, 5],
		],
		1,
	);

	expect([...(kept ?? [])].sort((a, b) => a - b)).toEqual([0, 1, 4, 5]);
});

test("keeps a year of hours to at most four per column", () => {
	const year = Array.from({ length: 8760 }, (_, hour) => Math.sin(hour));

	const kept = m4Positions([year], 900);

	expect(kept?.size).toBeLessThanOrEqual(3600);
	expect(kept?.has(year.indexOf(Math.max(...year)))).toBe(true);
	expect(kept?.has(year.indexOf(Math.min(...year)))).toBe(true);
});

test("thins nothing when every position has a column of its own", () => {
	expect(m4Positions([[1, 2, 3]], 3)).toBeUndefined();
	expect(m4Positions([[1, 2, 3]], 0)).toBeUndefined();
});

test("groups rows into each series' values by position", () => {
	const rows = [
		{ position: 1, series: "a", value: 2 },
		{ position: 0, series: "a", value: 1 },
		{ position: 0, series: "b", value: 3 },
	];

	expect([...seriesValues(rows, (row) => row.value)]).toEqual([
		["a", [1, 2]],
		["b", [3]],
	]);
});

test("buckets each position by the column the plot draws it in", () => {
	const hours = Array.from({ length: 8760 }, () => 0);
	hours[14] = 100;
	hours[16] = 50;

	const kept = m4Positions([hours], 600);

	expect(kept?.has(16)).toBe(true);
});
