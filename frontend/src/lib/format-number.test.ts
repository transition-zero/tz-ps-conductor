import { expect, test } from "vitest";
import { formatCount, plural } from "./format-number";

test("a count is grouped in thousands", () => {
	// Arrange
	const count = 1234567;

	// Act
	const shown = formatCount(count);

	// Assert
	expect(shown).toBe("1,234,567");
});

// Arrange
test.each([
	[1, "network", undefined, "1 network"],
	[0, "network", undefined, "0 networks"],
	[2, "network", undefined, "2 networks"],
	[2, "change carries", "changes carry", "2 changes carry"],
	[1, "change carries", "changes carry", "1 change carries"],
	[1234, "component", undefined, "1,234 components"],
])("plural(%i, %s, %s) is %s", (count, one, many, expected) => {
	// Act
	const shown = plural(count, one, many);

	// Assert
	expect(shown).toBe(expected);
});
