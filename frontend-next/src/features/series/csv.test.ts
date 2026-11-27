import { readFileSync } from "node:fs";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { expect, test } from "vitest";
import { parseCsv, readLabels } from "@/lib/csv";
import {
	readSeriesHeader,
	readValueColumn,
	seriesHeader,
	writeSeriesCsv,
	writeWideCsv,
} from "./csv";
import { tableHeaders } from "./fit";

interface WideSeriesFixture {
	unit: string;
	timesteps: string[];
	components: string[];
	series: Record<string, ExtendedFloat[]>;
	csv: string;
}

// The backend checks its series CSV against the same file. Vitest runs from
// frontend-next/, and Vite serves nothing outside it.
const WIDE_SERIES: WideSeriesFixture = JSON.parse(
	readFileSync("../contracts/fixtures/wide-series.json", "utf8"),
);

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
		problem: "Rows 3, 4, 6, 7 and 8, and 2 more, hold no number.",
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
	// Act
	const text = writeWideCsv(
		WIDE_SERIES.components.map((name) => seriesHeader(name, WIDE_SERIES.unit)),
		WIDE_SERIES.timesteps,
		WIDE_SERIES.components.map((name) => WIDE_SERIES.series[name]),
	);

	// Assert
	expect(text).toBe(WIDE_SERIES.csv);
});

test("in skip mode a header below leading blank cells is still the header", () => {
	// Arrange
	const read = parseCsv("\np_set [MW]\n1");
	if ("problem" in read) throw new Error(read.problem);

	// Act
	const column = readValueColumn(read.rows, 0, read.delimiter, "skip");

	// Assert
	expect(column).toEqual({
		values: [1],
		rows: [3],
		header: { text: "p_set [MW]", name: "p_set", unit: "MW" },
	});
});

test("names and labels holding another delimiter read back from a wide file as they were", () => {
	// Arrange
	const labels = ["winter|A|peak", "summer|B|peak"];
	const table = parseCsv(writeWideCsv(["wind|east|MW"], labels, [[1, 2]]));
	if ("problem" in table) throw new Error(table.problem);

	// Act
	const headers = tableHeaders(table);
	const read = readLabels(table, 0);
	const values = readValueColumn(table.rows, 1, table.delimiter);

	// Assert
	expect(headers?.slice(1)).toEqual(["wind|east|MW"]);
	expect(read).toMatchObject({ labels });
	expect(values).toMatchObject({ values: [1, 2] });
});

test("a header and labels holding a pipe read back from a series file as they were", () => {
	// Arrange
	const labels = ["winter|A|peak", "summer|B|peak"];
	const table = parseCsv(writeSeriesCsv("wind|east|MW", labels, [1, 2]));
	if ("problem" in table) throw new Error(table.problem);

	// Act
	const read = readLabels(table, 0);
	const column = readValueColumn(table.rows, 1, table.delimiter);

	// Assert
	expect(read).toMatchObject({ labels });
	expect(column).toMatchObject({
		values: [1, 2],
		header: { name: "wind|east|MW", unit: undefined },
	});
});
