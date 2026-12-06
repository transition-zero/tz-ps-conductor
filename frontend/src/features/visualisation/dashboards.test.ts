import { expect, test } from "vitest";
import { copyName } from "@/features/visualisation/dashboards";

test("a copy's name is cut to 60 characters between characters, never inside one", () => {
	// Arrange
	const name = `${"a".repeat(54)}🌍${"b".repeat(5)}`;

	// Act
	const copy = copyName(name, []);

	// Assert
	expect([...copy]).toHaveLength(60);
	expect(copy).toBe(`${"a".repeat(54)}🌍 copy`);
});
