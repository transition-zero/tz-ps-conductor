import { expect, test } from "vitest";
import { toTsv } from "./clipboard";

test("TSV quotes a cell holding a tab, a line break or a quote, as a spreadsheet reads it", () => {
	// Arrange
	const rows = [
		["plain", "a\tb", "two\nlines", 'he said "hi"', "cr\r"],
		["", "1", "2", "3", "4"],
	];

	// Act
	const tsv = toTsv(rows);

	// Assert
	expect(tsv).toBe(
		'plain\t"a\tb"\t"two\nlines"\t"he said ""hi"""\t"cr\r"\n\t1\t2\t3\t4',
	);
});
