import { describe, expect, test } from "vitest";
import { type ComponentFile, readComponents } from "./read-components";

function read(text: string, format: "csv" | "json" = "csv"): ComponentFile {
	const file = readComponents(text, format);
	if ("problem" in file) {
		throw new Error(file.problem);
	}
	return file;
}

const cellsOf = (file: ComponentFile) =>
	file.rows.map(({ row, cells }) => ({
		row,
		cells: Object.fromEntries(cells),
	}));

describe("readComponents", () => {
	test("reads a CSV's header and each row under it, by file row", () => {
		// Act
		const file = read("name,p_nom\nG1,10\n\nG2,20\n");

		// Assert
		expect(file.headers).toEqual(["name", "p_nom"]);
		expect(cellsOf(file)).toEqual([
			{ row: 2, cells: { name: "G1", p_nom: "10" } },
			{ row: 4, cells: { name: "G2", p_nom: "20" } },
		]);
	});

	test("strips a byte-order mark from a CSV", () => {
		// Act
		const file = read("\uFEFFname,p_nom\nG1,10");

		// Assert
		expect(file.headers).toEqual(["name", "p_nom"]);
	});

	test("reads a ; file whose cells are all text", () => {
		// Act
		const file = read("name;carrier;country\nB1;AC;PT\nB2;DC;ES");

		// Assert
		expect(file).toMatchObject({ format: "csv", delimiter: ";" });
		expect(cellsOf(file)[1]).toEqual({
			row: 3,
			cells: { name: "B2", carrier: "DC", country: "ES" },
		});
	});

	test("refuses a CSV with no row under its header", () => {
		// Act
		const file = readComponents("name,p_nom\n", "csv");

		// Assert
		expect(file).toEqual({ problem: "The file holds no components." });
	});

	test("refuses a CSV that heads two columns alike", () => {
		// Act
		const file = readComponents("name,p_nom,p_nom\nG1,1,2", "csv");

		// Assert
		expect(file).toEqual({
			problem: "Columns 2 and 3 are both headed p_nom.",
		});
	});

	test("refuses a CSV column that holds values under no header", () => {
		// Act
		const file = readComponents("name,,p_nom\nG1,x,2", "csv");

		// Assert
		expect(file).toEqual({ problem: "Column 2 has values but no header." });
	});

	test("refuses a CSV row that holds values past the last header", () => {
		// Act
		const file = readComponents("name,p_nom\nG1,1,5\n", "csv");

		// Assert
		expect(file).toEqual({ problem: "Column 3 has values but no header." });
	});

	test("reads a JSON array after a byte-order mark, numbering each object from 1", () => {
		// Act
		const file = read(
			'\uFEFF[{"name": "G1", "p_nom": 10}, {"name": "G2", "carrier": null}]',
			"json",
		);

		// Assert
		expect(file.headers).toEqual(["name", "p_nom", "carrier"]);
		expect(cellsOf(file)).toEqual([
			{ row: 1, cells: { name: "G1", p_nom: 10 } },
			{ row: 2, cells: { name: "G2", carrier: null } },
		]);
	});

	test("reads JSON lines, numbering each object by its line", () => {
		// Act
		const file = read('{"name": "G1"}\n\n{"name": "G2", "p_nom": 5}\n', "json");

		// Assert
		expect(cellsOf(file)).toEqual([
			{ row: 1, cells: { name: "G1" } },
			{ row: 3, cells: { name: "G2", p_nom: 5 } },
		]);
	});

	test("refuses a JSON line that does not parse, naming its line", () => {
		// Act
		const file = readComponents('{"name": "G1"}\n{"name": ', "json");

		// Assert
		expect(file).toEqual({ problem: "Line 2 is not valid JSON." });
	});

	test("refuses a JSON array that holds something other than objects", () => {
		// Act
		const file = readComponents('[{"name": "G1"}, ["G2"]]', "json");

		// Assert
		expect(file).toEqual({ problem: "Item 2 is not an object." });
	});

	test("refuses JSON with no components", () => {
		// Act
		const file = readComponents("[]", "json");

		// Assert
		expect(file).toEqual({ problem: "The file holds no components." });
	});
});
