import { expect, test } from "vitest";
import { formatValue } from "@/features/workflows/values";

const a = { $var: "a" };
const b = { $var: "b" };
const c = { $var: "c" };

test.each([
	[{ $all: [{ $any: [a, b] }, c] }, "(a or b) and c"],
	[{ $any: [{ $all: [a, b] }, c] }, "a and b or c"],
	[{ $not: { $all: [a, b] } }, "not (a and b)"],
	[{ $not: { $compare: { left: a, operator: "<", right: 1 } } }, "not a < 1"],
	[{ $divide: [{ $subtract: [a, b] }, c] }, "(a - b) / c"],
	[{ $subtract: [a, { $subtract: [b, c] }] }, "a - (b - c)"],
	[{ $subtract: [{ $subtract: [a, b] }, c] }, "a - b - c"],
	[
		{
			$compare: {
				left: { $abs: { $subtract: [a, { $previous: a }] } },
				operator: "<",
				right: 0.5,
			},
		},
		"abs(a - previous a) < 0.5",
	],
])("keeps the grouping of %j", (value, text) => {
	// Act
	const shown = formatValue(value);

	// Assert
	expect(shown).toBe(text);
});

test("shows an explicit null as none", () => {
	// Act
	const shown = formatValue(null);

	// Assert
	expect(shown).toBe("none");
});

test("shows the version a network reference is pinned to", () => {
	// Act
	const shown = formatValue({
		project: "Demo",
		name: "base",
		version_id: "v-7",
	});

	// Assert
	expect(shown).toBe("Demo / base · version v-7");
});

test("writes a number for the locale", () => {
	// Act
	const shown = formatValue(1234.125);

	// Assert
	expect(shown).toBe("1,234.125");
});

test.each([
	[1e-24, "1E-24"],
	[-2.5e-9, "-2.5E-9"],
	[0.00015, "0.00015"],
	[0.1, "0.1"],
	[0, "0"],
])(
	"writes the number %d so that no nonzero value reads as 0",
	(value, text) => {
		// Act
		const shown = formatValue(value);

		// Assert
		expect(shown).toBe(text);
	},
);
