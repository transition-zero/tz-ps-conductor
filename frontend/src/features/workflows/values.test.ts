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

test.each([
	[{ $compare: { left: a, operator: { toString: null }, right: 1 } }],
	[{ $compare: { left: a, operator: "contains", right: 1 } }],
	[{ $compare: { left: a, operator: 3, right: 1 } }],
])("shows the malformed comparison %j as a raw value", (value) => {
	// Act
	const shown = formatValue(value);

	// Assert
	expect(shown).toContain("$compare");
});

test("shows every field of an object that is more than a network reference", () => {
	// Act
	const shown = formatValue({ project: "Demo", name: "profile", region: "EU" });

	// Assert
	expect(shown).toBe("{project: Demo, name: profile, region: EU}");
});

test("tells a string in an expression from a reference", () => {
	// Act
	const literal = formatValue({
		$compare: { left: a, operator: "==", right: "target" },
	});
	const reference = formatValue({
		$compare: { left: a, operator: "==", right: { $var: "target" } },
	});

	// Assert
	expect(literal).toBe('a == "target"');
	expect(reference).toBe("a == target");
});

test.each([
	[{ project: "Demo", name: "profile", version_id: 7 }, "version_id: 7"],
	[{ $var: "base", extra: 1 }, "extra: 1"],
	[{ $output: "solve", other: true }, "other: yes"],
	[{ $loop_input: {}, extra: 1 }, "extra: 1"],
])(
	"shows the whole of %j, not a shorthand that hides a field",
	(value, field) => {
		// Act
		const shown = formatValue(value);

		// Assert
		expect(shown).toContain(field);
	},
);

test("writes a number in an expression without grouping, as Python would read it", () => {
	// Act
	const shown = formatValue({
		$compare: { left: { $var: "x" }, operator: ">", right: 1000000 },
	});

	// Assert
	expect(shown).toBe("x > 1000000");
});

test.each([
	[
		{ $output: "solve", attributes: ["network", 7] },
		"{$output: solve, attributes: [network, 7]}",
	],
	[{ $set: 5, why: "x" }, "{$set: 5, why: x}"],
	[{ $not: 1, note: "x" }, "{$not: 1, note: x}"],
	[
		{ $compare: { left: 1, operator: "<", right: 2, extra: 3 } },
		"{$compare: {left: 1, operator: <, right: 2, extra: 3}}",
	],
	[{ $any: [1, 2], note: "x" }, "{$any: [1, 2], note: x}"],
	[{ $abs: 1, note: "x" }, "{$abs: 1, note: x}"],
])("shows %j as a whole object", (value, text) => {
	// Act
	const shown = formatValue(value);

	// Assert
	expect(shown).toBe(text);
});

test("writes the numbers of a list inside an expression ungrouped", () => {
	// Act
	const shown = formatValue({
		$compare: { left: a, operator: "==", right: [1000, 2000] },
	});

	// Assert
	expect(shown).toBe("a == [1000, 2000]");
});

test("writes a boolean or none inside an expression as Python does", () => {
	// Act
	const shown = formatValue({
		$all: [
			{ $compare: { left: a, operator: "==", right: true } },
			{ $compare: { left: b, operator: "!=", right: null } },
			{ $compare: { left: c, operator: "==", right: false } },
		],
	});

	// Assert
	expect(shown).toBe("a == True and b != None and c == False");
});

test.each([
	["", '""'],
	[[""], '[""]'],
])("shows the empty string %j rather than nothing", (value, text) => {
	// Act
	const shown = formatValue(value);

	// Assert
	expect(shown).toBe(text);
});

test.each([
	[{ $output: "solve", attributes: null }, "attributes: none"],
	[{ $compare: { left: { $var: "x" }, operator: "<" } }, "operator: <"],
])("shows the whole of the malformed %j", (value, field) => {
	// Act
	const shown = formatValue(value);

	// Assert
	expect(shown).toContain(field);
});

test("writes a bare value as code when asked", () => {
	// Act
	const shown = [formatValue(1000, true), formatValue(true, true)];

	// Assert
	expect(shown).toEqual(["1000", "True"]);
});
