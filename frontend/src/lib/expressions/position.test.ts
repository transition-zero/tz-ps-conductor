import { expect, test } from "vitest";
import { utf16Range } from "./position";

test("a range in code points is counted again in UTF-16 units past a character outside the Basic Multilingual Plane", () => {
	// Arrange
	const text = 'Link["🔋"].p > 1';

	// Act
	const battery = utf16Range(text, 6, 7);
	const after = utf16Range(text, 9, 13);

	// Assert
	expect(battery).toEqual({ start: 6, end: 8 });
	expect(text.slice(after.start, after.end)).toBe(".p >");
});
