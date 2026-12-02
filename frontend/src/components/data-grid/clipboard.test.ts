import { expect, test } from "vitest";
import { fromTsv, toTsv } from "@/components/data-grid/clipboard";

test("TSV quotes a cell holding a tab or a line break, or opening on a quote, and leaves a quote inside a cell, as a spreadsheet reads it", () => {
	// Arrange
	const rows = [
		["plain", "a\tb", "two\nlines", 'x in ("gas")', '"lead', "cr\r"],
		["", "1", "2", "3", "4", "5"],
	];

	// Act
	const tsv = toTsv(rows);

	// Assert
	expect(tsv).toBe(
		'plain\t"a\tb"\t"two\nlines"\tx in ("gas")\t"""lead"\t"cr\r"\n\t1\t2\t3\t4\t5',
	);
	expect(fromTsv(tsv)).toEqual(rows);
});

test("TSV reads back what it writes, and a spreadsheet's closing line break is not a row", () => {
	// Arrange
	const rows = [
		["plain", "a\tb", "two\r\nlines", 'he said "hi"', ""],
		["1", 'mid"quote'],
	];

	// Act
	const read = fromTsv(`${toTsv(rows).replaceAll("\n1", "\r\n1")}\r\n`);

	// Assert
	expect(read).toEqual(rows);
});

test("TSV of nothing is no rows", () => {
	// Act
	const read = fromTsv("");

	// Assert
	expect(read).toEqual([]);
});

test("TSV of one quoted empty cell is one empty cell", () => {
	// Act
	const read = fromTsv('""');

	// Assert
	expect(read).toEqual([[""]]);
});

test("TSV ends a last row of one empty cell with a line break, so it reads back as a row", () => {
	// Arrange
	const rows = [[""]];

	// Act
	const tsv = toTsv(rows);

	// Assert
	expect(tsv).toBe("\n");
	expect(fromTsv(tsv)).toEqual(rows);
	expect(fromTsv(toTsv([["1"], [""]]))).toEqual([["1"], [""]]);
});
