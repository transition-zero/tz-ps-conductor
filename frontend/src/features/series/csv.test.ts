import { expect, test } from "vitest";
import { WIDE_SERIES } from "#/test/series";
import {
	parseCsv,
	readLabels,
	readSeriesHeader,
	readValue,
	readValueColumn,
	seriesHeader,
	writeSeriesCsv,
	writeWideCsv,
} from "./csv";
import { tableHeaders } from "./fit";

function labelsOf(text: string) {
	const table = parseCsv(text);
	return "problem" in table ? table : readLabels(table, 0);
}

function seriesOf(text: string) {
	const table = parseCsv(text);
	return "problem" in table
		? table
		: readValueColumn(table.rows, 0, table.delimiter);
}

test("a one-column file is read a label a row, its timestep header skipped in any case", () => {
	// Act
	const read = labelsOf("TimeStep\nwinter peak\nsummer night\n");

	// Assert
	expect(read).toEqual({
		labels: ["winter peak", "summer night"],
		header: "TimeStep",
	});
});

test("a first row that is not a date above rows that are is a header", () => {
	// Act
	const read = labelsOf("snapshot\n2030-01-01 00:00:00\n2030-01-01 01:00:00");

	// Assert
	expect(read).toEqual({
		labels: ["2030-01-01 00:00:00", "2030-01-01 01:00:00"],
		header: "snapshot",
	});
});

test("labels that are not dates are kept from the first row when it is not timestep", () => {
	// Act
	const read = labelsOf("winter peak\nsummer night\nspring day");

	// Assert
	expect(read).toEqual({
		labels: ["winter peak", "summer night", "spring day"],
		header: undefined,
	});
});

test("a byte order mark, CRLF line ends and spaces around a label are dropped", () => {
	// Act
	const read = labelsOf(
		"﻿timestep\r\n 2030-01-01T00:00 \r\n2030-01-01T01:00\r\n",
	);

	// Assert
	expect(read).toEqual({
		labels: ["2030-01-01T00:00", "2030-01-01T01:00"],
		header: "timestep",
	});
});

test("a quoted label keeps its comma", () => {
	// Act
	const read = labelsOf('"week 1, Monday"\n"week 1, Tuesday"');

	// Assert
	expect(read).toEqual({
		labels: ["week 1, Monday", "week 1, Tuesday"],
		header: undefined,
	});
});

test("a repeated label is refused, naming both rows", () => {
	// Act
	const read = labelsOf(
		"timestep\n2030-01-01T00:00\n2030-01-01T01:00\n2030-01-01T00:00",
	);

	// Assert
	expect(read).toEqual({
		problem: "Row 4 repeats 2030-01-01T00:00 from row 2.",
	});
});

test("an empty label is refused, naming its row", () => {
	// Act
	const read = labelsOf("timestep\n2030-01-01T00:00\n\n2030-01-01T02:00\n");

	// Assert
	expect(read).toEqual({ problem: "Row 3 has no label." });
});

test("an empty cell after the label, as a spreadsheet can save, is not a second column", () => {
	// Act
	const read = labelsOf("timestep,\nwinter peak,\nsummer night,\n");

	// Assert
	expect(read).toEqual({
		labels: ["winter peak", "summer night"],
		header: "timestep",
	});
});

test.each([
	["an empty file", ""],
	["a header alone", "timestep\n"],
])("%s is refused", (_, text) => {
	// Act
	const read = labelsOf(text);

	// Assert
	expect(read).toEqual({ problem: "The file holds no labels." });
});

test("an unterminated quote is refused, naming its row", () => {
	// Act
	const read = labelsOf('timestep\n2030-01-01T00:00\n"2030-01-01T01:00\n');

	// Assert
	expect(read).toEqual({ problem: "Row 3: a quoted value is not closed." });
});

test("text after a closing quote is refused in words of its own", () => {
	// Act
	const read = parseCsv('timestep\n"a"b\n');

	// Assert
	expect(read).toEqual({
		problem: "Row 2: a quoted value has text after its closing quote.",
	});
});

test("a label holding the NUL character is refused, naming its row", () => {
	// Act
	const read = labelsOf("timestep\nwinter\u0000peak\nsummer night\n");

	// Assert
	expect(read).toEqual({
		problem: "Row 2 holds a character that cannot be stored.",
	});
});

test.each([
	["a tab", "winter;peak\t1\nsummer;night\t2"],
	["a pipe", "winter;peak|1\nsummer;night|2"],
])("%s file keeps a semicolon inside its labels", (_, text) => {
	// Act
	const read = labelsOf(text);

	// Assert
	expect(read).toEqual({
		labels: ["winter;peak", "summer;night"],
		header: undefined,
	});
});

test.each([
	["a tab", "winter\tpeak;5\nsummer\tnight;6"],
	["a pipe", "winter|peak;5\nsummer|night;6"],
])(
	"%s file keeps its delimiter when a semicolon reading holds a value",
	(_, text) => {
		// Act
		const read = labelsOf(text);

		// Assert
		expect(read).toEqual({ labels: ["winter", "summer"], header: undefined });
	},
);

test("a text-only comma file keeps a semicolon inside its labels", () => {
	// Act
	const read = labelsOf("winter;peak,red,low\nsummer;night,blue,high");

	// Assert
	expect(read).toEqual({
		labels: ["winter;peak", "summer;night"],
		header: undefined,
	});
});

test.each([
	["0.5", 0.5],
	[" -12 ", -12],
	["+3", 3],
	["1e3", 1000],
	[".25", 0.25],
	["4.", 4],
	["NaN", "NaN"],
	["nan", "NaN"],
	["Infinity", "Infinity"],
	["inf", "Infinity"],
	["+INF", "Infinity"],
	["-Infinity", "-Infinity"],
	["-inf", "-Infinity"],
])("the cell %j reads as %j", (cell, value) => {
	// Act
	const read = readValue(cell);

	// Assert
	expect(read).toBe(value);
});

test.each([
	["blank", ""],
	["text", "n/a"],
	["a decimal comma", "0,5"],
	["a hex number", "0x10"],
	["a number past a double's range", "1e400"],
	["a signed NaN", "-NaN"],
])("%s is not a value", (_, cell) => {
	// Act
	const read = readValue(cell);

	// Assert
	expect(read).toBeUndefined();
});

test.each([
	["0,5", 0.5],
	["-1,25e2", -125],
	[",25", 0.25],
	["0.5", 0.5],
])(
	"in a file delimited by semicolons the cell %j reads as %j",
	(cell, value) => {
		// Act
		const read = readValue(cell, ";");

		// Assert
		expect(read).toBe(value);
	},
);

test.each([
	["a thousands separator with a decimal comma", "1.000,5"],
	["a space between thousands", "1 000,5"],
	["two commas", "1,000,000"],
])("in a file delimited by semicolons %s is not a value", (_, cell) => {
	// Act
	const read = readValue(cell, ";");

	// Assert
	expect(read).toBeUndefined();
});

test("a decimal comma in a file delimited by commas is not a value", () => {
	// Act
	const read = readValue("0,5", ",");

	// Assert
	expect(read).toBeUndefined();
});

test("a header's unit in brackets is read apart from its name", () => {
	// Act
	const header = readSeriesHeader(" p_max_pu [per unit] ");

	// Assert
	expect(header).toEqual({
		text: "p_max_pu [per unit]",
		name: "p_max_pu",
		unit: "per unit",
	});
});

test("a header with no brackets has no unit", () => {
	// Act
	const header = readSeriesHeader("p_max_pu");

	// Assert
	expect(header).toEqual({
		text: "p_max_pu",
		name: "p_max_pu",
		unit: undefined,
	});
});

test("a column's values keep their file rows, under a header that is not a number", () => {
	// Arrange
	const read = parseCsv("timestep,p_set [MW]\nt0,1\nt1,NaN\nt2,-inf\n");
	if ("problem" in read) throw new Error(read.problem);

	// Act
	const column = readValueColumn(read.rows, 1, read.delimiter);

	// Assert
	expect(column).toEqual({
		values: [1, "NaN", "-Infinity"],
		rows: [2, 3, 4],
		header: { text: "p_set [MW]", name: "p_set", unit: "MW" },
	});
});

test("blank and non-numeric cells are refused by row, the first five named and the rest counted", () => {
	// Act
	const column = seriesOf(
		["p_max_pu", "0.1", "x", "", "0.2", "n/a", "-", "?", "0.3", "y", "z"].join(
			"\n",
		),
	);

	// Assert
	expect(column).toEqual({
		problem: "Rows 3, 4, 6, 7 and 8 hold no number, and 2 more.",
	});
});

test.each([
	["one row", "p_max_pu\n0.1\nx\n", "Row 3 holds no number."],
	["three rows", "0.1\nx\ny\n0.2\nz", "Rows 2, 3 and 5 hold no number."],
])("%s holding no number are named", (_, text, problem) => {
	// Act
	const column = seriesOf(text);

	// Assert
	expect(column).toEqual({ problem });
});

test.each([
	["an empty file", ""],
	["a header alone", "p_max_pu\n"],
])("%s holds no values", (_, text) => {
	// Act
	const column = seriesOf(text);

	// Assert
	expect(column).toEqual({ problem: "The file holds no values." });
});

test("a decimal comma quoted in a file delimited by commas is refused", () => {
	// Act
	const column = seriesOf('p_max_pu\n"0,5"\n"0,25"\n');

	// Assert
	expect(column).toEqual({ problem: "Rows 2 and 3 hold no number." });
});

test("a comma file whose text cells hold semicolons is read as comma-delimited", () => {
	// Arrange
	const text =
		"2030-01-01T00:00,a;b,0.5,1.25\n2030-01-01T01:00,c;d,0.25,2\n2030-01-01T02:00,e;f,0.75,3\n";

	// Act
	const read = parseCsv(text);

	// Assert
	expect(read).toMatchObject({ delimiter: "," });
});

test.each([
	[
		"a trailing value",
		"Jan, week 1;5\nFeb, week 2;6\n",
		["Jan, week 1", "Feb, week 2"],
	],
	[
		"a decimal comma",
		"Jan, week 1;1,5\nFeb, week 2;2,5\n",
		["Jan, week 1", "Feb, week 2"],
	],
])(
	"labels holding commas, in a file delimited by semicolons with %s, are read on semicolons",
	(_, text, labels) => {
		// Act
		const read = labelsOf(text);

		// Assert
		expect(read).toEqual({ labels, header: undefined });
	},
);

const FORMULA_LABELS = [
	"=HYPERLINK(1)",
	"+1",
	"-1",
	"@SUM(A1)",
	"'=quoted",
	"Jan",
];

test("a label a spreadsheet would run as a formula is written as text, a negative value as it is", () => {
	// Act
	const text = writeSeriesCsv("timestep header", FORMULA_LABELS.slice(0, 4), [
		-5,
		2,
		"-Infinity",
		"NaN",
	]);

	// Assert
	expect(text.split("\r\n")).toEqual([
		"timestep,timestep header",
		"'=HYPERLINK(1),-5",
		"'+1,2",
		"'-1,-Infinity",
		"'@SUM(A1),NaN",
	]);
});

test("a header a spreadsheet would run as a formula is written as text", () => {
	// Act
	const text = writeSeriesCsv("=cmd [MW]", ["a"]);

	// Assert
	expect(text.split("\r\n")[0]).toBe("timestep,'=cmd [MW]");
});

test("a labels file written by the template reads back its labels", () => {
	// Arrange
	const table = parseCsv(writeSeriesCsv("p_max_pu", FORMULA_LABELS));
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const read = readLabels(table, 0);

	// Assert
	expect(read).toEqual({ labels: FORMULA_LABELS, header: "timestep" });
});

test("a leading apostrophe that guards nothing is part of the label", () => {
	// Act
	const read = labelsOf("timestep\n'Jan\n'2030");

	// Assert
	expect(read).toEqual({ labels: ["'Jan", "'2030"], header: "timestep" });
});

test("labels and values written to a series file read back as they were", () => {
	// Arrange
	const values = FORMULA_LABELS.map((_, index) => index - 3);
	const table = parseCsv(writeSeriesCsv("=cmd [MW]", FORMULA_LABELS, values));
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const labels = readLabels(table, 0);
	const column = readValueColumn(table.rows, 1, table.delimiter, "skip");

	// Assert
	expect(labels).toMatchObject({ labels: FORMULA_LABELS });
	expect(column).toMatchObject({
		values,
		header: { text: "=cmd [MW]", name: "=cmd", unit: "MW" },
	});
});

test("component names and labels written to a wide file read back as they were", () => {
	// Arrange
	const names = ["=HYPERLINK(1)", "-wind", "solar"];
	const table = parseCsv(
		writeWideCsv(names, FORMULA_LABELS, [
			FORMULA_LABELS.map((_, index) => index),
			FORMULA_LABELS.map((_, index) => -index),
			FORMULA_LABELS.map(() => 1),
		]),
	);
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const headers = tableHeaders(table);
	const labels = readLabels(table, 0);

	// Assert
	expect(headers?.slice(1)).toEqual(names);
	expect(labels).toMatchObject({ labels: FORMULA_LABELS });
});

test("writeWideCsv writes the wide series contract fixture byte for byte, as the server's series CSV must", () => {
	// Arrange
	const held = WIDE_SERIES.components.filter(
		(name) => WIDE_SERIES.series[name] !== undefined,
	);

	// Act
	const text = writeWideCsv(
		held.map((name) => seriesHeader(name, WIDE_SERIES.unit)),
		WIDE_SERIES.timesteps,
		held.map((name) => WIDE_SERIES.series[name]),
	);

	// Assert
	expect(text).toBe(WIDE_SERIES.csv);
});
