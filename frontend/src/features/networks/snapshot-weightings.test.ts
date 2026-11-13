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
	["a lowercase z", ["2030-01-01T00:00z", "2030-01-01T02:00z"], [2, 2]],
	[
		"fractional seconds",
		["2030-01-01 00:00:00.500000", "2030-01-01 01:30:00.500000"],
		[1.5, 1.5],
	],
	[
		"offsets without a colon",
		["2030-01-01T01:00+0100", "2030-01-01T02:00+0000"],
		[2, 2],
	],
	["hour offsets", ["2030-01-01T01:00+01", "2030-01-01T01:00Z"], [1, 1]],
])("weightings from the spacing of labels with %s", (_, labels, hours) => {
	// Act
	const spacing = weightingsFromSpacing(labels);

	// Assert
	expect(spacing).toEqual({ hours });
});

test.each([
	["an impossible date", "2030-02-30"],
	["an hour past 23", "2030-01-01T25:00"],
	["a minute past 59", "2030-01-01T00:99"],
	["a second past 59", "2030-01-01 00:00:60"],
	["an offset hour past 23", "2030-01-01T00:00+99:00"],
	["an offset minute past 59", "2030-01-01T00:00+00:99"],
])("no weightings from the spacing of a label with %s", (_, bad) => {
	// Act
	const spacing = weightingsFromSpacing([bad, "2030-12-31T00:00"]);

	// Assert
	expect(spacing).toEqual({
		problem:
			"The snapshots must be dates and times to set weightings from their spacing.",
	});
});
