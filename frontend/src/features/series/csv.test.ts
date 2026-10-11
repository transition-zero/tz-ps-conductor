import { expect, test } from "vitest";
import { parseCsv, readLabels } from "./csv";

test("a one-column file is read a label a row, its timestep header skipped in any case", () => {
	// Act
	const read = readLabels("TimeStep\nwinter peak\nsummer night\n");

	// Assert
	expect(read).toEqual({
		labels: ["winter peak", "summer night"],
		header: "TimeStep",
	});
});

test("a first row that is not a date above rows that are is a header", () => {
	// Act
	const read = readLabels("snapshot\n2030-01-01 00:00:00\n2030-01-01 01:00:00");

	// Assert
	expect(read).toEqual({
		labels: ["2030-01-01 00:00:00", "2030-01-01 01:00:00"],
		header: "snapshot",
	});
});

test("labels that are not dates are kept from the first row when it is not timestep", () => {
	// Act
	const read = readLabels("winter peak\nsummer night\nspring day");

	// Assert
	expect(read).toEqual({
		labels: ["winter peak", "summer night", "spring day"],
		header: undefined,
	});
});

test("a byte order mark, CRLF line ends and spaces around a label are dropped", () => {
	// Act
	const read = readLabels(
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
	const read = readLabels('"week 1, Monday"\n"week 1, Tuesday"');

	// Assert
	expect(read).toEqual({
		labels: ["week 1, Monday", "week 1, Tuesday"],
		header: undefined,
	});
});

test("a repeated label is refused, naming both rows", () => {
	// Act
	const read = readLabels(
		"timestep\n2030-01-01T00:00\n2030-01-01T01:00\n2030-01-01T00:00",
	);

	// Assert
	expect(read).toEqual({
		problem: "Row 4 repeats 2030-01-01T00:00 from row 2.",
	});
});

test("an empty label is refused, naming its row", () => {
	// Act
	const read = readLabels("timestep\n2030-01-01T00:00\n\n2030-01-01T02:00\n");

	// Assert
	expect(read).toEqual({ problem: "Row 3 has no label." });
});

test("a row of two columns is refused", () => {
	// Act
	const read = readLabels("timestep\n2030-01-01T00:00,1\n");

	// Assert
	expect(read).toEqual({
		problem: "Row 2 has 2 columns; the file must have one.",
	});
});

test("an empty cell after the label, as a spreadsheet can save, is not a second column", () => {
	// Act
	const read = readLabels("timestep,\nwinter peak,\nsummer night,\n");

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
	const read = readLabels(text);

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
	});
});

test("an unterminated quote is refused, naming its row", () => {
	// Act
	const read = readLabels('timestep\n2030-01-01T00:00\n"2030-01-01T01:00\n');

	// Assert
	expect(read).toEqual({ problem: "Row 3: Quoted field unterminated." });
});
