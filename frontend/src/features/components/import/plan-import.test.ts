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

interface Arrange {
	saved?: ComponentBody[];
	draft?: Draft;
	series?: TypeSeries;
	choice?: ExistingChoice;
	format?: "csv" | "json";
	description?: ComponentTypeDescription;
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
	const planned = planImport(file, { description, rows, series }, choice);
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
						{ description: GENERATORS, rows: [], series: NO_SERIES },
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
						{ description: GENERATORS, rows: [], series: NO_SERIES },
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

	test("refuses a JSON curve or series that differs from what the component holds", () => {
		// Act
		const planned = plan(
			'{"name": "G1", "marginal_cost": {"0": 1, "10": 2}, "p_max_pu": [1, 0.5]}',
			{ saved: [G1], format: "json" },
		);

		// Assert
		expect(rowNamed(planned, "G1").problems).toEqual([
			"marginal_cost: a curve or series is not read from a file.",
			"p_max_pu: a curve or series is not read from a file.",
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
