import { expect, test } from "vitest";
import { createEntry } from "@/features/drafts/draft";
import {
	type DraftRecord,
	renamesOf,
	withoutSaved,
} from "@/features/drafts/record";

// Parsed, since `__proto__` in an object literal sets the prototype instead.
const proto = (series: string): DraftRecord => ({
	baseVersion: "v7",
	entries: [],
	series: JSON.parse(series),
	values: { generators: { p_max_pu: { "Z1 gas": new Float64Array([1, 1]) } } },
});

test("withoutSaved clears a __proto__ component's sent cells when another tab wrote during the save", () => {
	// Arrange
	const saved = proto('{"generators":{"p_max_pu":{"__proto__":{"0":"0.5"}}}}');
	const current = proto(
		'{"generators":{"p_max_pu":{"__proto__":{"0":"0.5"},"Z2 wind":{"0":"0.3"}}}}',
	);

	// Act
	const kept = withoutSaved(current, saved);

	// Assert
	expect(JSON.stringify(kept)).toBe(
		JSON.stringify({
			baseVersion: "v7",
			entries: [],
			series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.3" } } } },
		}),
	);
});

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
