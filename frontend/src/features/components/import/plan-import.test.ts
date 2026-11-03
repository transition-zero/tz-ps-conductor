import { describe, expect, test } from "vitest";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import {
	component,
	componentTypeDescription,
	field,
	fieldReference,
	portFamily,
} from "#/test/fixtures";
import {
	componentBody,
	createComponent,
	type Draft,
	deleteComponent,
	emptyDraft,
	overlayRows,
	renameComponent,
} from "../draft/draft";
import { NO_SERIES, type TypeSeries } from "../grid/grid-fields";
import {
	type ExistingChoice,
	type ImportPlan,
	type PlannedRow,
	planImport,
	type ReferenceNames,
} from "./plan-import";
import { readComponents } from "./read-components";

const GENERATORS = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", {
			display_name: "Bus",
			value_type: "string",
			required: true,
			references: fieldReference("Bus"),
			default_rank: 1,
		}),
		field("p_nom", {
			display_name: "Nominal power",
			unit: "MW",
			default: 0,
			default_rank: 2,
		}),
		field("carrier", { value_type: "string", default: "" }),
		field("marginal_cost", { display_name: "Marginal cost", default: 0 }),
		field("p_max_pu", { default: 1, series_support: "optional" }),
		field("efficiency", {
			default: 1,
			curve: { x: "p_pu", scaled_by: "p_nom", one_sign: true },
		}),
		field("committable", { value_type: "bool", default: false }),
		field("min_up_time", { value_type: "int", default: 0 }),
		field("e_sum_max", { default: "Infinity" }),
		field("p_nom_opt", { is_output: true, default: 0 }),
	],
});

const LINKS = componentTypeDescription("Link", "links", {
	fields: [
		field("bus0", { value_type: "string", required: true }),
		field("bus1", {
			display_name: "Bus 1",
			value_type: "string",
			required: true,
		}),
		field("efficiency", { default: 1 }),
	],
	port_families: [
		portFamily("bus", "bus1", { references: fieldReference("Bus") }),
	],
});

const G1 = component("Generator", "G1", { bus: "B1", p_nom: 10 });
const G2 = component("Generator", "G2", { bus: "B1", p_nom: 20 });

const NOWHERE: ReferenceNames = { components: new Map(), standard: new Map() };

interface Arrange {
	saved?: ComponentBody[];
	draft?: Draft;
	series?: TypeSeries;
	choice?: ExistingChoice;
	format?: "csv" | "json";
	description?: ComponentTypeDescription;
	timesteps?: number;
	references?: ReferenceNames;
}

function plan(
	text: string,
	{
		saved = [],
		draft,
		series = NO_SERIES,
		choice = "update",
		format = "csv",
		description = GENERATORS,
		timesteps = 3,
		references = NOWHERE,
	}: Arrange = {},
): ImportPlan {
	const file = readComponents(text, format);
	if ("problem" in file) {
		throw new Error(file.problem);
	}
	const rows = overlayRows(
		draft,
		description.url_token,
		description.component_type,
		saved,
	);
	const planned = planImport(
		file,
		{ description, rows, series, timesteps, references },
		choice,
	);
	if ("problem" in planned) {
		throw new Error(planned.problem);
	}
	return planned;
}

function rowNamed(planned: ImportPlan, name: string): PlannedRow {
	const row = planned.rows.find((candidate) => candidate.name === name);
	if (row === undefined) {
		throw new Error(`No planned row named ${name}`);
	}
	return row;
}

const states = (planned: ImportPlan) =>
	planned.rows.map(({ name, state }) => [name, state]);

describe("planImport: names (decision C)", () => {
	test("plans a name nobody holds as a new component with the file's values", () => {
		// Act
		const planned = plan("name,bus,p_nom\nG1,B1,10\nG2,B1,20\nG3,B2,30");

		// Assert
		expect(states(planned)).toEqual([
			["G1", "new"],
			["G2", "new"],
			["G3", "new"],
		]);
		expect(rowNamed(planned, "G3").values).toEqual({ bus: "B2", p_nom: 30 });
	});

	test("Update writes only the non-empty cells over a saved component", () => {
		// Act
		const planned = plan("name,p_nom,marginal_cost,carrier\nG1,15,,wind", {
			saved: [
				component("Generator", "G1", {
					bus: "B1",
					p_nom: 10,
					marginal_cost: 5,
				}),
			],
		});

		// Assert
		const row = rowNamed(planned, "G1");
		expect(row.state).toBe("changed");
		expect(row.target?.key).toBe("G1");
		expect(row.values).toEqual({ p_nom: 15, carrier: "wind" });
	});

	test("Update plans a row whose values the component holds as unchanged", () => {
		// Act
		const planned = plan("name,bus,p_nom\nG1,B1,10", { saved: [G1] });

		// Assert
		expect(rowNamed(planned, "G1")).toMatchObject({
			state: "unchanged",
			values: {},
		});
	});

	test("Skip leaves a component that exists as it is", () => {
		// Act
		const planned = plan("name,bus,p_nom\nG1,B1,99\nG3,B1,5", {
			saved: [G1],
			choice: "skip",
		});

		// Assert
		expect(states(planned)).toEqual([
			["G1", "skipped"],
			["G3", "new"],
		]);
		expect(rowNamed(planned, "G1").values).toEqual({});
	});

	test("Rename imports a name that exists as a new component under the next free name", () => {
		// Act
		const planned = plan("name,bus,p_nom\nG1,B9,99\nG1 2,B1,1", {
			saved: [G1],
			choice: "rename",
		});

		// Assert
		expect(
			planned.rows.map(({ row, name, state }) => [row, name, state]),
		).toEqual([
			[2, "G1 3", "new"],
			[3, "G1 2", "new"],
		]);
		expect(rowNamed(planned, "G1 3")).toMatchObject({
			fileName: "G1",
			target: undefined,
			values: { bus: "B9", p_nom: 99 },
		});
	});

	test("refuses every row that shares a name, naming the rows", () => {
		// Act
		const planned = plan("name,bus,p_nom\nG1,B1,1\nG2,B1,2\nG1,B1,3\nG1,B1,4", {
			saved: [G1],
		});

		// Assert
		const refused = planned.rows.filter(({ state }) => state === "refused");
		expect(refused.map(({ row }) => row)).toEqual([2, 4, 5]);
		expect(refused[0]?.problems).toEqual([
			"Rows 2, 4 and 5 share the name G1.",
		]);
	});

	test("names at most five of the rows that share a name", () => {
		// Act
		const planned = plan(
			`name,bus\n${Array.from({ length: 7 }, () => "G1,B1").join("\n")}`,
		);

		// Assert
		expect(planned.rows[6]?.problems).toEqual([
			"Rows 2, 3, 4, 5, 6 and 2 more share the name G1.",
		]);
	});

	test("refuses a name the draft deletes", () => {
		// Arrange
		const draft = deleteComponent(
			emptyDraft("v-1"),
			{ type: "generators", name: "G1" },
			{ cascade: false, referrers: [] },
			[],
		);

		// Act
		const planned = plan("name,p_nom\nG1,15", { saved: [G1], draft });

		// Assert
		expect(rowNamed(planned, "G1")).toMatchObject({
			state: "refused",
			problems: ["G1 is deleted in your draft."],
		});
	});

	test("merges a row into the component the draft creates", () => {
		// Arrange
		const draft = createComponent(emptyDraft("v-1"), "generators", {
			name: "G5",
			bus: "B1",
			p_nom: 1,
		});

		// Act
		const planned = plan("name,p_nom,carrier\nG5,2,", { draft });

		// Assert
		const row = rowNamed(planned, "G5");
		expect(row.state).toBe("changed");
		expect(row.target?.status).toBe("created");
		expect(row.values).toEqual({ p_nom: 2 });
	});

	test("refuses a name a draft rename gave up, and Rename takes the next free one", () => {
		// Arrange
		const draft = renameComponent(
			emptyDraft("v-1"),
			{ type: "generators", name: "G1" },
			"G9",
			G1,
			[],
		);

		// Act
		const updated = plan("name,bus,p_nom\nG1,B1,15", { saved: [G1], draft });
		const renamed = plan("name,bus,p_nom\nG1,B1,15", {
			saved: [G1],
			draft,
			choice: "rename",
		});

		// Assert
		expect(rowNamed(updated, "G1")).toMatchObject({
			state: "refused",
			problems: ["Your draft renames G1 to G9."],
		});
		expect(states(renamed)).toEqual([["G1 2", "new"]]);
	});

	test("trims a name with a warning, and compares it exactly, case included", () => {
		// Act
		const planned = plan("name,bus\n  g1 ,B1", { saved: [G1] });

		// Assert
		expect(rowNamed(planned, "g1")).toMatchObject({
			state: "new",
			warnings: ['The name "  g1 " is saved as "g1".'],
		});
	});

	test.each([
		["", "A name is required."],
		[".", "A component cannot be named .."],
	])("refuses the name %j", (name, problem) => {
		// Act
		const planned = plan(`name,bus\n${name},B1`);

		// Assert
		expect(planned.rows[0]).toMatchObject({
			state: "refused",
			problems: [problem],
		});
	});

	test("refuses a new component that leaves a required field out", () => {
		// Act
		const planned = plan("name,p_nom\nG3,5");

		// Assert
		expect(rowNamed(planned, "G3")).toMatchObject({
			state: "refused",
			problems: ["Bus is required."],
		});
	});
});

describe("planImport: columns (decision E)", () => {
	test("matches the attribute name, the display name and name [unit]", () => {
		// Act
		const planned = plan(
			"Name,bus,Marginal cost,p_nom [MW]\nG3,B1,4,7\nG4,B1,5,8",
		);

		// Assert
		expect(rowNamed(planned, "G3").values).toEqual({
			bus: "B1",
			marginal_cost: 4,
			p_nom: 7,
		});
	});

	test("ignores a name [unit] column whose unit is not its field's, with a warning", () => {
		// Act
		const planned = plan("name,bus,p_nom [kW]\nG3,B1,7000");

		// Assert
		expect(planned.warnings).toEqual([
			"p_nom [kW] names a unit other than its field's and is ignored.",
		]);
		expect(rowNamed(planned, "G3").values).toEqual({ bus: "B1" });
	});

	test("matches a port-family member by the family's pattern", () => {
		// Act
		const planned = plan("name,bus0,bus1,bus2\nL1,B1,B2,B3", {
			description: LINKS,
		});

		// Assert
		expect(rowNamed(planned, "L1").values).toEqual({
			bus0: "B1",
			bus1: "B2",
			bus2: "B3",
		});
	});

	test("matches a port-family member by the display name the export gives it", () => {
		// Act
		const planned = plan("Name,bus0,Bus 1,Bus 2\nL1,B1,B2,B4", {
			description: LINKS,
			saved: [component("Link", "L1", { bus0: "B1", bus1: "B2", bus2: "B3" })],
		});

		// Assert
		expect(rowNamed(planned, "L1").values).toEqual({ bus2: "B4" });
	});

	test("ignores the columns no field matches, with a warning naming them", () => {
		// Act
		const planned = plan("name,bus,notes,colour\nG3,B1,x,red");

		// Assert
		expect(planned.warnings).toEqual([
			"notes and colour match no field and are ignored.",
		]);
		expect(rowNamed(planned, "G3").values).toEqual({ bus: "B1" });
	});

	test("ignores an output column, with a warning", () => {
		// Act
		const planned = plan("name,bus,p_nom_opt\nG3,B1,40");

		// Assert
		expect(planned.warnings).toEqual([
			"p_nom_opt is an output and is ignored.",
		]);
		expect(rowNamed(planned, "G3").values).toEqual({ bus: "B1" });
	});

	test("ignores unmapped, with a warning", () => {
		// Act
		const planned = plan(
			'[{"name": "G3", "bus": "B1", "unmapped": {"a": 1}}]',
			{
				format: "json",
			},
		);

		// Assert
		expect(planned.warnings).toEqual([
			"unmapped cannot be written and is ignored.",
		]);
		expect(rowNamed(planned, "G3")).toMatchObject({
			state: "new",
			values: { bus: "B1" },
		});
	});

	test("refuses a row whose component_type names another type", () => {
		// Act
		const planned = plan(
			"name,component_type,bus\nG3,Generator,B1\nG4,Load,B1\nG5,,B1",
		);

		// Assert
		expect(states(planned)).toEqual([
			["G3", "new"],
			["G4", "refused"],
			["G5", "new"],
		]);
		expect(rowNamed(planned, "G4").problems).toEqual([
			"component_type is Load, not Generator.",
		]);
	});

	test("refuses a file with no name column", () => {
		// Act
		const file = readComponents("bus,p_nom\nB1,1", "csv");
		const planned =
			"problem" in file
				? file
				: planImport(
						file,
						{
							description: GENERATORS,
							rows: [],
							series: NO_SERIES,
							timesteps: 3,
							references: NOWHERE,
						},
						"update",
					);

		// Assert
		expect(planned).toEqual({ problem: "The file has no name column." });
	});

	test("refuses a file whose two columns name one field", () => {
		// Act
		const file = readComponents("name,p_nom,Nominal power\nG1,1,2", "csv");
		const planned =
			"problem" in file
				? file
				: planImport(
						file,
						{
							description: GENERATORS,
							rows: [],
							series: NO_SERIES,
							timesteps: 3,
							references: NOWHERE,
						},
						"update",
					);

		// Assert
		expect(planned).toEqual({
			problem: "p_nom and Nominal power both name p_nom.",
		});
	});
});

describe("planImport: values (decision F)", () => {
	test("refuses a cell that is not its field's type, naming the row and column", () => {
		// Act
		const planned = plan(
			"name,bus,p_nom,min_up_time,committable\nG3,B1,abc,1.5,maybe",
		);

		// Assert
		expect(rowNamed(planned, "G3")).toMatchObject({
			row: 2,
			state: "refused",
			problems: [
				"p_nom: Enter a number.",
				"min_up_time: Enter a whole number.",
				"committable: Enter true or false.",
			],
		});
	});

	test("reads a decimal comma in a ; file", () => {
		// Act
		const planned = plan("name;bus;p_nom\nG3;B1;1,5");

		// Assert
		expect(rowNamed(planned, "G3").values).toEqual({ bus: "B1", p_nom: 1.5 });
	});

	test.each([
		["yes", true],
		["NO", false],
		["1", true],
		["0", false],
		["TRUE", true],
		["false", false],
	])("reads the bool %s as a spreadsheet writes it", (cell, value) => {
		// Arrange
		const saved = [
			component("Generator", "G1", { bus: "B1", committable: !value }),
		];

		// Act
		const planned = plan(`name,committable\nG1,${cell}`, { saved });

		// Assert
		expect(rowNamed(planned, "G1").values.committable).toBe(value);
	});

	test("reads inf and nan where the field takes them, and refuses them elsewhere", () => {
		// Act
		const planned = plan("name,bus,e_sum_max,p_nom\nG3,B1,-inf,1\nG4,B1,1,nan");

		// Assert
		expect(rowNamed(planned, "G3").values.e_sum_max).toBe("-Infinity");
		expect(rowNamed(planned, "G4").problems).toEqual([
			"p_nom: Enter a number.",
		]);
	});

	test("an empty cell leaves the field, and a JSON null clears it", () => {
		// Arrange
		const saved = [
			component("Generator", "G1", { bus: "B1", p_nom: 10, carrier: "wind" }),
		];

		// Act
		const csv = plan("name,p_nom,carrier\nG1,,", { saved });
		const json = plan('{"name": "G1", "p_nom": null, "carrier": "solar"}', {
			saved,
			format: "json",
		});

		// Assert
		expect(rowNamed(csv, "G1").state).toBe("unchanged");
		expect(rowNamed(json, "G1").values).toEqual({
			p_nom: null,
			carrier: "solar",
		});
	});

	test("refuses a JSON null for a required field", () => {
		// Act
		const planned = plan('{"name": "G1", "bus": null}', {
			saved: [G1],
			format: "json",
		});

		// Assert
		expect(rowNamed(planned, "G1").problems).toEqual(["Bus is required."]);
	});

	test("refuses a JSON value that is not its field's type", () => {
		// Act
		const planned = plan(
			'{"name": "G3", "bus": "B1", "p_nom": "10", "committable": 1, "carrier": 5}',
			{ format: "json" },
		);

		// Assert
		expect(rowNamed(planned, "G3").problems).toEqual([
			"p_nom: Enter a number.",
			"committable: Enter true or false.",
			"carrier: Enter text.",
		]);
	});

	test("a cell equal to the default, where the component leaves the field unset, is unchanged", () => {
		// Act
		const planned = plan(
			"name,bus,p_nom,marginal_cost,committable,e_sum_max\nG1,B1,10,0,false,Infinity\nG3,B1,0,0,false,inf",
			{ saved: [G1] },
		);

		// Assert
		expect(rowNamed(planned, "G1").state).toBe("unchanged");
		expect(rowNamed(planned, "G3").values).toEqual({ bus: "B1" });
	});

	test("a new component keeps a required field's value equal to its default", () => {
		// Arrange
		const description = componentTypeDescription("Bus", "buses", {
			fields: [
				field("carrier", {
					value_type: "string",
					required: true,
					default: "AC",
				}),
			],
		});

		// Act
		const planned = plan("name,carrier\nB3,AC", { description });

		// Assert
		expect(rowNamed(planned, "B3")).toMatchObject({
			state: "new",
			values: { carrier: "AC" },
		});
	});

	test("a cell equal to the default over a value the component sets is a change", () => {
		// Act
		const planned = plan("name,p_nom\nG1,0", { saved: [G1] });

		// Assert
		expect(rowNamed(planned, "G1").values).toEqual({ p_nom: 0 });
	});

	test("strips one formula guard from a cell", () => {
		// Act
		const planned = plan(`name,bus,carrier\n'-G3,"'\nB1",'=wind`);

		// Assert
		expect(rowNamed(planned, "-G3").values).toEqual({
			bus: "\nB1",
			carrier: "=wind",
		});
	});
});

describe("planImport: series and curves (decision G)", () => {
	test("skips a cell where the component holds a series, with a warning", () => {
		// Act
		const planned = plan("name,p_max_pu\nG1,0.5\nG2,0.5", {
			saved: [G1, G2],
			series: { p_max_pu: { G1: 24 } },
		});

		// Assert
		expect(rowNamed(planned, "G1")).toMatchObject({
			state: "unchanged",
			values: {},
			warnings: ["p_max_pu holds a series; left as it is."],
		});
		expect(rowNamed(planned, "G2").values).toEqual({ p_max_pu: 0.5 });
	});

	test("skips the export's series and curve labels without a word", () => {
		// Act
		const planned = plan(
			'name,p_max_pu,marginal_cost\nG1,"series · 8,760",curve · 3 points',
			{ saved: [G1], series: { p_max_pu: { G1: 8760 } } },
		);

		// Assert
		expect(rowNamed(planned, "G1")).toMatchObject({
			state: "unchanged",
			warnings: [],
		});
		expect(planned.warnings).toEqual([]);
	});

	test("skips a series label as the chip shows it, with a capital", () => {
		// Act
		const planned = plan('name,p_max_pu\nG1,"Series · 8,760"', {
			saved: [G1],
			series: { p_max_pu: { G1: 8760 } },
		});

		// Assert
		expect(rowNamed(planned, "G1")).toMatchObject({
			state: "unchanged",
			warnings: [],
		});
		expect(planned.warnings).toEqual([]);
	});

	test("reads a JSON curve of two or more numeric points", () => {
		// Act
		const planned = plan(
			'{"name": "G1", "efficiency": {"0": 0.3, "0.5": 0.4, "1": 0.45}}',
			{ saved: [G1], format: "json" },
		);

		// Assert
		expect(rowNamed(planned, "G1")).toMatchObject({
			state: "changed",
			values: { efficiency: { "0": 0.3, "0.5": 0.4, "1": 0.45 } },
		});
	});

	test("a JSON curve the component holds, with its x written another way, is unchanged", () => {
		// Act
		const planned = plan(
			'{"name": "G1", "efficiency": {"0": 0.3, "1": 0.45}}',
			{
				saved: [
					component("Generator", "G1", {
						bus: "B1",
						efficiency: { "0.0": 0.3, "1.0": 0.45 },
					}),
				],
				format: "json",
			},
		);

		// Assert
		expect(rowNamed(planned, "G1").state).toBe("unchanged");
	});

	test("refuses a JSON curve that does not check", () => {
		// Act
		const planned = plan(
			[
				'{"name": "G1", "efficiency": {"0": 0.3}}',
				'{"name": "G2", "efficiency": {"0": 0.3, "x": 0.4}}',
				'{"name": "G3", "bus": "B1", "efficiency": {"0": 0.3, "1": "high"}}',
				'{"name": "G4", "bus": "B1", "efficiency": {"0": -0.3, "1": 0.4}}',
				'{"name": "G5", "bus": "B1", "efficiency": {"1": 0.3, "1.0": 0.4}}',
				'{"name": "G6", "bus": "B1", "marginal_cost": {"0": 1, "10": 2}}',
			].join("\n"),
			{ saved: [G1, G2], format: "json" },
		);

		// Assert
		expect(planned.rows.map(({ problems }) => problems)).toEqual([
			["efficiency: A curve needs at least two points."],
			["efficiency: The curve's point x is not a number."],
			["efficiency: The curve's value at 1 is not a number."],
			["efficiency: The curve's values cross zero."],
			["efficiency: The curve gives the point 1.0 twice."],
			["marginal_cost: This field takes no curve."],
		]);
	});

	test("refuses a curve or a series from CSV", () => {
		// Act
		const planned = plan(
			'name,efficiency,p_max_pu\nG1,"{""0"": 1, ""1"": 2}","[1, 2, 3]"',
			{ saved: [G1] },
		);

		// Assert
		expect(rowNamed(planned, "G1").problems).toEqual([
			"efficiency: A curve is read only from a JSON file.",
			"p_max_pu: A series is read only from a JSON file.",
		]);
	});

	test("plans a JSON series array as a series of its own, beside the values", () => {
		// Act
		const planned = plan(
			[
				'{"name": "G1", "p_max_pu": [1, 0.5, "NaN"]}',
				'{"name": "G3", "bus": "B1", "p_nom": 5, "p_max_pu": [0.2, 0.3, 0.4]}',
			].join("\n"),
			{ saved: [G1], format: "json", series: { p_max_pu: { G1: 3 } } },
		);

		// Assert
		expect(rowNamed(planned, "G1")).toMatchObject({
			state: "changed",
			values: {},
			series: { p_max_pu: [1, 0.5, "NaN"] },
			warnings: [],
		});
		expect(rowNamed(planned, "G3")).toMatchObject({
			state: "new",
			values: { bus: "B1", p_nom: 5 },
			series: { p_max_pu: [0.2, 0.3, 0.4] },
		});
	});

	test("refuses a series array whose length is not the network's timesteps, or that does not read", () => {
		// Act
		const planned = plan(
			[
				'{"name": "G1", "p_max_pu": [1, 0.5]}',
				'{"name": "G2", "p_max_pu": [1, "high", 0.5]}',
				'{"name": "G3", "bus": "B1", "p_nom": [1, 2, 3]}',
			].join("\n"),
			{
				saved: [G1, G2],
				format: "json",
				series: { p_max_pu: { G1: 3 } },
			},
		);

		// Assert
		expect(planned.rows.map(({ problems }) => problems)).toEqual([
			["p_max_pu: The series has 2 values; the network has 3 timesteps."],
			["p_max_pu: Value 2 of the series is not a number."],
			["p_nom: This field takes no series."],
		]);
	});
});

describe("planImport: references (decision F)", () => {
	const BUSES: ReferenceNames = {
		components: new Map([["Bus", new Set(["B1", "B2"])]]),
		standard: new Map(),
	};

	test("refuses a required reference to a missing component", () => {
		// Act
		const planned = plan("name,bus,p_nom\nG3,B9,1\nG4,B2,1", {
			references: BUSES,
		});

		// Assert
		expect(states(planned)).toEqual([
			["G3", "refused"],
			["G4", "new"],
		]);
		expect(rowNamed(planned, "G3").problems).toEqual(["bus: No bus named B9."]);
	});

	test("warns on an advisory reference to a missing component", () => {
		// Arrange
		const description = componentTypeDescription("Generator", "generators", {
			fields: [
				field("bus", {
					value_type: "string",
					references: fieldReference("Bus", { strength: "advisory" }),
				}),
			],
		});

		// Act
		const planned = plan("name,bus\nG3,B9", {
			description,
			references: BUSES,
		});

		// Assert
		expect(rowNamed(planned, "G3")).toMatchObject({
			state: "new",
			warnings: ["bus: No bus named B9 — saving will warn, not refuse."],
		});
	});

	test("checks a port family member's reference", () => {
		// Act
		const planned = plan("name,bus0,bus1,bus2\nL1,B1,B2,B9", {
			description: LINKS,
			references: BUSES,
		});

		// Assert
		expect(rowNamed(planned, "L1").problems).toEqual([
			"bus2: No bus named B9.",
		]);
	});

	test("counts a name the file creates as existing, until that row is refused", () => {
		// Arrange
		const description = componentTypeDescription("Bus", "buses", {
			fields: [
				field("v_nom", { default: 1 }),
				field("parent", {
					value_type: "string",
					references: fieldReference("Bus"),
				}),
			],
		});
		const references: ReferenceNames = {
			components: new Map([["Bus", new Set(["B1"])]]),
			standard: new Map(),
		};

		// Act
		const planned = plan(
			"name,v_nom,parent\nB2,1,B1\nB3,1,B2\nB4,abc,B1\nB5,1,B4\nB6,1,B5",
			{ description, references },
		);

		// Assert
		expect(states(planned)).toEqual([
			["B2", "new"],
			["B3", "new"],
			["B4", "refused"],
			["B5", "refused"],
			["B6", "refused"],
		]);
		expect(rowNamed(planned, "B6").problems).toEqual([
			"parent: No bus named B5.",
		]);
	});

	test("takes a standard type where the reference also names the catalogue, and leaves an unread type unchecked", () => {
		// Arrange
		const description = componentTypeDescription("Line", "lines", {
			fields: [
				field("type", {
					value_type: "string",
					references: fieldReference("LineType", { also_catalogue: true }),
				}),
				field("carrier", {
					value_type: "string",
					references: fieldReference("Carrier"),
				}),
			],
		});
		const references: ReferenceNames = {
			components: new Map([["LineType", new Set(["custom"])]]),
			standard: new Map([["LineType", new Set(["Al/St 240/40 2-bundle"])]]),
		};

		// Act
		const planned = plan(
			"name,type,carrier\nL1,Al/St 240/40 2-bundle,AC\nL2,custom,AC\nL3,other,AC",
			{ description, references },
		);

		// Assert
		expect(states(planned)).toEqual([
			["L1", "new"],
			["L2", "new"],
			["L3", "refused"],
		]);
		expect(rowNamed(planned, "L3").problems).toEqual([
			"type: No line type named other.",
		]);
	});
});

describe("planImport: round trip", () => {
	test("a JSON export of the type plans as all unchanged", () => {
		// Arrange
		const saved = [
			component("Generator", "G1", {
				bus: "B1",
				p_nom: 10,
				marginal_cost: { "0": 1, "10": 2 },
				e_sum_max: "Infinity",
				unmapped: { colour: "red" },
			}),
			component("Generator", "G2", {
				bus: "B2",
				committable: true,
				carrier: "wind",
			}),
		];
		const draft = renameComponent(
			createComponent(emptyDraft("v-1"), "generators", {
				name: "G5",
				bus: "B1",
				min_up_time: 3,
			}),
			{ type: "generators", name: "G2" },
			"G2b",
			saved[1],
			[],
		);
		const cleared = {
			...draft,
			entries: draft.entries.map((entry) =>
				entry.op === "update"
					? {
							...entry,
							patch: { ...entry.patch, carrier: null },
							before: { ...entry.before, carrier: "wind" },
						}
					: entry,
			),
		};
		const exported = JSON.stringify(
			overlayRows(cleared, "generators", "Generator", saved).map(componentBody),
		);

		// Act
		const planned = plan(exported, { saved, draft: cleared, format: "json" });

		// Assert
		expect(states(planned)).toEqual([
			["G5", "unchanged"],
			["G1", "unchanged"],
			["G2b", "unchanged"],
		]);
		expect(planned.warnings).toEqual([
			"unmapped cannot be written and is ignored.",
		]);
	});
});

describe("planImport: size", () => {
	test("plans 5,000 rows against 5,000 components within budget", () => {
		// Arrange
		const saved = Array.from({ length: 5000 }, (_, index) =>
			component("Generator", `G${index}`, { bus: "B1", p_nom: index }),
		);
		const lines = saved.map(({ name }, index) => `${name},B1,${index + 1}`);
		const text = `name,bus,p_nom\n${lines.join("\n")}`;

		// Act
		const started = performance.now();
		const planned = plan(text, { saved });
		const elapsed = performance.now() - started;

		// Assert
		expect(planned.rows.every(({ state }) => state === "changed")).toBe(true);
		expect(elapsed).toBeLessThan(2000);
	});
});

describe("planImport: columnar JSON", () => {
	test("a list for each name is that name's series, a flat list on a scalar field gives each name a value, and one curve goes to every name", () => {
		// Act
		const planned = plan(
			JSON.stringify({
				name: ["G1", "G2"],
				bus: "B1",
				p_nom: [10, 20],
				p_max_pu: [
					[0.1, 0.2, 0.3],
					[0.4, 0.5, 0.6],
				],
				efficiency: { "0": 0.3, "1": 0.5 },
			}),
			{ format: "json", timesteps: 3 },
		);

		// Assert
		expect(
			planned.rows.map(({ label, name, state, values, series }) => ({
				label,
				name,
				state,
				values,
				series,
			})),
		).toEqual([
			{
				label: "1.1",
				name: "G1",
				state: "new",
				values: { bus: "B1", p_nom: 10, efficiency: { "0": 0.3, "1": 0.5 } },
				series: { p_max_pu: [0.1, 0.2, 0.3] },
			},
			{
				label: "1.2",
				name: "G2",
				state: "new",
				values: { bus: "B1", p_nom: 20, efficiency: { "0": 0.3, "1": 0.5 } },
				series: { p_max_pu: [0.4, 0.5, 0.6] },
			},
		]);
	});

	test("an array of curves gives each name its own", () => {
		// Act
		const planned = plan(
			JSON.stringify({
				name: ["G1", "G2"],
				bus: "B1",
				efficiency: [
					{ "0": 0.3, "1": 0.5 },
					{ "0": 0.4, "1": 0.6 },
				],
			}),
			{ format: "json" },
		);

		// Assert
		expect(planned.rows.map(({ values }) => values.efficiency)).toEqual([
			{ "0": 0.3, "1": 0.5 },
			{ "0": 0.4, "1": 0.6 },
		]);
	});

	test("a flat list on a series field gives each name the value at its place, though it is as long as the timesteps", () => {
		// Act
		const planned = plan(
			JSON.stringify({
				name: ["G1", "G2", "G3"],
				bus: "B1",
				p_max_pu: [0.1, 0.2, 0.3],
			}),
			{ format: "json", timesteps: 3 },
		);

		// Assert
		expect(
			planned.rows.map(({ name, state, values, series, problems }) => ({
				name,
				state,
				values,
				series,
				problems,
			})),
		).toEqual(
			[0.1, 0.2, 0.3].map((p_max_pu, index) => ({
				name: `G${index + 1}`,
				state: "new",
				values: { bus: "B1", p_max_pu },
				series: {},
				problems: [],
			})),
		);
	});

	test("refuses names a columnar object repeats, naming them by label", () => {
		// Act
		const planned = plan(
			JSON.stringify({ name: ["G1", "G2", "G1"], bus: "B1" }),
			{ format: "json" },
		);

		// Assert
		expect(states(planned)).toEqual([
			["G1", "refused"],
			["G2", "new"],
			["G1", "refused"],
		]);
		expect(planned.rows[0]?.problems).toEqual([
			"Rows 1.1 and 1.3 share the name G1.",
		]);
	});

	test("a columnar object keyed Name gives a row per name, as one keyed name does", () => {
		// Act
		const planned = plan(
			JSON.stringify({ Name: ["G1", "G2"], bus: "B1", carrier: "gas" }),
			{ format: "json" },
		);

		// Assert
		expect(
			planned.rows.map(({ label, name, state, problems }) => ({
				label,
				name,
				state,
				problems,
			})),
		).toEqual([
			{ label: "1.1", name: "G1", state: "new", problems: [] },
			{ label: "1.2", name: "G2", state: "new", problems: [] },
		]);
	});

	test("refuses a name that is a list or an object, and keeps the rows around it", () => {
		// Act
		const planned = plan(
			JSON.stringify({ name: [["G1"], { id: "G2" }, "G3"], bus: "B1" }),
			{ format: "json" },
		);

		// Assert
		expect(
			planned.rows.map(({ label, state, problems }) => ({
				label,
				state,
				problems,
			})),
		).toEqual([
			{
				label: "1.1",
				state: "refused",
				problems: ["The name is not text or a number."],
			},
			{
				label: "1.2",
				state: "refused",
				problems: ["The name is not text or a number."],
			},
			{ label: "1.3", state: "new", problems: [] },
		]);
	});
});
