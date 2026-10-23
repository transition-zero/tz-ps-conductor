import { describe, expect, test } from "vitest";
import {
	type ComponentFile,
	expandColumnar,
	readComponents,
} from "./read-components";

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

	test("points at the whole object when a pretty-printed object does not parse", () => {
		// Act
		const file = readComponents(
			'{\n  "name": ["G1", "G2"],\n  "p_nom": [1, 2],\n}',
			"json",
		);

		// Assert
		expect(file).toEqual({
			problem:
				"Line 1 is not valid JSON. If the file is one object over several lines, check the whole object.",
		});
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

const labelled = (file: ComponentFile) =>
	file.rows.map(({ label, cells }) => ({
		label,
		cells: Object.fromEntries(cells),
	}));

describe("readComponents: columnar JSON", () => {
	test("reads a pretty-printed columnar object as a row per name, a list giving each name its own value and any other value shared", () => {
		// Arrange
		const text = JSON.stringify(
			{
				name: ["G1", "G2", "G3"],
				bus: "north",
				carrier: ["gas", "gas", "coal"],
				p_nom: [100, 250, 400],
				marginal_cost: 35,
			},
			null,
			2,
		);

		// Act
		const file = read(text, "json");

		// Assert
		expect(file.headers).toEqual([
			"name",
			"bus",
			"carrier",
			"p_nom",
			"marginal_cost",
		]);
		expect(labelled(file)).toEqual([
			{
				label: "1.1",
				cells: {
					name: "G1",
					bus: "north",
					carrier: "gas",
					p_nom: 100,
					marginal_cost: 35,
				},
			},
			{
				label: "1.2",
				cells: {
					name: "G2",
					bus: "north",
					carrier: "gas",
					p_nom: 250,
					marginal_cost: 35,
				},
			},
			{
				label: "1.3",
				cells: {
					name: "G3",
					bus: "north",
					carrier: "coal",
					p_nom: 400,
					marginal_cost: 35,
				},
			},
		]);
	});

	test("takes one level of list away, so a list for each name and an object stay whole", () => {
		// Act
		const file = read(
			JSON.stringify({
				name: ["G1", "G2"],
				p_max_pu: [
					[0.1, 0.2],
					[0.3, 0.4],
				],
				efficiency: { "0": 0.3, "1": 0.5 },
			}),
			"json",
		);

		// Assert
		expect(labelled(file).map(({ cells }) => cells)).toEqual([
			{
				name: "G1",
				p_max_pu: [0.1, 0.2],
				efficiency: { "0": 0.3, "1": 0.5 },
			},
			{
				name: "G2",
				p_max_pu: [0.3, 0.4],
				efficiency: { "0": 0.3, "1": 0.5 },
			},
		]);
	});

	test("refuses the file when a list's length differs from name's, naming the item and the key", () => {
		// Act
		const file = readComponents(
			'[{"name": "G0"}, {"name": ["G1", "G2", "G3"], "p_nom": [1, 2]}]',
			"json",
		);

		// Assert
		expect(file).toEqual({
			problem: "Item 2: p_nom lists 2 values for 3 names.",
		});
	});

	test("refuses JSON lines whose list's length differs from name's, naming the line", () => {
		// Act
		const file = readComponents(
			'{"name": "G0"}\n{"name": ["G1", "G2"], "carrier": ["gas"]}\n',
			"json",
		);

		// Assert
		expect(file).toEqual({
			problem: "Line 2: carrier lists 1 value for 2 names.",
		});
	});

	test("refuses an empty name list", () => {
		// Act
		const file = readComponents('{"name": [], "p_nom": 5}', "json");

		// Assert
		expect(file).toEqual({ problem: "Item 1: name lists no names." });
	});

	test("reads an array of columnar objects beside row objects, labelling each name by item", () => {
		// Act
		const file = read(
			JSON.stringify([
				{ name: ["G1", "G2"], p_nom: [1, 2] },
				{ name: "G3", p_nom: 3 },
				{ name: ["G4"], p_nom: 4 },
			]),
			"json",
		);

		// Assert
		expect(labelled(file)).toEqual([
			{ label: "1.1", cells: { name: "G1", p_nom: 1 } },
			{ label: "1.2", cells: { name: "G2", p_nom: 2 } },
			{ label: "2", cells: { name: "G3", p_nom: 3 } },
			{ label: "3.1", cells: { name: "G4", p_nom: 4 } },
		]);
	});

	test("reads JSON lines of columnar objects beside row objects, labelling each name by line", () => {
		// Act
		const file = read(
			'{"name": ["G1", "G2"], "bus": "B1"}\n\n{"name": "G3"}\n{"name": ["G4", "G5"], "p_nom": [4, 5]}\n',
			"json",
		);

		// Assert
		expect(labelled(file)).toEqual([
			{ label: "1.1", cells: { name: "G1", bus: "B1" } },
			{ label: "1.2", cells: { name: "G2", bus: "B1" } },
			{ label: "3", cells: { name: "G3" } },
			{ label: "4.1", cells: { name: "G4", p_nom: 4 } },
			{ label: "4.2", cells: { name: "G5", p_nom: 5 } },
		]);
	});
});

describe("expandColumnar", () => {
	test("gives a record per name, sharing a value that is not a list", () => {
		// Act
		const records = expandColumnar({
			name: ["G1", "G2"],
			bus: "north",
			p_nom: [100, 250],
		});

		// Assert
		expect(records).toEqual([
			{ name: "G1", bus: "north", p_nom: 100 },
			{ name: "G2", bus: "north", p_nom: 250 },
		]);
	});
});
