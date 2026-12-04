import { expect, test } from "vitest";
import {
	keepsRow,
	ROWS_COLUMN,
	tableGridFilters,
	withGridFilters,
} from "@/features/visualisation/cards";
import type {
	Formula,
	TableCard,
	TableRowCondition,
} from "@/features/visualisation/model";

const formula = (name: string): Formula => ({
	id: `attribute:Generator.${name}`,
	name,
	expression: `Generator.${name}`,
	unit: null,
});

const P_NOM = formula("p_nom");
const COST = formula("marginal_cost");

const TABLE: TableCard = {
	kind: "table",
	id: "table",
	cols: 6,
	rows: 7,
	title: null,
	component_type: "Generator",
	group_by: "carrier",
	columns: [P_NOM, COST],
	sort: null,
	total: true,
	filter: null,
	row_filter: [],
};

const on = (
	column: Formula,
	operator: TableRowCondition["operator"],
	values: (string | null)[],
): TableRowCondition => ({ column: column.id, operator, values });

const fromGrid = (condition: TableRowCondition): TableRowCondition => ({
	...condition,
	grid: true,
});

test.each([
	["equals", { key: "carrier", operator: "in", values: ["wind"] }, "wind"],
	[
		"notEqual",
		{ key: "carrier", operator: "not in", values: ["wind"] },
		"wind",
	],
	["blank", { key: "carrier", operator: "in", values: [null] }, undefined],
	[
		"notBlank",
		{ key: "carrier", operator: "not in", values: [null] },
		undefined,
	],
] as const)(
	"the rows column's %s is a condition on the rows' key, and back",
	(type, condition, filter) => {
		// Arrange
		const grid = {
			[ROWS_COLUMN]: {
				filterType: "text",
				type,
				...(filter && { filter }),
			},
		};

		// Act
		const card = withGridFilters(TABLE, grid);

		// Assert
		expect(card.filter).toEqual({
			component_type: "Generator",
			match: "all",
			conditions: [condition],
		});
		expect(tableGridFilters(card)).toEqual(grid);
	},
);

test.each([
	["equals", "="],
	["notEqual", "!="],
	["greaterThan", ">"],
	["greaterThanOrEqual", ">="],
	["lessThan", "<"],
	["lessThanOrEqual", "<="],
] as const)(
	"a value column's %s is a row condition %s, its number written as text, and back",
	(type, operator) => {
		// Arrange
		const grid = { [P_NOM.id]: { filterType: "number", type, filter: 1500.5 } };

		// Act
		const card = withGridFilters(TABLE, grid);

		// Assert
		expect(card.row_filter).toEqual([
			fromGrid(on(P_NOM, operator, ["1500.5"])),
		]);
		expect(card.filter).toBeNull();
		expect(tableGridFilters(card)).toEqual(grid);
	},
);

test("a value column's range is two conditions, both ends kept, and blank is in no value", () => {
	// Arrange
	const grid = {
		[P_NOM.id]: {
			filterType: "number",
			type: "inRange",
			filter: 5,
			filterTo: 9,
		},
		[COST.id]: { filterType: "number", type: "blank" },
	};

	// Act
	const card = withGridFilters(TABLE, grid);

	// Assert
	expect(card.row_filter).toEqual([
		fromGrid(on(P_NOM, ">=", ["5"])),
		fromGrid(on(P_NOM, "<=", ["9"])),
		fromGrid(on(COST, "in", [null])),
	]);
	expect(tableGridFilters(card)).toEqual(grid);
});

test("conditions one grid filter cannot show stay in the Filters tab, kept through a grid change", () => {
	// Arrange
	const held: TableCard = {
		...TABLE,
		filter: {
			component_type: "Generator",
			match: "all",
			conditions: [
				{ key: "carrier", operator: "in", values: ["wind", "solar"] },
				{ key: "bus", operator: "in", values: ["north"] },
			],
		},
		row_filter: [on(COST, ">", ["1"]), on(COST, "!=", ["4"])],
	};

	// Act
	const card = withGridFilters(held, {
		[P_NOM.id]: { filterType: "number", type: "lessThan", filter: 30 },
	});

	// Assert
	expect(tableGridFilters(held)).toEqual({});
	expect(card.filter).toEqual(held.filter);
	expect(card.row_filter).toEqual([
		fromGrid(on(P_NOM, "<", ["30"])),
		on(COST, ">", ["1"]),
		on(COST, "!=", ["4"]),
	]);
});

test("a rows filter the grid sets is not written to a filter matching any that holds other conditions", () => {
	// Arrange
	const held: TableCard = {
		...TABLE,
		filter: {
			component_type: "Generator",
			match: "any",
			conditions: [
				{ key: "carrier", operator: "in", values: ["wind", "solar"] },
			],
		},
	};

	// Act
	const card = withGridFilters(held, {
		[ROWS_COLUMN]: { filterType: "text", type: "equals", filter: "gas" },
	});

	// Assert
	expect(card.filter).toEqual(held.filter);
	expect(tableGridFilters(card)).toEqual({});
});

test("a filter matching any whose one condition the grid shows takes the grid's in its place", () => {
	// Arrange
	const held: TableCard = {
		...TABLE,
		filter: {
			component_type: "Generator",
			match: "any",
			conditions: [{ key: "carrier", operator: "in", values: ["wind"] }],
		},
	};
	const grid = {
		[ROWS_COLUMN]: { filterType: "text", type: "notEqual", filter: "gas" },
	};

	// Act
	const card = withGridFilters(held, grid);

	// Assert
	expect(card.filter?.conditions).toEqual([
		{ key: "carrier", operator: "not in", values: ["gas"] },
	]);
	expect(tableGridFilters(card)).toEqual(grid);
});

test("a rows filter set beside conditions the grid cannot show stays in the grid, through an edit and a clear", () => {
	// Arrange
	const hidden = [
		{ key: "carrier", operator: "in" as const, values: ["wind", "solar"] },
		{ key: "bus", operator: "in" as const, values: ["north"] },
	];
	const held: TableCard = {
		...TABLE,
		filter: { component_type: "Generator", match: "all", conditions: hidden },
	};
	const set = {
		[ROWS_COLUMN]: { filterType: "text", type: "equals", filter: "wind" },
	};
	const edited = {
		[ROWS_COLUMN]: { filterType: "text", type: "notEqual", filter: "solar" },
	};

	// Act
	const added = withGridFilters(held, set);
	const changed = withGridFilters(added, edited);
	const cleared = withGridFilters(changed, {});

	// Assert
	expect(added.filter?.conditions).toEqual([
		...hidden,
		{ key: "carrier", operator: "in", values: ["wind"] },
	]);
	expect(tableGridFilters(added)).toEqual(set);
	expect(changed.filter?.conditions).toEqual([
		...hidden,
		{ key: "carrier", operator: "not in", values: ["solar"] },
	]);
	expect(tableGridFilters(changed)).toEqual(edited);
	expect(cleared.filter).toEqual(held.filter);
	expect(tableGridFilters(cleared)).toEqual({});
});

test("a value column's filter set beside conditions the grid cannot show stays in the grid, through an edit and a clear", () => {
	// Arrange
	const held: TableCard = {
		...TABLE,
		row_filter: [on(COST, "in", ["1", "4"])],
	};
	const set = {
		[COST.id]: { filterType: "number", type: "greaterThan", filter: 5 },
	};
	const edited = {
		[COST.id]: {
			filterType: "number",
			type: "inRange",
			filter: 2,
			filterTo: 9,
		},
	};

	// Act
	const added = withGridFilters(held, set);
	const changed = withGridFilters(added, edited);
	const cleared = withGridFilters(changed, {});

	// Assert
	expect(added.row_filter).toEqual([
		on(COST, "in", ["1", "4"]),
		fromGrid(on(COST, ">", ["5"])),
	]);
	expect(tableGridFilters(added)).toEqual(set);
	expect(changed.row_filter).toEqual([
		on(COST, "in", ["1", "4"]),
		fromGrid(on(COST, ">=", ["2"])),
		fromGrid(on(COST, "<=", ["9"])),
	]);
	expect(tableGridFilters(changed)).toEqual(edited);
	expect(cleared.row_filter).toEqual(held.row_filter);
	expect(tableGridFilters(cleared)).toEqual({});
});

test("a hidden condition before a grid filter on the same column survives an edit to the grid filter", () => {
	// Arrange
	const hidden = on(COST, ">=", ["5"]);
	const held: TableCard = { ...TABLE, row_filter: [hidden] };
	const set = {
		[COST.id]: { filterType: "number", type: "equals", filter: 7 },
	};
	const edited = {
		[COST.id]: { filterType: "number", type: "equals", filter: 5 },
	};

	// Act
	const added = withGridFilters(held, set);
	const changed = withGridFilters(added, edited);

	// Assert
	expect(tableGridFilters(added)).toEqual(set);
	expect(changed.row_filter).toEqual([hidden, fromGrid(on(COST, "=", ["5"]))]);
	expect(tableGridFilters(changed)).toEqual(edited);
});

test("a condition from the Filters tab never shows in the grid, even one a grid filter could show", () => {
	// Arrange
	const held: TableCard = {
		...TABLE,
		row_filter: [
			on(P_NOM, "=", ["7"]),
			on(COST, ">=", ["2"]),
			on(COST, "<=", ["9"]),
		],
	};

	// Act
	const filters = tableGridFilters(held);

	// Assert
	expect(filters).toEqual({});
});

test("clearing the grid's filters drops the conditions it showed and keeps the others", () => {
	// Arrange
	const held: TableCard = {
		...TABLE,
		filter: {
			component_type: "Generator",
			match: "all",
			conditions: [
				{ key: "carrier", operator: "in", values: ["wind"] },
				{ key: "bus", operator: "in", values: ["north"] },
			],
		},
		row_filter: [fromGrid(on(P_NOM, ">", ["1"])), on(P_NOM, "<", ["9"])],
	};

	// Act
	const card = withGridFilters(held, {});

	// Assert
	expect(card.filter?.conditions).toEqual([
		{ key: "bus", operator: "in", values: ["north"] },
	]);
	expect(card.row_filter).toEqual([on(P_NOM, "<", ["9"])]);
});

test.each([
	[on(P_NOM, ">", ["10"]), [11, 1], true],
	[on(P_NOM, ">", ["10"]), [10, 1], false],
	[on(P_NOM, "!=", ["10"]), [null, 1], false],
	[on(P_NOM, "in", [null]), [null, 1], true],
	[on(P_NOM, "not in", [null]), [null, 1], false],
	[on(P_NOM, ">=", ["1,000"]), [1000, 1], true],
	[on(P_NOM, "<", []), [null, 1], true],
	[on(formula("gone"), "<", ["0"]), [5, 1], true],
] as const)("%o keeps the row %o: %s", (condition, values, kept) => {
	// Act
	const keeps = keepsRow([condition], TABLE.columns, values);

	// Assert
	expect(keeps).toBe(kept);
});
