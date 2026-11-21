import { expect, test } from "vitest";
import { type DraftRecord, withoutSaved } from "@/features/drafts/record";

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
