import { expect, test } from "vitest";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import {
	defaultSeriesColumns,
	parseCsv,
	readLabels,
	readSeriesCsv,
	readSeriesHeader,
	readValue,
	readValueColumn,
	readWideCsv,
	writeSeriesCsv,
	writeWideCsv,
} from "./csv";

function labelsOf(text: string) {
	const table = parseCsv(text);
	return "problem" in table ? table : readLabels(table, 0);
}

function seriesOf(text: string) {
	const table = parseCsv(text);
	return "problem" in table
		? table
		: readSeriesCsv(table, defaultSeriesColumns(table));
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

test("rows are numbered as in the file and the delimiter is detected", () => {
	// Act
	const rows = parseCsv("timestep;p_max_pu\r\n2030-01-01T00:00;0.5\r\n\r\n");

	// Assert
	expect(rows).toEqual({
		rows: [
			{ row: 1, cells: ["timestep", "p_max_pu"] },
			{ row: 2, cells: ["2030-01-01T00:00", "0.5"] },
		],
		delimiter: ";",
		columns: 2,
	});
});

test("an unterminated quote is refused, naming its row", () => {
	// Act
	const read = labelsOf('timestep\n2030-01-01T00:00\n"2030-01-01T01:00\n');

	// Assert
	expect(read).toEqual({ problem: "Row 3: Quoted field unterminated." });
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

test("a first row that is a number is a value, not a header", () => {
	// Act
	const column = seriesOf("0.5\n0.25\n");

	// Assert
	expect(column).toEqual({
		columns: 1,
		values: [0.5, 0.25],
		rows: [1, 2],
		header: undefined,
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

test("a one-column file delimited by semicolons reads decimal commas", () => {
	// Act
	const column = seriesOf("p_max_pu;\n0,5;\n0,25;\n");

	// Assert
	expect(column).toEqual({
		columns: 1,
		values: [0.5, 0.25],
		rows: [2, 3],
		header: { text: "p_max_pu", name: "p_max_pu", unit: undefined },
	});
});

test("a two-column file delimited by semicolons reads decimal commas", () => {
	// Act
	const read = seriesOf(
		"timestep;p_max_pu\n2030-01-01T00:00;0,5\n2030-01-01T01:00;0,25\n",
	);

	// Assert
	expect(read).toEqual({
		columns: 2,
		delimiter: ";",
		pairs: [
			{ label: "2030-01-01T00:00", value: 0.5, row: 2 },
			{ label: "2030-01-01T01:00", value: 0.25, row: 3 },
		],
		header: { text: "p_max_pu", name: "p_max_pu", unit: undefined },
	});
});

test("a headerless two-column file delimited by semicolons whose every value has a decimal comma is read on semicolons", () => {
	// Act
	const read = seriesOf(
		"2030-01-01T00:00;1,5\n2030-01-01T01:00;2,5\n2030-01-01T02:00;3,5\n",
	);

	// Assert
	expect(read).toEqual({
		columns: 2,
		delimiter: ";",
		pairs: [
			{ label: "2030-01-01T00:00", value: 1.5, row: 1 },
			{ label: "2030-01-01T01:00", value: 2.5, row: 2 },
			{ label: "2030-01-01T02:00", value: 3.5, row: 3 },
		],
		header: undefined,
	});
});

test("a decimal comma quoted in a file delimited by commas is refused", () => {
	// Act
	const column = seriesOf('p_max_pu\n"0,5"\n"0,25"\n');

	// Assert
	expect(column).toEqual({ problem: "Rows 2 and 3 hold no number." });
});

test("an empty cell after the value, as a spreadsheet can save, is not a second column", () => {
	// Act
	const column = seriesOf("p_max_pu,\n0.1,\n0.2,\n");

	// Assert
	expect(column).toEqual({
		columns: 1,
		values: [0.1, 0.2],
		rows: [2, 3],
		header: { text: "p_max_pu", name: "p_max_pu", unit: undefined },
	});
});

test("a file with a second column is read as timestep and value pairs, its header split", () => {
	// Act
	const read = seriesOf(
		"timestep,p_max_pu [per unit]\n 2030-01-01T01:00 ,0.5\n2030-01-01T00:00,NaN\n",
	);

	// Assert
	expect(read).toEqual({
		columns: 2,
		delimiter: ",",
		pairs: [
			{ label: "2030-01-01T01:00", value: 0.5, row: 2 },
			{ label: "2030-01-01T00:00", value: "NaN", row: 3 },
		],
		header: {
			text: "p_max_pu [per unit]",
			name: "p_max_pu",
			unit: "per unit",
		},
	});
});

test("a two-column file with no header starts with a pair", () => {
	// Act
	const read = seriesOf("winter peak;1.5\nsummer night;2\n");

	// Assert
	expect(read).toEqual({
		columns: 2,
		delimiter: ";",
		pairs: [
			{ label: "winter peak", value: 1.5, row: 1 },
			{ label: "summer night", value: 2, row: 2 },
		],
		header: undefined,
	});
});

test("a timestep whose value is left blank, as in a part-filled template, is a gap rather than a refusal", () => {
	// Act
	const read = seriesOf(
		"timestep,p_max_pu [per unit]\n2030-01-01T00:00,1\n2030-01-01T01:00,\n2030-01-01T02:00,3\n",
	);

	// Assert
	expect(read).toMatchObject({
		columns: 2,
		delimiter: ",",
		pairs: [
			{ label: "2030-01-01T00:00", value: 1, row: 2 },
			{ label: "2030-01-01T02:00", value: 3, row: 4 },
		],
	});
});

test("a value with no timestep is refused by row", () => {
	// Act
	const read = seriesOf("timestep,p\n2030-01-01T00:00,1\n,2\n");

	// Assert
	expect(read).toEqual({ problem: "Row 3 has a value but no timestep." });
});

test("a value that is not a number is refused by row in a two-column file too", () => {
	// Act
	const read = seriesOf(
		"timestep,p\n2030-01-01T00:00,1\n2030-01-01T01:00,n/a\n",
	);

	// Assert
	expect(read).toEqual({ problem: "Row 3 holds no number." });
});

test("a template with no value filled holds no values", () => {
	// Act
	const read = seriesOf("timestep,p\n2030-01-01T00:00,\n2030-01-01T01:00,\n");

	// Assert
	expect(read).toEqual({ problem: "The file holds no values." });
});

test("a wide file delimited by semicolons reads decimal commas", () => {
	// Act
	const read = readWideCsv(
		"timestep;wind_north;solar_south\n2030-01-01T00:00;0,5;1,25\n",
	);

	// Assert
	expect(read).toEqual({
		delimiter: ";",
		timesteps: [{ label: "2030-01-01T00:00", row: 2 }],
		columns: [
			{
				header: { text: "wind_north", name: "wind_north", unit: undefined },
				values: new Map([[2, 0.5]]),
			},
			{
				header: { text: "solar_south", name: "solar_south", unit: undefined },
				values: new Map([[2, 1.25]]),
			},
		],
	});
});

test("a wide file is read a column per component, each value keyed by its file row and a blank cell left out", () => {
	// Act
	const read = readWideCsv(
		"timestep,wind_north [per unit],solar_south\n2030-01-01T00:00,0.5,\n 2030-01-01T01:00 ,NaN,0.25\n",
	);

	// Assert
	expect(read).toEqual({
		delimiter: ",",
		timesteps: [
			{ label: "2030-01-01T00:00", row: 2 },
			{ label: "2030-01-01T01:00", row: 3 },
		],
		columns: [
			{
				header: {
					text: "wind_north [per unit]",
					name: "wind_north",
					unit: "per unit",
				},
				values: new Map<number, ExtendedFloat>([
					[2, 0.5],
					[3, "NaN"],
				]),
			},
			{
				header: { text: "solar_south", name: "solar_south", unit: undefined },
				values: new Map([[3, 0.25]]),
			},
		],
	});
});

test("a wide column left wholly blank is kept, holding no values", () => {
	// Act
	const read = readWideCsv("timestep,a,b\n2030-01-01T00:00,1,\n");

	// Assert
	expect(read).toMatchObject({
		columns: [
			{ header: { name: "a" } },
			{ header: { name: "b" }, values: new Map() },
		],
	});
});

test.each([
	[
		"a first row holding a value",
		"2030-01-01T00:00,1\n2030-01-01T01:00,2\n",
		"The first row names a component above each column; column 2 has none.",
	],
	[
		"a value column with no name",
		"timestep,a,\n2030-01-01T00:00,1,2\n",
		"The first row names a component above each column; column 3 has none.",
	],
	[
		"a component named twice",
		"timestep,a,b,a\n2030-01-01T00:00,1,2,3\n",
		"a heads columns 2 and 4. Each component takes one column.",
	],
	[
		"a value that is not a number",
		"timestep,a,b\n2030-01-01T00:00,1,2\n2030-01-01T01:00,1,n/a\n",
		"b: Row 3 holds no number.",
	],
	[
		"values with no timestep",
		"timestep,a,b\n2030-01-01T00:00,1,2\n,1,\n",
		"Row 3 has a value but no timestep.",
	],
	[
		"a timestep column alone",
		"timestep\n2030-01-01T00:00\n",
		"The file has no component columns. Put each component's values in a column after the timestep.",
	],
	[
		"no value anywhere",
		"timestep,a,b\n2030-01-01T00:00,,\n",
		"The file holds no values.",
	],
])("a wide file with %s is refused", (_, text, problem) => {
	// Act
	const read = readWideCsv(text);

	// Assert
	expect(read).toEqual({ problem });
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
	["a signed decimal comma", "a;+1,5\n", ["a", "+1,5"]],
	[
		"a decimal comma with an exponent",
		"2030-01-01T00:00;1,5E+03\n",
		["2030-01-01T00:00", "1,5E+03"],
	],
	[
		"commas in its text cells",
		"Jan, week 1;5\nFeb, week 2;6\n",
		["Jan, week 1", "5"],
	],
])(
	"a two-column file delimited by semicolons with %s is read on semicolons",
	(_, text, first) => {
		// Act
		const read = parseCsv(text);

		// Assert
		expect(read).toMatchObject({ delimiter: ";" });
		expect("rows" in read && read.rows[0]?.cells).toEqual(first);
	},
);

test.each([
	[
		"a trailing semicolon",
		"Jan, week 1;\nFeb, week 2;\n",
		["Jan, week 1", "Feb, week 2"],
	],
	[
		"a second column of text",
		"Jan, week 1;winter\nFeb, week 2;spring\n",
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

test("labels and values written to a series file read back as they were", () => {
	// Arrange
	const values = FORMULA_LABELS.map((_, index) => index - 3);
	const table = parseCsv(writeSeriesCsv("=cmd [MW]", FORMULA_LABELS, values));
	if ("problem" in table) {
		throw new Error(table.problem);
	}

	// Act
	const read = readSeriesCsv(table, { labels: 0, values: 1 });

	// Assert
	expect(read).toMatchObject({
		columns: 2,
		header: { text: "=cmd [MW]", name: "=cmd", unit: "MW" },
	});
	expect("pairs" in read && read.pairs).toEqual(
		FORMULA_LABELS.map((label, index) => ({
			label,
			row: index + 2,
			value: values[index],
		})),
	);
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

test("component names and labels written to a wide file read back as they were", () => {
	// Arrange
	const names = ["=HYPERLINK(1)", "-wind", "solar"];
	const text = writeWideCsv(names, FORMULA_LABELS, [
		FORMULA_LABELS.map((_, index) => index),
		FORMULA_LABELS.map((_, index) => -index),
		FORMULA_LABELS.map(() => 1),
	]);

	// Act
	const read = readWideCsv(text);

	// Assert
	if ("problem" in read) {
		throw new Error(read.problem);
	}
	expect(read.columns.map(({ header }) => header.name)).toEqual(names);
	expect(read.timesteps.map(({ label }) => label)).toEqual(FORMULA_LABELS);
});
