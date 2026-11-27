import { expect, test } from "vitest";
import { parseCsv, readLabels, readValue } from "@/lib/csv";

function labelsOf(text: string) {
	const table = parseCsv(text);
	return "problem" in table ? table : readLabels(table, 0);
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

test("a text-only comma file keeps a semicolon inside its labels", () => {
	// Act
	const read = labelsOf("winter;peak,red,low\nsummer;night,blue,high");

	// Assert
	expect(read).toEqual({
		labels: ["winter;peak", "summer;night"],
		header: undefined,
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

test("a row number past a thousand is shown with its separator", () => {
	// Arrange
	const rows = Array.from({ length: 999 }, (_, index) => `t${index + 1}`);

	// Act
	const read = labelsOf([...rows, "", "last"].join("\n"));

	// Assert
	expect(read).toEqual({ problem: "Row 1,000 has no label." });
});

test("text after a closing quote is refused in the file's own words", () => {
	// Act
	const read = labelsOf('timestep\n"2030-01-01T00:00"x\n2030-01-01T01:00');

	// Assert
	expect(read).toEqual({
		problem: "Row 2: a quoted value has text after its closing quote.",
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

test("a comma file whose text cells hold semicolons is read as comma-delimited", () => {
	// Arrange
	const text =
		"2030-01-01T00:00,a;b,0.5,1.25\n2030-01-01T01:00,c;d,0.25,2\n2030-01-01T02:00,e;f,0.75,3\n";

	// Act
	const read = parseCsv(text);

	// Assert
	expect(read).toMatchObject({ delimiter: "," });
});

test("a leading apostrophe that guards nothing is part of the label", () => {
	// Act
	const read = labelsOf("timestep\n'Jan\n'2030");

	// Assert
	expect(read).toEqual({ labels: ["'Jan", "'2030"], header: "timestep" });
});

test("a leading apostrophe that guards a formula is dropped from the label", () => {
	// Act
	const read = labelsOf("timestep\n'=HYPERLINK(1)\n'+1");

	// Assert
	expect(read).toEqual({ labels: ["=HYPERLINK(1)", "+1"], header: "timestep" });
});

test.each([
	["a tab", "winter\tpeak;5\nsummer\tnight;6", "\t"],
	["a pipe", "winter|peak;5\nsummer|night;6", "|"],
])(
	"%s file keeps its delimiter when a semicolon reading holds a value",
	(_, text, delimiter) => {
		// Act
		const read = parseCsv(text);

		// Assert
		expect(read).toMatchObject({ delimiter });
	},
);
