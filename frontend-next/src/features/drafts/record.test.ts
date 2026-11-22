import { expect, test } from "vitest";
import { createEntry } from "@/features/drafts/draft";
import { renamesOf } from "@/features/drafts/record";

test("a created component is matched across a rename by its id, even with another body, and not by a create renamed onto its name", () => {
	// Arrange
	const wind = createEntry({ type: "generators", name: "A" }, { bus: "b1" });
	const solar = createEntry({ type: "generators", name: "B" }, { bus: "b1" });
	const before = { entries: [wind, solar] };

	// Act
	const renames = renamesOf(before, {
		entries: [
			{ ...wind, name: "C", body: { bus: "b2" } },
			{ ...solar, name: "A" },
		],
	});

	// Assert
	expect(renames.get("generators")).toEqual(
		new Map([
			["A", "C"],
			["B", "A"],
		]),
	);
});
