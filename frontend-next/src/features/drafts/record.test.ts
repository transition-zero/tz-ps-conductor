import { expect, test } from "vitest";
import { createEntry } from "@/features/drafts/draft";
import { renamesOf, withoutSaved } from "@/features/drafts/record";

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

test("a save that deleted a component leaves none of that component's series in the draft", () => {
	// Arrange
	const deleted = {
		op: "delete" as const,
		type: "generators",
		name: "Z1",
		cascade: false,
		referrers: [],
	};
	const series = { generators: { p_max_pu: { Z1: { "0": "1" } } } };
	const current = { baseVersion: "v7", entries: [deleted], series };
	const saved = { baseVersion: "v7", entries: [deleted], series: {} };

	// Act
	const left = withoutSaved(current, saved);

	// Assert
	expect(left).toBeUndefined();
});
