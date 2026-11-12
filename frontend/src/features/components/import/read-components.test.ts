import { describe, expect, test } from "vitest";
import { type ComponentFile, readComponents } from "./read-components";

function read(text: string): ComponentFile {
	const file = readComponents(text);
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
		expect(file).toMatchObject({ delimiter: ";" });
		expect(cellsOf(file)[1]).toEqual({
			row: 3,
			cells: { name: "B2", carrier: "DC", country: "ES" },
		});
	});

	test("refuses a CSV with no row under its header", () => {
		// Act
		const file = readComponents("name,p_nom\n");

		// Assert
		expect(file).toEqual({ problem: "The file holds no components." });
	});

	test("refuses a CSV that heads two columns alike", () => {
		// Act
		const file = readComponents("name,p_nom,p_nom\nG1,1,2");

		// Assert
		expect(file).toEqual({
			problem: "Columns 2 and 3 are both headed p_nom.",
		});
	});

	test("refuses a CSV column that holds values under no header", () => {
		// Act
		const file = readComponents("name,,p_nom\nG1,x,2");

		// Assert
		expect(file).toEqual({ problem: "Column 2 has values but no header." });
	});

	test("refuses a CSV row that holds values past the last header", () => {
		// Act
		const file = readComponents("name,p_nom\nG1,1,5\n");

		// Assert
		expect(file).toEqual({ problem: "Column 3 has values but no header." });
	});
});
