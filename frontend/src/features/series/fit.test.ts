import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { afterEach, describe, expect, test, vi } from "vitest";
import { i18n } from "@/i18n";
import { parseCsv } from "@/lib/csv";
import {
	axisSpan,
	blankColumns,
	byTimestep,
	exactFit,
	type FitChoices,
	fileSpan,
	fitSeries,
	fitSummary,
	fitTable,
	holdsTimes,
	readAxis,
	readSeriesTable,
	resolution,
	tableHeaders,
} from "./fit";

function hours(start: string, count: number, stepHours = 1): string[] {
	const from = Date.parse(`${start}Z`);
	return Array.from({ length: count }, (_, index) =>
		new Date(from + index * stepHours * 3_600_000).toISOString().slice(0, 16),
	);
}

function csv(rows: [string, string][]): string {
	return ["utc_time,pv", ...rows.map((row) => row.join(","))].join("\n");
}

const rounded = (values: readonly ExtendedFloat[]) =>
	values.map((value) =>
		typeof value === "number" ? Math.round(value * 1e9) / 1e9 : value,
	);

const LINE: FitChoices = { years: "calendar", between: "line", finer: "mean" };
const HOLD: FitChoices = { years: "calendar", between: "hold", finer: "mean" };

interface Row {
	name: string;
	file: string;
	axis: string[];
	choices: FitChoices;
	values: ExtendedFloat[];
	notes: string[];
	offers?: { years: boolean; between: boolean; finer: boolean };
}

const ROWS: Row[] = [
	{
		name: "a 3-hourly 2019 file fits an hourly 2030 axis by month, day and hour, a straight line between points",
		file: csv([
			["2019-01-01T00:00", "0"],
			["2019-01-01T03:00", "3"],
			["2019-01-01T06:00", "6"],
		]),
		axis: hours("2030-01-01T00:00", 7),
		choices: LINE,
		values: [0, 1, 2, 3, 4, 5, 6],
		notes: ["The file's 2019 is matched to 2030 by month, day and hour."],
		offers: { years: true, between: true, finer: false },
	},
	{
		name: "holding the last value between a coarser file's points",
		file: csv([
			["2019-01-01T00:00", "0"],
			["2019-01-01T03:00", "3"],
			["2019-01-01T06:00", "6"],
		]),
		axis: hours("2030-01-01T00:00", 7),
		choices: HOLD,
		values: [0, 0, 0, 3, 3, 3, 6],
		notes: [],
	},
	{
		name: "past the file's last point the nearest value is held",
		file: csv([
			["2019-12-31T15:00", "1"],
			["2019-12-31T18:00", "2"],
			["2019-12-31T21:00", "4"],
		]),
		axis: hours("2030-12-31T21:00", 3),
		choices: LINE,
		values: [4, 4, 4],
		notes: [
			"The file ends at 31 Dec 2019 21:00, so the last 2 timesteps hold its last value.",
		],
	},
	{
		name: "a 2019 file into a 2028 axis gives 29 February the 28 February values",
		file: csv([
			["2019-02-28T00:00", "1"],
			["2019-02-28T01:00", "2"],
			["2019-03-01T00:00", "9"],
		]),
		axis: ["2028-02-29T00:00", "2028-02-29T01:00"],
		choices: LINE,
		values: [1, 2],
		notes: ["29 Feb 2028 takes the file's 28 February values."],
	},
	{
		name: "a 2024 file into a 2030 axis leaves its 29 February out and says so",
		file: csv([
			["2024-02-28", "1"],
			["2024-02-29", "5"],
			["2024-03-01", "9"],
		]),
		axis: ["2030-02-28T00:00", "2030-03-01T00:00"],
		choices: LINE,
		values: [1, 9],
		notes: [
			"The file's 29 Feb 2024 is left out, since 2030 has no 29 February.",
		],
	},
	{
		name: "a zoned time is converted to UTC, with or without seconds and a T",
		file: csv([
			["2030-01-01T01:00+01:00", "1"],
			["2030-01-01 02:00:00+0100", "2"],
			["2030-01-01T03:00:00.000+01", "3"],
		]),
		axis: hours("2030-01-01T00:00", 3),
		choices: LINE,
		values: [1, 2, 3],
		notes: ["Times are converted from UTC+01:00."],
		offers: { years: false, between: false, finer: false },
	},
	{
		name: "a local-time file's repeated autumn hour keeps its first value",
		file: csv([
			["2030-10-27T01:00", "1"],
			["2030-10-27T02:00", "2"],
			["2030-10-27T02:00", "20"],
			["2030-10-27T03:00", "3"],
		]),
		axis: hours("2030-10-27T01:00", 3),
		choices: LINE,
		values: [1, 2, 3],
		notes: ["27 Oct 2030 02:00 appears twice, so its first value is kept."],
	},
	{
		name: "a local-time file's missing spring hour is filled and listed",
		file: csv([
			["2030-03-31T00:00", "0"],
			["2030-03-31T01:00", "1"],
			["2030-03-31T03:00", "3"],
			["2030-03-31T04:00", "4"],
		]),
		axis: hours("2030-03-31T00:00", 5),
		choices: LINE,
		values: [0, 1, 2, 3, 4],
		notes: [
			"31 Mar 2030 02:00 is missing from the file, so it is filled the same way.",
		],
	},
	{
		name: "a finer file gives each timestep the mean of its values within it",
		file: csv([
			["2030-01-01T00:00", "1"],
			["2030-01-01T00:15", "2"],
			["2030-01-01T00:30", "3"],
			["2030-01-01T00:45", "4"],
			["2030-01-01T01:00", "10"],
			["2030-01-01T01:15", "10"],
			["2030-01-01T01:30", "10"],
			["2030-01-01T01:45", "10"],
		]),
		axis: hours("2030-01-01T00:00", 2),
		choices: LINE,
		values: [2.5, 10],
		notes: ["Each timestep takes the mean of the file's values within it."],
	},
	{
		name: "a finer file gives each timestep the mean by default and offers the choice",
		file: csv([
			["2030-01-01T00:00", "0"],
			["2030-01-01T01:00", "1"],
			["2030-01-01T02:00", "2"],
			["2030-01-01T03:00", "3"],
			["2030-01-01T04:00", "4"],
			["2030-01-01T05:00", "5"],
		]),
		axis: hours("2030-01-01T00:00", 2, 3),
		choices: LINE,
		values: [1, 4],
		notes: ["Each timestep takes the mean of the file's values within it."],
		offers: { years: false, between: false, finer: true },
	},
	{
		name: "a finer file gives each timestep its own value when chosen",
		file: csv([
			["2030-01-01T00:00", "0"],
			["2030-01-01T01:00", "1"],
			["2030-01-01T02:00", "2"],
			["2030-01-01T03:00", "3"],
			["2030-01-01T04:00", "4"],
			["2030-01-01T05:00", "5"],
		]),
		axis: hours("2030-01-01T00:00", 2, 3),
		choices: { ...LINE, finer: "timestep" },
		values: [0, 3],
		notes: ["Each timestep takes the file's value at its start."],
		offers: { years: false, between: false, finer: true },
	},
	{
		name: "the value-at-the-timestep choice is ignored for a file that is not finer than the axis",
		file: csv([
			["2030-01-01T00:00", "0"],
			["2030-01-01T03:00", "3"],
			["2030-01-01T06:00", "6"],
		]),
		axis: hours("2030-01-01T01:00", 2, 3),
		choices: { ...LINE, finer: "timestep" },
		values: [3, 6],
		notes: [],
		offers: { years: false, between: false, finer: false },
	},
	{
		name: "a timestep with no value of its own is filled from the file's values around it",
		file: csv([
			["2030-01-01T00:00", "0"],
			["2030-01-01T01:00", "100"],
			["2030-01-01T04:00", "4"],
			["2030-01-01T05:00", "100"],
			["2030-01-01T06:00", "6"],
		]),
		axis: hours("2030-01-01T00:00", 3, 3),
		choices: { ...LINE, finer: "timestep" },
		values: [0, 36, 6],
		notes: [],
	},
	{
		name: "match by position from the start keeps elapsed time",
		file: csv([
			["2019-06-01T00:00", "0"],
			["2019-06-01T03:00", "3"],
		]),
		axis: hours("2030-01-01T00:00", 4),
		choices: { years: "position", between: "line", finer: "mean" },
		values: [0, 1, 2, 3],
		notes: [
			"The file's first time, 1 Jun 2019 00:00, is matched to the network's first, keeping the time between them.",
		],
	},
	{
		name: "a network without regular dates matches by label only and offers no year choice",
		file: csv([
			["d1h1", "1"],
			["d1h3", "3"],
			["elsewhere", "9"],
		]),
		axis: ["d1h1", "d1h2", "d1h3"],
		choices: LINE,
		values: [1, 2, 3],
		notes: [
			"1 row is not on the network's timesteps, so it is left out.",
			"1 timestep has no row in the file, so it is filled the same way.",
		],
		offers: { years: false, between: true, finer: false },
	},
	{
		name: "empty values in the file are filled the same way",
		file: csv([
			["2030-01-01T00:00", "0"],
			["2030-01-01T01:00", ""],
			["2030-01-01T02:00", "2"],
		]),
		axis: hours("2030-01-01T00:00", 3),
		choices: LINE,
		values: [0, 1, 2],
		notes: [
			"1 timestep has an empty value in the file, so it is filled the same way.",
		],
	},
	{
		name: "the same years at the same resolution fill nothing",
		file: csv([
			["2030-01-01T00:00", "0.5"],
			["2030-01-01T01:00", "NaN"],
		]),
		axis: hours("2030-01-01T00:00", 2),
		choices: LINE,
		values: [0.5, "NaN"],
		notes: ["Same resolution, so nothing is filled."],
		offers: { years: false, between: false, finer: false },
	},
	{
		name: "a semicolon file with no header row keeps its first row's decimal-comma value",
		file: "d1h1;0,5\nd1h2;0,75",
		axis: ["d1h1", "d1h2"],
		choices: LINE,
		values: [0.5, 0.75],
		notes: [],
	},
];

describe("fitting a file to the network's timesteps", () => {
	test.each(ROWS)("$name", ({ file, axis, choices, values, notes, offers }) => {
		// Arrange
		const table = parseCsv(file);
		if ("problem" in table) {
			throw new Error(table.problem);
		}

		// Act
		const fit = fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(axis),
			choices,
		);

		// Assert
		if ("problem" in fit) {
			throw new Error(fit.problem);
		}
		const [column] = fit.columns;
		if (column === undefined || "problem" in column) {
			throw new Error(column?.problem ?? "no column");
		}
		expect(rounded(column.values)).toEqual(values);
		const summary = fitSummary(fit, column);
		for (const note of notes) {
			expect(summary).toContain(note);
		}
		if (offers !== undefined) {
			expect(fit.offers).toEqual(offers);
		}
	});
});

test("a year-long axis that straddles new year is matched to the file's year by its midpoint, holding about a month", () => {
	// Arrange
	const file = hours("2019-01-01T00:00", 365 * 24);
	const table = parseCsv(csv(file.map((time, index) => [time, String(index)])));
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const fit = fitTable(
		table,
		{ time: 0, values: [1] },
		readAxis(hours("2030-12-01T00:00", 365 * 24)),
		LINE,
	);

	// Assert
	if ("problem" in fit) {
		throw new Error(fit.problem);
	}
	const [column] = fit.columns;
	if (column === undefined || "problem" in column) {
		throw new Error(column?.problem ?? "no column");
	}
	const held = column.heldStart + column.heldEnd;
	expect(held).toBeGreaterThan(0);
	expect(held).toBeLessThanOrEqual(31 * 24);
});

test("a time that is not a date and time is refused with an example of what is read", () => {
	// Arrange
	const table = parseCsv(csv([["1 Jan 2030 00:00", "1"]]));
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const fit = fitTable(
		table,
		{ time: 0, values: [1] },
		readAxis(hours("2030-01-01T00:00", 2)),
		LINE,
	);

	// Assert
	expect(fit).toEqual({
		problem:
			"Row 2's time 1 Jan 2030 00:00 is not a date and time. Write times as 2030-01-01T00:00, 2030-01-01 00:00:00, 01/01/2030 00:00 or 2030-01-01T00:00+01:00.",
	});
});

describe("dates a spreadsheet wrote in its locale's form", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function fitDates(times: string[], language = "en-GB") {
		vi.spyOn(navigator, "language", "get").mockReturnValue(language);
		const table = parseCsv(
			csv(times.map((time, index) => [time, String(index)])),
		);
		if ("problem" in table) {
			throw new Error(table.problem);
		}
		return fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(hours("2030-01-12T00:00", 3, 24)),
			HOLD,
		);
	}

	function valuesOf(fit: ReturnType<typeof fitDates>) {
		if ("problem" in fit) {
			throw new Error(fit.problem);
		}
		const [column] = fit.columns;
		if (column === undefined || "problem" in column) {
			throw new Error(column?.problem ?? "no column");
		}
		return { values: column.values, notes: fitSummary(fit, column) };
	}

	test.each([
		{
			name: "a day above 12 reads the file day first, whatever the locale",
			times: ["12/01/2030 00:00", "13/01/2030 00:00", "14/01/2030 00:00"],
			language: "en-US",
			note: "Dates are read as day/month/year.",
		},
		{
			name: "a second part above 12 reads the file month first, whatever the locale",
			times: ["1/12/2030 0:00", "1/13/2030 0:00", "1/14/2030 0:00"],
			language: "en-GB",
			note: "Dates are read as month/day/year.",
		},
		{
			name: "dots and seconds, as a German spreadsheet writes them, read day first",
			times: [
				"12.01.2030 00:00:00",
				"13.01.2030 00:00:00",
				"14.01.2030 00:00:00",
			],
			language: "de-DE",
			note: "Dates are read as day/month/year.",
		},
		{
			name: "a 12-hour time with AM reads",
			times: ["1/12/2030 12:00 AM", "1/13/2030 12:00 AM", "1/14/2030 12:00 AM"],
			language: "en-US",
			note: "Dates are read as month/day/year.",
		},
	])("$name", ({ times, language, note }) => {
		// Act
		const { values, notes } = valuesOf(fitDates(times, language));

		// Assert
		expect(values).toEqual([0, 1, 2]);
		expect(notes).toContain(note);
	});

	test.each([
		{ language: "en-GB", values: [0, 1, 2], note: "day/month/year" },
		{ language: "en-US", values: [0, 1, 1], note: "month/day/year" },
		{ language: "sv-SE", values: [0, 1, 1], note: "month/day/year" },
	])(
		"dates the file cannot decide are read in the browser's order, $language",
		({ language, values, note }) => {
			// Arrange
			vi.spyOn(navigator, "language", "get").mockReturnValue(language);
			const table = parseCsv(
				csv([
					["01/02/2030 00:00", "0"],
					["02/02/2030 00:00", "1"],
					["03/02/2030 00:00", "2"],
				]),
			);
			if ("problem" in table) {
				throw new Error(table.problem);
			}

			// Act
			const fit = fitTable(
				table,
				{ time: 0, values: [1] },
				readAxis(hours("2030-02-01T00:00", 3, 24)),
				HOLD,
			);

			// Assert
			if ("problem" in fit) {
				throw new Error(fit.problem);
			}
			const [column] = fit.columns;
			if (column === undefined || "problem" in column) {
				throw new Error(column?.problem ?? "no column");
			}
			expect(column.values).toEqual(values);
			expect(fitSummary(fit, column)).toContain(`Dates are read as ${note}.`);
		},
	);

	test("12 AM reads as midnight, not noon", () => {
		// Arrange
		vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
		const table = parseCsv(
			csv([
				["1/12/2030 12:00 AM", "0"],
				["1/12/2030 1:00 AM", "1"],
				["1/12/2030 2:00 AM", "2"],
			]),
		);
		if ("problem" in table) {
			throw new Error(table.problem);
		}

		// Act
		const fit = fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(hours("2030-01-12T00:00", 3)),
			HOLD,
		);

		// Assert
		expect(valuesOf(fit).values).toEqual([0, 1, 2]);
	});

	test("a PM time reads in the afternoon", () => {
		// Arrange
		vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
		const table = parseCsv(
			csv([
				["1/12/2030 1:00 PM", "1"],
				["1/12/2030 2:00 PM", "2"],
			]),
		);
		if ("problem" in table) {
			throw new Error(table.problem);
		}

		// Act
		const fit = fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(hours("2030-01-12T13:00", 2)),
			HOLD,
		);

		// Assert
		expect(valuesOf(fit).values).toEqual([1, 2]);
	});

	test("a row whose day and month are both above 12 is not a date", () => {
		// Act
		const fit = fitDates([
			"12/01/2030 00:00",
			"13/13/2030 00:00",
			"14/01/2030 00:00",
		]);

		// Assert
		expect(fit).toEqual({
			problem: expect.stringContaining(
				"Row 3's time 13/13/2030 00:00 is not a date and time.",
			),
		});
	});

	test("a network whose labels look like dates in both orders matches them exactly", () => {
		// Arrange
		const table = parseCsv(
			csv([
				["13/01/2030", "1"],
				["01/14/2030", "2"],
			]),
		);
		if ("problem" in table) {
			throw new Error(table.problem);
		}

		// Act
		const fit = fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(["13/01/2030", "01/14/2030"]),
			HOLD,
		);

		// Assert
		expect(valuesOf(fit).values).toEqual([1, 2]);
	});

	test("a conflict among dates that match no label exactly is refused on a label axis", () => {
		// Arrange
		const table = parseCsv(
			csv([
				["2030-01-13", "1"],
				["13/01/2030", "2"],
				["01/14/2030", "3"],
			]),
		);
		if ("problem" in table) {
			throw new Error(table.problem);
		}

		// Act
		const fit = fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(["2030-01-13", "2030-01-14", "2030-01-16"]),
			HOLD,
		);

		// Assert
		expect(fit).toEqual({
			problem:
				"Row 3's date 13/01/2030 puts the day first, but row 4's 01/14/2030 puts the month first.",
		});
	});

	test("a first data row with no value is not taken for a second header row", () => {
		// Arrange
		const table = readSeriesTable(
			"timestep,gas\n13/01/2030,\n01/14/2030,2\n01/15/2030,3",
		);
		if ("problem" in table) {
			throw new Error(table.problem);
		}

		// Act
		const fit = fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(hours("2030-01-13T00:00", 3, 24)),
			HOLD,
		);

		// Assert
		expect(fit).toEqual({
			problem: expect.stringContaining("puts the day first"),
		});
	});

	test("a file with no header whose first row has no value keeps that row", () => {
		// Arrange
		const table = readSeriesTable("13/01/2030,\n01/14/2030,2\n01/15/2030,3");
		if ("problem" in table) {
			throw new Error(table.problem);
		}

		// Act
		const fit = fitTable(
			table,
			{ time: 0, values: [1] },
			readAxis(hours("2030-01-13T00:00", 3, 24)),
			HOLD,
		);

		// Assert
		expect(fit).toEqual({
			problem: expect.stringContaining("puts the day first"),
		});
	});

	test("a second header row whose heading looks like a date still joins the first", () => {
		// Act
		const table = readSeriesTable(
			"snapshot,VIC\n,01/02/2030\n2030-01-01T00:00,1",
		);

		// Assert
		if ("problem" in table) {
			throw new Error(table.problem);
		}
		expect(tableHeaders(table)).toEqual(["snapshot", "VIC 01/02/2030"]);
	});

	test("another network's labels are read as ISO alone, whatever the browser's locale", () => {
		// Arrange
		vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB");

		// Act
		const fit = fitSeries(
			["01/02/2030", "02/01/2030"],
			[1, 2],
			readAxis(["2030-01-02T00:00", "2030-02-01T00:00"]),
			HOLD,
			"iberia",
		);

		// Assert
		expect(fit).toEqual({
			problem: "iberia's timestep 1 is not a date and time.",
		});
	});

	test("a header naming a column with a date-shaped name is still the header", () => {
		// Act
		const table = readSeriesTable(
			"timestep,01/02/2030,gas\n2030-01-01T00:00,1,2",
		);

		// Assert
		if ("problem" in table) {
			throw new Error(table.problem);
		}
		expect(tableHeaders(table)).toEqual(["timestep", "01/02/2030", "gas"]);
	});

	test("a file with a day first in one row and a month first in another is refused", () => {
		// Act
		const fit = fitDates([
			"12/01/2030 00:00",
			"13/01/2030 00:00",
			"01/14/2030 00:00",
		]);

		// Assert
		expect(fit).toEqual({
			problem:
				"Row 3's date 13/01/2030 00:00 puts the day first, but row 4's 01/14/2030 00:00 puts the month first.",
		});
	});

	test("an ISO file gets no note about the order of its dates", () => {
		// Act
		const { notes } = valuesOf(
			fitDates(["2030-01-12T00:00", "2030-01-13T00:00", "2030-01-14T00:00"]),
		);

		// Assert
		expect(notes.join(" ")).not.toContain("Dates are read");
	});
});

test("one table fits many columns at once, each refused or fitted on its own", () => {
	// Arrange
	const table = parseCsv(
		[
			"utc_time,a,b,c",
			"2030-01-01T00:00,1,x,10",
			"2030-01-01T02:00,3,2,30",
		].join("\n"),
	);
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const fit = fitTable(
		table,
		{ time: 0, values: [1, 2, 3] },
		readAxis(hours("2030-01-01T00:00", 3)),
		LINE,
	);

	// Assert
	if ("problem" in fit) {
		throw new Error(fit.problem);
	}
	expect(
		fit.columns.map((column) =>
			"problem" in column ? column.problem : rounded(column.values),
		),
	).toEqual([[1, 2, 3], "Row 2 holds no number in b.", [10, 20, 30]]);
	expect(fit.headers).toEqual(["utc_time", "a", "b", "c"]);
});

test("a label axis's own labels count as a pasted column of times", () => {
	// Arrange
	const table = readSeriesTable(
		"Timestep\tES1-solar\npeak\t0.4\noff-peak\t0.5",
	);
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const timed = holdsTimes(table, readAxis(["peak", "off-peak"]));

	// Assert
	expect(timed).toBe(true);
	expect(holdsTimes(table, readAxis(["2030-01-01T00:00"]))).toBe(false);
});

function table(text: string) {
	const read = readSeriesTable(text);
	if ("problem" in read) {
		throw new Error(read.problem);
	}
	return read;
}

test("an axis numbered 0, 1, 2 takes a pasted row of numbers for values, not a time", () => {
	// Arrange
	const axis = readAxis(["0", "1", "2"]);

	// Act
	const lone = holdsTimes(table("1\t0.5"), axis);
	const headed = holdsTimes(table("Timestep\tES1-solar\n0\t0.4"), axis);

	// Assert
	expect(lone).toBe(false);
	expect(headed).toBe(true);
});

test("a first row the reader cannot tell for a header or data is no exact fit, but goes to the dialog", () => {
	// Arrange
	const axis = readAxis(["2030-01-01T00:00", "2030-01-01T01:00"]);

	// Act
	const numbered = table(
		"Timestep\t123\n2030-01-01T00:00\t0.5\n2030-01-01T01:00\t0.6",
	);
	const typo = table("typo\t99\n2030-01-01T00:00\t0.5\n2030-01-01T01:00\t0.6");

	// Assert
	for (const read of [numbered, typo]) {
		expect(exactFit(read, axis)).toBeUndefined();
		expect(holdsTimes(read, axis)).toBe(true);
	}
});

test("on an axis numbered 0, 1, 2, two columns that could each be the times are no exact fit, but go to the dialog", () => {
	// Act
	const fitted = exactFit(
		table("Value\tTimestep\n2\t0\n0\t1\n1\t2"),
		readAxis(["0", "1", "2"]),
	);

	// Assert
	expect(fitted).toBeUndefined();
	expect(
		holdsTimes(
			table("Value\tTimestep\n2\t0\n0\t1\n1\t2"),
			readAxis(["0", "1", "2"]),
		),
	).toBe(true);
});

test("a row with a spreadsheet's date in it is never folded into a second header", () => {
	// Act
	const read = table("power;time\n;13/01/2030 00:00\n3;13/01/2030 01:00");

	// Assert
	expect(read.rows.map(({ cells }) => cells)).toEqual([
		["power", "time"],
		["", "13/01/2030 00:00"],
		["3", "13/01/2030 01:00"],
	]);
});

test("an exact fit finds a label axis's time column wherever it sits", () => {
	// Act
	const fitted = exactFit(
		table("Value\tTimestep\n0.4\tpeak\n0.5\toff-peak"),
		readAxis(["peak", "off-peak"]),
	);

	// Assert
	expect(fitted?.columns.map(({ values }) => values)).toEqual([[0.4, 0.5]]);
	expect(fitted?.time).toBe(1);
});

test("a second row with a time no calendar has stays data, so the fit refuses it", () => {
	// Arrange
	const axis = readAxis(["2030-01-01T00:00", "2030-01-01T01:00"]);

	// Act
	const read = table(
		"Timestep\tValue\n2030-02-30T00:00\t#N/A\n2030-01-01T00:00\t1\n2030-01-01T01:00\t2",
	);

	// Assert
	expect(read.rows).toHaveLength(4);
	expect(exactFit(read, axis)).toBeUndefined();
});

test("a first row with a spreadsheet's date under the time column is data, wherever that column sits", () => {
	// Act
	const read = table("#N/A;13/01/2030 00:00\n1;13/01/2030 01:00");

	// Assert
	expect(tableHeaders(read)).toBeUndefined();
});

test("a component named like a date heads its column though the time column comes after it", () => {
	// Act
	const read = table(
		"01/02/2030;timestep\n1;13/01/2030 00:00\n2;13/01/2030 01:00",
	);

	// Assert
	expect(tableHeaders(read)).toEqual(["01/02/2030", "timestep"]);
});

test("Copy all of timesteps written with an offset is an exact fit when pasted back", () => {
	// Arrange
	const labels = [
		"2030-01-01 00:00:00+01:00",
		"2030-01-01 01:00:00+01:00",
		"2030-01-01 02:00:00+01:00",
	];
	const pasted = (times: readonly string[]) =>
		table(
			[
				"Timestep\tgas",
				...times.map((time, index) => `${time}\t${index}`),
			].join("\n"),
		);

	// Act
	const back = exactFit(pasted(labels), readAxis(labels));
	const shifted = exactFit(
		pasted(labels.map((label) => label.replace("+01:00", "+02:00"))),
		readAxis(labels),
	);

	// Assert
	expect(back?.columns.map(({ values }) => values)).toEqual([[0, 1, 2]]);
	expect(shifted).toBeUndefined();
});

function fitOf(text: string, axis: string[], choices = HOLD) {
	const table = parseCsv(text);
	if ("problem" in table) {
		throw new Error(table.problem);
	}
	const fit = fitTable(
		table,
		{ time: 0, values: [1] },
		readAxis(axis),
		choices,
	);
	if ("problem" in fit) {
		return fit;
	}
	const column = fit.columns[0];
	if (column === undefined || "problem" in column) {
		throw new Error("no column fitted");
	}
	return { fit, notes: fitSummary(fit, column) };
}

describe("a fit described in words", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const HOUR_MS = 3_600_000;
	const DAY_MS = 24 * HOUR_MS;

	test.each([
		[0, "one time"],
		[DAY_MS, "daily"],
		[7 * DAY_MS, "weekly"],
		[2 * DAY_MS, "every 2 days"],
		[HOUR_MS, "hourly"],
		[3 * HOUR_MS, "3-hourly"],
		[30 * 60_000, "30-minute"],
		[15_000, "every 15 seconds"],
		[1000, "every 1 second"],
		[1000 * DAY_MS, "every 1,000 days"],
	])("a step of %i ms is %j", (step, words) => {
		// Act
		const shown = resolution(step);

		// Assert
		expect(shown).toBe(words);
	});

	test("a dated axis is described by its resolution, span and count", () => {
		// Act
		const shown = axisSpan(readAxis(hours("2030-09-03T00:00", 3)));

		// Assert
		expect(shown).toBe("hourly, 3 Sept 2030 to 3 Sept 2030 · 3 timesteps");
	});

	test("an axis of labels is described by its count alone", () => {
		// Act
		const shown = axisSpan(readAxis(["winter", "summer"]));

		// Assert
		expect(shown).toBe("2 timesteps, matched by label");
	});

	test("a dated file is described by its resolution and span, a labelled one by its rows", () => {
		// Arrange
		const dated = fitOf(
			csv([
				["2019-01-01T00:00", "0"],
				["2019-01-01T03:00", "3"],
			]),
			hours("2030-01-01T00:00", 4),
		);
		const labelled = fitOf("label,pv\nwinter,1\nsummer,2", [
			"winter",
			"summer",
		]);
		if ("problem" in dated || "problem" in labelled) {
			throw new Error("not fitted");
		}

		// Act
		const spans = [fileSpan(dated.fit), fileSpan(labelled.fit)];

		// Assert
		expect(spans).toEqual(["3-hourly, 1 Jan 2019 to 1 Jan 2019", "2 rows"]);
	});

	test("a row number past a thousand is shown with its separator", () => {
		// Arrange
		const rows: [string, string][] = hours("2030-01-01T00:00", 1000).map(
			(time) => [time, "1"],
		);
		rows.push(["", "5"]);

		// Act
		const read = fitOf(csv(rows), hours("2030-01-01T00:00", 3));

		// Assert
		expect(read).toEqual({ problem: "Row 1,002 has a value but no time." });
	});

	test("four repeated times name three and count the one more", () => {
		// Arrange
		const rows: [string, string][] = hours("2030-01-01T00:00", 8).flatMap(
			(time, index) =>
				index < 4
					? ([
							[time, "1"],
							[time, "2"],
						] as [string, string][])
					: ([[time, "1"]] as [string, string][]),
		);

		// Act
		const read = fitOf(csv(rows), hours("2030-01-01T00:00", 8));

		// Assert
		if ("problem" in read) throw new Error(read.problem);
		expect(read.notes).toContain(
			"1 more time appears twice, so its first value is kept.",
		);
	});

	test("a file one timestep short at the start says one timestep holds its value", () => {
		// Act
		const read = fitOf(
			csv([
				["2030-01-01T01:00", "1"],
				["2030-01-01T02:00", "2"],
			]),
			hours("2030-01-01T00:00", 3),
		);

		// Assert
		if ("problem" in read) throw new Error(read.problem);
		expect(read.notes).toContain(
			"The file starts at 1 Jan 2030 01:00, so the first timestep holds its first value.",
		);
	});

	test("a series from another network is blamed as the source network", () => {
		// Act
		const fit = fitSeries(
			hours("2030-01-01T00:00", 4),
			[1, 2, 3, 4],
			readAxis(hours("2030-01-01T00:00", 3)),
			HOLD,
			"Iberia",
		);

		// Assert
		if ("problem" in fit) throw new Error(fit.problem);
		const column = fit.columns[0];
		if (column === undefined || "problem" in column) {
			throw new Error("no column fitted");
		}
		expect(fitSummary(fit, column)).toContain(
			"1 time of the source network falls outside the network's timesteps.",
		);
	});

	test("a gap of thousands of missing times formats only the few it names", () => {
		// Arrange
		const times = [
			...hours("2030-01-01T00:00", 20),
			...hours("2031-03-04T00:00", 20),
		];
		const read = fitOf(
			csv(times.map((time) => [time, "1"])),
			hours("2030-01-01T00:00", 20),
		);
		if ("problem" in read) throw new Error(read.problem);
		const column = read.fit.columns[0];
		if (column === undefined || "problem" in column) throw new Error("none");
		const formatted = vi.spyOn(i18n, "date");

		// Act
		const notes = fitSummary(read.fit, column);

		// Assert
		expect(notes.join(" ")).toContain("more are missing");
		expect(formatted.mock.calls.length).toBeLessThan(40);
	});

	test("a five-year gap between one-second readings is counted, not listed", () => {
		// Arrange
		const second = (at: number) =>
			new Date(Date.parse("2030-01-01T00:00:00Z") + at * 1000)
				.toISOString()
				.slice(0, 19);
		const years = 5 * 365 * 24 * 3600;
		const seconds = [
			...Array.from({ length: 10 }, (_, index) => index),
			...Array.from({ length: 10 }, (_, index) => 9 + years + index + 1),
		];
		const read = fitOf(
			csv(seconds.map((at) => [second(at), "1"])),
			hours("2030-01-01T00:00", 20),
		);
		if ("problem" in read) throw new Error(read.problem);

		// Act
		const note = read.notes.find((text) => text.includes("missing"));

		// Assert
		expect(note).toBe(
			"1 Jan 2030 00:00:10, 1 Jan 2030 00:00:11 and 1 Jan 2030 00:00:12 and 157,679,997 more are missing from the file, so they are filled the same way.",
		);
	});

	test("a labelled row whose value is text is refused, not read as a second header", () => {
		// Arrange
		const axis = readAxis(["peak", "off-peak"]);
		const table = readSeriesTable("timestep,power\npeak,bad\noff-peak,4", axis);
		if ("problem" in table) throw new Error(table.problem);

		// Act
		const fit = fitTable(table, { time: 0, values: [1] }, axis, HOLD);

		// Assert
		expect(fit).toMatchObject({
			columns: [{ problem: "Row 2 holds no number in power." }],
		});
	});

	test("readings inside the last timestep do not make the years differ", () => {
		// Act
		const read = fitOf(
			csv([
				["2030-01-01T01:15", "1"],
				["2030-01-01T01:30", "2"],
			]),
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		if ("problem" in read) throw new Error(read.problem);
		expect(read.fit.file).toMatchObject({ yearsDiffer: false });
	});

	test("a row labelled like a date alias is not the axis label it aliases", () => {
		// Arrange
		const axis = readAxis(["1970-01-01", "peak"]);
		const table = parseCsv("label,v\n@0,7\npeak,2");
		if ("problem" in table) throw new Error(table.problem);

		// Act
		const fit = fitTable(table, { time: 0, values: [1] }, axis, HOLD);

		// Assert
		if ("problem" in fit) throw new Error(fit.problem);
		expect(fit.file).toMatchObject({ kind: "labels", offAxis: 1 });
	});

	test("a labelled row under a time column that is not first is refused, not joined into a header", () => {
		// Arrange
		const axis = readAxis(["peak", "off-peak"]);
		const table = readSeriesTable("power,timestep\nbad,peak\n4,off-peak", axis);
		if ("problem" in table) throw new Error(table.problem);

		// Act
		const fit = fitTable(table, { time: 1, values: [0] }, axis, HOLD);

		// Assert
		expect(fit).toMatchObject({
			columns: [{ problem: "Row 2 holds no number in power." }],
		});
	});

	test("a headerless file whose first row is a label is checked, not read as a header", () => {
		// Arrange
		const axis = readAxis(["peak", "off-peak"]);
		const table = parseCsv("peak,bad\noff-peak,4");
		if ("problem" in table) throw new Error(table.problem);

		// Act
		const fit = fitTable(table, { time: 0, values: [1] }, axis, HOLD);

		// Assert
		expect(fit).toMatchObject({
			columns: [{ problem: "Row 1 holds no number in column 2." }],
		});
	});

	test("a blank line inside a paste keyed by an axis's labels does not hide its times", () => {
		// Arrange
		const table = parseCsv("peak,1\n\noff-peak,2");
		if ("problem" in table) throw new Error(table.problem);

		// Act
		const holds = holdsTimes(table, readAxis(["peak", "off-peak"]));

		// Assert
		expect(holds).toBe(true);
	});

	test("a file's missing times are not said to be filled when no timestep needed it", () => {
		// Arrange
		const times = [
			...hours("2030-01-01T00:00", 20),
			...hours("2030-01-02T06:00", 5),
		];

		// Act
		const read = fitOf(
			csv(times.map((time) => [time, "1"])),
			hours("2030-01-01T00:00", 20),
		);

		// Assert
		if ("problem" in read) throw new Error(read.problem);
		expect(read.notes).toContain(
			"1 Jan 2030 20:00, 1 Jan 2030 21:00 and 1 Jan 2030 22:00 and 7 more are missing from the file.",
		);
		expect(read.notes.join(" ")).not.toContain("filled the same way");
	});

	test("a time outside the network's timesteps is not called unused", () => {
		// Act
		const read = fitOf(
			csv([
				["2030-01-01T00:00", "0"],
				["2030-01-01T03:00", "30"],
			]),
			hours("2030-01-01T00:00", 3),
			LINE,
		);

		// Assert
		if ("problem" in read) throw new Error(read.problem);
		expect(read.notes).toContain(
			"1 time of the file falls outside the network's timesteps.",
		);
	});
});

function fittedColumn(text: string, axis: string[], choices = LINE) {
	const read = readSeriesTable(text);
	if ("problem" in read) throw new Error(read.problem);
	const fit = fitTable(read, { time: 0, values: [1] }, readAxis(axis), choices);
	if ("problem" in fit) throw new Error(fit.problem);
	const column = fit.columns[0];
	if (column === undefined || "problem" in column) {
		throw new Error(column?.problem ?? "no column");
	}
	return { fit, column, notes: fitSummary(fit, column) };
}

describe("a first row of names", () => {
	test("a value column headed by an ISO date keeps its heading on a dated axis, and fits exactly", () => {
		// Arrange
		const read = table("timestep,2030-01-02\n2030-01-01,1\n2030-01-02,2");
		const axis = readAxis(["2030-01-01T00:00", "2030-01-02T00:00"]);

		// Act
		const fit = fitTable(read, { time: 0, values: [1] }, axis, LINE);

		// Assert
		expect(fit).toMatchObject({
			headers: ["timestep", "2030-01-02"],
			columns: [{ values: [1, 2] }],
		});
		expect(exactFit(read, axis)?.columns.map(({ values }) => values)).toEqual([
			[1, 2],
		]);
	});

	test("a dated file whose first row names a value column with a number loads with that row as its header", () => {
		// Act
		const { fit, column } = fittedColumn(
			"Timestep\t123\n2030-01-01T00:00\t0.5\n2030-01-01T01:00\t0.6",
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		expect(fit.headers).toEqual(["Timestep", "123"]);
		expect(column.values).toEqual([0.5, 0.6]);
	});

	test("the header after leading blank rows is the header, and rows keep their numbers in the file", () => {
		// Arrange
		const read = table(
			"\ntimestep,power\n2030-01-01T00:00,x\n2030-01-01T01:00,2",
		);

		// Act
		const fit = fitTable(
			read,
			{ time: 0, values: [1] },
			readAxis(hours("2030-01-01T00:00", 2)),
			LINE,
		);

		// Assert
		expect(fit).toMatchObject({
			headers: ["timestep", "power"],
			columns: [{ problem: "Row 3 holds no number in power." }],
		});
	});

	test("a timestep of the axis under two header rows is data, not a pandas index name", () => {
		// Arrange
		const axis = readAxis(["peak", "2030-01-01"]);
		const read = readSeriesTable(
			"region,VIC\ntech,wind\npeak,\n2030-01-01,2",
			axis,
		);
		if ("problem" in read) throw new Error(read.problem);

		// Act
		const fit = fitTable(read, { time: 0, values: [1] }, axis, HOLD);

		// Assert
		expect(fit).toMatchObject({
			headers: ["region tech", "VIC wind"],
			columns: [{ values: [2, 2] }],
		});
	});

	test("a column is blank by the same header decision the fit makes on a label axis", () => {
		// Arrange
		const read = table("peak,bad\noff-peak,");

		// Act
		const blank = blankColumns(read, readAxis(["peak", "off-peak"]));

		// Assert
		expect([...blank]).toEqual([]);
	});
});

describe("values near a double's limit", () => {
	test("the mean of finite readings stays finite", () => {
		// Act
		const { column } = fittedColumn(
			csv([
				["2030-01-01T00:00", "1e308"],
				["2030-01-01T00:30", "1e308"],
				["2030-01-01T01:00", "1"],
				["2030-01-01T01:30", "3"],
			]),
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		expect(column.values).toEqual([1e308, 2]);
	});

	test("a straight line between finite readings stays finite", () => {
		// Act
		const { column } = fittedColumn(
			csv([
				["2030-01-01T00:00", "0"],
				["2030-01-01T02:00", "1e308"],
			]),
			hours("2030-01-01T00:00", 3),
		);

		// Assert
		expect(column.values).toEqual([0, 5e307, 1e308]);
	});
});

describe("notes that say only what the fit did", () => {
	test("a leap day taking 28 February's values does not stretch the held start or end", () => {
		// Act
		const { fit, column, notes } = fittedColumn(
			csv([
				["2030-02-28T12:00", "1"],
				["2030-02-28T13:00", "2"],
			]),
			hours("2032-02-28T00:00", 48),
		);

		// Assert
		expect(notes).toContain(
			"The file starts at 28 Feb 2030 12:00, so the first 12 timesteps hold its first value.",
		);
		expect(notes).toContain(
			"The file ends at 28 Feb 2030 13:00, so the last 10 timesteps hold its last value.",
		);
		expect(column.values.slice(24, 36)).toEqual(Array(12).fill(1));
		expect(fit.offers.between).toBe(false);
	});

	test("an axis that ends inside a leap day holding the file's first value does not say it ends on the last", () => {
		// Act
		const { notes } = fittedColumn(
			csv([
				["2030-02-28T12:00", "1"],
				["2030-02-28T13:00", "2"],
			]),
			hours("2032-02-28T00:00", 30),
		);

		// Assert
		expect(notes.join(" ")).not.toContain("so the last");
	});

	test("an empty reading the mean leaves out is not said to be filled", () => {
		// Act
		const { notes } = fittedColumn(
			csv([
				["2030-01-01T00:00", "4"],
				["2030-01-01T00:30", ""],
				["2030-01-01T01:00", "6"],
				["2030-01-01T01:30", "6"],
			]),
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		expect(notes.join(" ")).not.toContain("filled");
	});

	test("a fit that fills nothing at another resolution does not call it the same", () => {
		// Act
		const { notes } = fittedColumn(
			csv([
				["2030-01-01T00:00", "0"],
				["2030-01-01T01:00", "1"],
				["2030-01-01T04:00", "4"],
				["2030-01-01T07:00", "7"],
			]),
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		expect(notes).toContain("No timestep needs filling.");
		expect(notes.join(" ")).not.toContain("Same resolution");
	});
});

test("a lone column whose first row is a label of the axis is not read as a one-value-per-timestep file under a header", () => {
	// Arrange
	const table = parseCsv("peak\n1");
	if (!("rows" in table)) throw new Error("not read");

	// Act
	const positional = byTimestep(table, ["peak"]);

	// Assert
	expect(positional).toBeUndefined();
});

test("a first row naming one of the axis's labels is data, so it is not joined with a second header row", () => {
	// Arrange
	const axis = readAxis(["peak", "off-peak"]);

	// Act
	const read = readSeriesTable("peak,bad\nsub,head\noff-peak,4", axis);

	// Assert
	expect("rows" in read && read.rows.map(({ cells }) => cells)).toEqual([
		["peak", "bad"],
		["sub", "head"],
		["off-peak", "4"],
	]);
});

describe("a second round of parser edge cases", () => {
	test("a network copy keeps a label that opens with a quote apart from the one without", () => {
		// Act
		const fit = fitSeries(
			["'-peak", "-peak"],
			[1, 2],
			readAxis(["'-peak", "-peak"]),
			HOLD,
			"Iberia",
		);

		// Assert
		expect(fit).toMatchObject({ columns: [{ values: [1, 2] }] });
	});

	test("a lone column keyed by the axis keeps a label that opens with a quote apart from the one without", () => {
		// Act
		const fitted = exactFit(table("1\n2"), readAxis(["'-peak", "-peak"]));

		// Assert
		expect(fitted?.columns.map(({ values }) => values)).toEqual([[1, 2]]);
	});

	test("two header rows after a blank row are joined", () => {
		// Act
		const { fit, column } = fittedColumn(
			"\nregion,VIC\ntech,wind\n2030-01-01T00:00,1\n2030-01-01T01:00,2",
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		expect(fit.headers).toEqual(["region tech", "VIC wind"]);
		expect(column.values).toEqual([1, 2]);
	});

	test("an ISO date heading a value column in the second header row is joined", () => {
		// Act
		const { fit, column } = fittedColumn(
			"snapshot,VIC\n,2030-01-02\n2030-01-01T00:00,1\n2030-01-01T01:00,2",
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		expect(fit.headers).toEqual(["snapshot", "VIC 2030-01-02"]);
		expect(column.values).toEqual([1, 2]);
	});

	test("a joined heading that opens with a quoted formula start is decoded once", () => {
		// Act
		const { fit } = fittedColumn(
			"snapshot,''=north\n,wind\n2030-01-01T00:00,1\n2030-01-01T01:00,2",
			hours("2030-01-01T00:00", 2),
		);

		// Assert
		expect(fit.headers).toEqual(["snapshot", "'=north wind"]);
	});

	test("a blank line between pasted timesteps written with an offset still fits exactly", () => {
		// Arrange
		const labels = ["2030-01-01 00:00:00+01:00", "2030-01-01 01:00:00+01:00"];

		// Act
		const fitted = exactFit(
			table(`${labels[0]}\t0\n\n${labels[1]}\t1`),
			readAxis(labels),
		);

		// Assert
		expect(fitted?.columns.map(({ values }) => values)).toEqual([[0, 1]]);
	});
});

describe("review of part 1", () => {
	test.each([
		{
			name: "the same infinity at both ends",
			near: "inf",
			far: "inf",
			values: ["Infinity", "Infinity", "Infinity", 4],
		},
		{
			name: "an infinity at the start",
			near: "inf",
			far: "0",
			values: ["Infinity", "Infinity", 0, 4],
		},
		{
			name: "an infinity at the end",
			near: "0",
			far: "-inf",
			values: [0, "-Infinity", "-Infinity", 4],
		},
	])(
		"a line beside an infinite reading holds it, with $name",
		({ near, far, values }) => {
			// Act
			const { column } = fittedColumn(
				csv([
					["2030-01-01T00:00", near],
					["2030-01-01T02:00", far],
					["2030-01-01T03:00", "4"],
				]),
				hours("2030-01-01T00:00", 4),
			);

			// Assert
			expect(column.values).toEqual(values);
		},
	);

	test.each([
		{ time: "2030-01-01T01:00", shown: "01:00" },
		{ time: "2030-01-01T01:00:10", shown: "01:00:10" },
		{ time: "2030-01-01T01:00:10.123", shown: "01:00:10.123" },
	])(
		"a one-row file's notes show its time as precisely as it is written, $shown",
		({ time, shown }) => {
			// Act
			const { notes } = fittedColumn(
				csv([[time, "5"]]),
				hours("2030-01-01T00:00", 3),
			);

			// Assert
			expect(notes).toContain(
				`The file starts at 1 Jan 2030 ${shown}, so the first timestep holds its first value.`,
			);
		},
	);

	test("on a label axis a component named like a timestep label stays in the header", () => {
		// Arrange
		const axis = readAxis(["peak", "offpeak", "night"]);
		const read = table("timestep,north,peak\npeak,1,4\noffpeak,2,5\nnight,3,6");

		// Act
		const headers = tableHeaders(read, axis);

		// Assert
		expect(headers).toEqual(["timestep", "north", "peak"]);
		expect(exactFit(read, axis)?.columns.map(({ values }) => values)).toEqual([
			[1, 2, 3],
			[4, 5, 6],
		]);
	});

	test("a first row holding a timestep label and a text value is not joined into a header", () => {
		// Arrange
		const axis = readAxis(["peak", "offpeak", "night"]);
		const read = readSeriesTable(
			"peak,bad\nother,oops\noffpeak,2\nnight,3",
			axis,
		);
		if ("problem" in read) throw new Error(read.problem);

		// Act
		const fit = fitTable(read, { time: 0, values: [1] }, axis, HOLD);

		// Assert
		expect(fit).toMatchObject({
			columns: [{ problem: "Row 1 holds no number in column 2." }],
		});
	});

	test("missing times outside the network's timesteps are not said to be filled", () => {
		// Act
		const { notes } = fittedColumn(
			csv([
				["2030-01-01T00:00", "0"],
				["2030-01-01T01:00", ""],
				["2030-01-01T02:00", "2"],
				["2030-01-01T03:00", "3"],
				["2030-01-01T04:00", "4"],
				["2030-01-01T07:00", "7"],
			]),
			hours("2030-01-01T00:00", 4),
		);

		// Assert
		expect(notes).toContain(
			"1 Jan 2030 05:00 and 1 Jan 2030 06:00 are missing from the file.",
		);
	});
});
