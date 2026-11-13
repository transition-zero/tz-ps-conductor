import { expect, test } from "vitest";
import { formatObjective, formatSolveTime } from "./run-format";

test.each([
	[1234.5, "1,234.5"],
	[-1234.5, "−1,234.5"],
	[-0, "−0"],
	[0, "0"],
	[1_234_567_890.12, "1,234,567,890"],
	[-1_234_567_890.12, "−1,234,567,890"],
	[1e12, "1,000,000,000,000"],
	[1_234_000_000_000_000, "1.234 × 10¹⁵"],
	[0.000_123_4, "1.234 × 10⁻⁴"],
	["Infinity", "∞"],
	["-Infinity", "−∞"],
	["NaN", "not a number"],
] as const)("formatObjective(%s) is %s", (value, expected) => {
	expect(formatObjective(value)).toBe(expected);
});

test.each([
	[0.4, "0.4s"],
	[9.25, "9.3s"],
	[12, "12s"],
	[268, "4m 28s"],
])("formatSolveTime(%s) is %s", (seconds, expected) => {
	expect(formatSolveTime(seconds)).toBe(expected);
});
