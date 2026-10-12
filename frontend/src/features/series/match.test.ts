import { expect, test } from "vitest";
import { matchTimesteps } from "./match";

const AXIS = ["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"];

function pair(label: string, value: number, row: number) {
	return { label, value, row };
}

test("values land at their timestep's position on the axis, whatever the file's order", () => {
	// Act
	const match = matchTimesteps(AXIS, [
		pair("2030-01-01T02:00", 3, 2),
		pair("2030-01-01T00:00", 1, 3),
	]);

	// Assert
	expect(match).toEqual({
		values: [1, undefined, 3],
		rows: [3, undefined, 2],
		offAxis: [],
	});
});

test.each([
	["seconds", "2030-01-01T01:00:00"],
	["a space for the T", "2030-01-01 01:00"],
	["both", "2030-01-01 01:00:00"],
	["zero fractional seconds", "2030-01-01T01:00:00.000"],
])("a date-time with %s matches a label without", (_, label) => {
	// Act
	const match = matchTimesteps(AXIS, [pair(label, 7, 1)]);

	// Assert
	expect(match).toEqual({
		values: [undefined, 7, undefined],
		rows: [undefined, 1, undefined],
		offAxis: [],
	});
});

test("an axis whose labels carry seconds, as an import's do, matches a file without them", () => {
	// Act
	const match = matchTimesteps(
		["2030-01-01T00:00:00", "2030-01-01T01:00:00"],
		[pair("2030-01-01 01:00", 2, 1), pair("2030-01-01T00:00", 1, 2)],
	);

	// Assert
	expect(match).toEqual({ values: [1, 2], rows: [2, 1], offAxis: [] });
});

test("a time with seconds other than zero matches only that second", () => {
	// Act
	const match = matchTimesteps(AXIS, [pair("2030-01-01T01:00:30", 7, 4)]);

	// Assert
	expect(match).toEqual({
		values: [undefined, undefined, undefined],
		rows: [undefined, undefined, undefined],
		offAxis: [{ row: 4, label: "2030-01-01T01:00:30" }],
	});
});

test("labels that are not date-times match exactly, case and all", () => {
	// Act
	const match = matchTimesteps(
		["winter peak", "summer night"],
		[pair("summer night", 2, 1), pair("Winter peak", 1, 2)],
	);

	// Assert
	expect(match).toEqual({
		values: [undefined, 2],
		rows: [undefined, 1],
		offAxis: [{ row: 2, label: "Winter peak" }],
	});
});

test.each([
	"2030-01-01T01:00Z",
	"2030-01-01T01:00:00+01:00",
	"2030-01-01 01:00-0500",
])("a time with a zone or offset, %s, is refused by row", (label) => {
	// Act
	const match = matchTimesteps(AXIS, [
		pair("2030-01-01T00:00", 1, 2),
		pair(label, 2, 3),
	]);

	// Assert
	expect(match).toEqual({
		problem: `Row 3's timestep ${label} carries a time zone. The time axis has none; remove the zone or offset.`,
	});
});

test("a zoned label that is on the axis exactly is matched", () => {
	// Act
	const match = matchTimesteps(
		["2030-01-01T00:00Z"],
		[pair("2030-01-01T00:00Z", 1, 1)],
	);

	// Assert
	expect(match).toEqual({ values: [1], rows: [1], offAxis: [] });
});

test("a timestep the file repeats, in any spelling, is refused by row", () => {
	// Act
	const match = matchTimesteps(AXIS, [
		pair("2030-01-01T01:00", 1, 2),
		pair("2030-01-01T02:00", 2, 3),
		pair("2030-01-01 01:00:00", 3, 4),
	]);

	// Assert
	expect(match).toEqual({
		problem:
			"Row 4 repeats the timestep 2030-01-01 01:00:00 from row 2. Each timestep takes one row.",
	});
});

test("a repeated timestep off the axis is refused too", () => {
	// Act
	const match = matchTimesteps(AXIS, [
		pair("2029-12-31T23:00", 1, 2),
		pair("2029-12-31T23:00", 2, 3),
	]);

	// Assert
	expect(match).toEqual({
		problem:
			"Row 3 repeats the timestep 2029-12-31T23:00 from row 2. Each timestep takes one row.",
	});
});

test("rows off the axis are listed in file order and kept out of the values", () => {
	// Act
	const match = matchTimesteps(AXIS, [
		pair("2029-12-31T22:00", 9, 2),
		pair("2030-01-01T00:00", 1, 3),
		pair("2029-12-31T23:00", 9, 4),
	]);

	// Assert
	expect(match).toEqual({
		values: [1, undefined, undefined],
		rows: [3, undefined, undefined],
		offAxis: [
			{ row: 2, label: "2029-12-31T22:00" },
			{ row: 4, label: "2029-12-31T23:00" },
		],
	});
});

test("two exact axis labels that read alike each take their own row", () => {
	// Act
	const match = matchTimesteps(
		["2030-01-01T01:00", "2030-01-01T01:00:00"],
		[pair("2030-01-01T01:00:00", 2, 2), pair("2030-01-01T01:00", 1, 3)],
	);

	// Assert
	expect(match).toEqual({ values: [1, 2], rows: [3, 2], offAxis: [] });
});

test("a label that reads like two axis labels but is neither is refused as ambiguous", () => {
	// Act
	const match = matchTimesteps(
		["2030-01-01T01:00", "2030-01-01T01:00:00"],
		[pair("2030-01-01 01:00", 1, 2)],
	);

	// Assert
	expect(match).toEqual({
		problem:
			"Row 2's timestep 2030-01-01 01:00 matches more than one label on the time axis. Write it as the axis does.",
	});
});
