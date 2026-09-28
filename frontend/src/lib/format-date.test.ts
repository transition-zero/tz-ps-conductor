import { expect, test } from "vitest";
import { formatDate } from "./format-date";

test("a September date uses the three-letter month", () => {
	// Arrange
	const iso = "2026-09-26T12:00:00Z";

	// Act
	const shown = formatDate(iso);

	// Assert
	expect(shown).toBe("26 Sep 2026");
});
