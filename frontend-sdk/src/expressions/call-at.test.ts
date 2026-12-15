import { expect, test } from "vitest";
import { rollingSizeAt } from "./call-at";

const TEXT = "sum(Generator.p, over=rolling(24)) <= 5";
const OPEN = TEXT.indexOf("(24") + 1;

test.each([
	["after the opening bracket", OPEN],
	["inside the number", OPEN + 1],
	["before the closing bracket", OPEN + 2],
])("a caret %s of a rolling window reads its size", (_, cursor) => {
	// Act
	const size = rollingSizeAt(TEXT, cursor);

	// Assert
	expect(size).toBe(24);
});

test.each([
	["before the window's brackets", TEXT, OPEN - 1],
	["after the window's brackets", TEXT, OPEN + 3],
	["in a call of another name", "sum(Generator.p, over=day) <= 5", 4],
	["in brackets after a name that is no window", "sum(rolling(24)) <= 5", 12],
	["in a window with no size yet", "sum(Generator.p, over=rolling(", 30],
	[
		"in a window whose size is no whole number",
		"sum(Generator.p, over=rolling(2.5))",
		31,
	],
	["in a window of no timestep", "sum(Generator.p, over=rolling(0))", 31],
])("a caret %s reads no size", (_, text, cursor) => {
	// Act
	const size = rollingSizeAt(text, cursor);

	// Assert
	expect(size).toBeUndefined();
});

test("a caret after a character of two UTF-16 units reads the size of its own window", () => {
	// Arrange
	const text = 'sum(Generator["𝒈"].p, over=rolling ( 0012 )) <= 5';

	// Act
	const size = rollingSizeAt(text, text.indexOf("0012") + 2);

	// Assert
	expect(size).toBe(12);
});
