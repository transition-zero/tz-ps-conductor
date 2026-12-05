import { expect, test } from "vitest";
import { copyName, pageSearch } from "@/features/visualisation/dashboards";

test("a copy's name is cut to 60 characters between characters, never inside one", () => {
	// Arrange
	const name = `${"a".repeat(54)}🌍${"b".repeat(5)}`;

	// Act
	const copy = copyName(name, []);

	// Assert
	expect([...copy]).toHaveLength(60);
	expect(copy).toBe(`${"a".repeat(54)}🌍 copy`);
});

test.each([
	["a string", "6"],
	["a negative offset", { offset: -1, length: 6 }],
	["no length", { offset: 6, length: 0 }],
	["a fraction", { offset: 1.5, length: 6 }],
])("a window that is %s is dropped from the page filter", (_, window) => {
	// Act
	const page = pageSearch({ window });

	// Assert
	expect(page).toEqual({});
});
