import { expect, test } from "vitest";
import { weightingsFromSpacing } from "./snapshot-weightings";

test.each([
	["minutes", ["2030-01-01T00:00", "2030-01-01T00:30"], [0.5, 0.5]],
	["seconds", ["2030-01-01 00:00:00", "2030-01-01 03:00:00"], [3, 3]],
	["dates alone", ["2030-01-01", "2030-01-02", "2030-01-04"], [24, 48, 48]],
	[
		"zone offsets",
		["2030-03-31T00:00+00:00", "2030-03-31T03:00+02:00"],
		[1, 1],
	],
	["a Z suffix", ["2030-01-01T00:00Z", "2030-01-01T02:00Z"], [2, 2]],
])("weightings from the spacing of labels with %s", (_, labels, hours) => {
	// Act
	const spacing = weightingsFromSpacing(labels);

	// Assert
	expect(spacing).toEqual({ hours });
});
