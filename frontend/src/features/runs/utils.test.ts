import { expect, test } from "vitest";
import { formatObjective, formatSolveTime } from "@/features/runs/utils";
import { i18n } from "@/i18n";

test.each([
	[9.94, "9.9s"],
	[9.951, "10s"],
	[9.96, "10s"],
	[10, "10s"],
	[59.96, "59s"],
])("a solve time of %s s reads %s", (seconds, shown) => {
	expect(formatSolveTime(seconds, i18n)).toBe(shown);
});

test.each([
	[999_999.4, "999,999"],
	[999_999.5, "1 × 10⁶"],
	[999_999.7, "1 × 10⁶"],
	[1_000_000, "1 × 10⁶"],
	[-999_999.7, "−1 × 10⁶"],
	[0.001, "0.001"],
	[0.000_999_999_9, "0.001"],
	[0.000_999_99, "0.00099999"],
	[0.000_999_94, "9.999 × 10⁻⁴"],
	[0, "0"],
])("an objective of %s reads %s", (value, shown) => {
	expect(formatObjective(value, i18n)).toBe(shown);
});
