import { expect, test } from "vitest";
import {
	type ChartPreset,
	cardOf,
	keepsRow,
	metricQuery,
	ROWS_COLUMN,
	resetChart,
	tableGridFilters,
	tableQuery,
	withGridFilters,
} from "@/features/visualisation/cards";
import type {
	ChartCard,
	Formula,
	MetricCard,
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

const ROWS = (
	operator: TableRowCondition["operator"],
	values: (string | null)[],
): TableRowCondition => ({ column: ROWS_COLUMN, operator, values });

test.each([
	["equals", ROWS("in", ["wind"]), "wind"],
	["notEqual", ROWS("not in", ["wind"]), "wind"],
	["blank", ROWS("in", [null]), undefined],
	["notBlank", ROWS("not in", [null]), undefined],
] as const)(
	"the rows column's %s is a row condition on the rows column, never the query's filter, and back",
	(type, condition, filter) => {
		// Arrange
		const grid = {
			[ROWS_COLUMN]: { filterType: "text", type, ...(filter && { filter }) },
		};

		// Act
		const card = withGridFilters(TABLE, grid);

		// Assert
		expect(card.row_filter).toEqual([condition]);
		expect(card.filter).toBeNull();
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
		expect(card.row_filter).toEqual([on(P_NOM, operator, ["1500.5"])]);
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
		on(P_NOM, ">=", ["5"]),
		on(P_NOM, "<=", ["9"]),
		on(COST, "in", [null]),
	]);
	expect(tableGridFilters(card)).toEqual(grid);
});

test("the query's filter is the Filters tab's alone: the grid neither shows nor writes it", () => {
	// Arrange
	const filter = {
		component_type: "Generator",
		match: "any" as const,
		conditions: [{ key: "carrier", operator: "in" as const, values: ["wind"] }],
	};
	const held: TableCard = { ...TABLE, filter };

	// Act
	const card = withGridFilters(held, {
		[ROWS_COLUMN]: { filterType: "text", type: "equals", filter: "gas" },
	});

	// Assert
	expect(tableGridFilters(held)).toEqual({});
	expect(card.filter).toBe(filter);
	expect(card.row_filter).toEqual([ROWS("in", ["gas"])]);
});

test("conditions one grid filter cannot show apply unseen until the grid sets that column", () => {
	// Arrange
	const hidden = [on(COST, ">", ["1"]), on(COST, "!=", ["4"])];
	const rows = [ROWS("in", ["wind", "solar"])];
	const held: TableCard = { ...TABLE, row_filter: [...rows, ...hidden] };

	// Act
	const other = withGridFilters(held, {
		[P_NOM.id]: { filterType: "number", type: "equals", filter: 2 },
	});
	const same = withGridFilters(held, {
		[COST.id]: { filterType: "number", type: "equals", filter: 3 },
	});

	// Assert
	expect(tableGridFilters(held)).toEqual({});
	expect(other.row_filter).toEqual([...rows, on(P_NOM, "=", ["2"]), ...hidden]);
	expect(same.row_filter).toEqual([...rows, on(COST, "=", ["3"])]);
});

test("clearing a filter the grid shows drops its conditions", () => {
	// Arrange
	const held: TableCard = {
		...TABLE,
		row_filter: [ROWS("not in", ["gas"]), on(P_NOM, ">", ["1"])],
	};

	// Act
	const card = withGridFilters(held, {});

	// Assert
	expect(card.row_filter).toEqual([]);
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
	[ROWS("in", ["onshore WIND"]), [1, 1], true],
	[ROWS("in", ["onwind"]), [1, 1], false],
	[ROWS("not in", ["Onshore wind"]), [1, 1], false],
	[ROWS("not in", [null]), [1, 1], true],
] as const)("%o keeps the row %o: %s", (condition, values, kept) => {
	// Act
	const keeps = keepsRow([condition], TABLE.columns, {
		name: "Onshore wind",
		values,
	});

	// Assert
	expect(keeps).toBe(kept);
});

test("a table and a metric send only their applied filter rows, numbers made plain", () => {
	// Arrange
	const filter = {
		component_type: "Generator",
		match: "all" as const,
		conditions: [
			{ key: "p_nom", operator: ">=" as const, values: ["1,000"] },
			{ key: "carrier", operator: "in" as const, values: [] },
		],
	};
	const metric: MetricCard = {
		id: "m",
		kind: "metric",
		cols: 3,
		rows: 2,
		label: "Capacity",
		trend: false,
		source: {
			kind: "formula",
			component_type: "Generator",
			value: { ...P_NOM },
			aggregate: "sum",
			filter,
		},
	};
	const sent = {
		...filter,
		conditions: [{ key: "p_nom", operator: ">=", values: ["1000"] }],
	};

	// Act
	const table = tableQuery({ ...TABLE, filter }, "pypsa", {
		conditions: [],
		window: null,
	});
	const number = metricQuery(metric);

	// Assert
	expect(table?.filter).toEqual(sent);
	expect(number?.filter).toEqual(sent);
});

test("resetting a chart keeps its cell", () => {
	// Arrange
	const preset: ChartPreset = {
		id: "capacity",
		title: "Capacity",
		preset: "capacity",
		result: false,
		componentType: "Generator",
		value: P_NOM,
		x: "carrier",
		colour: null,
		facet: null,
		aggregate: "sum",
		resolution: "as-modelled",
		type: "column",
		cols: 6,
		rows: 7,
		xLimit: "largest",
		filter: { match: "all", conditions: [] },
	};
	const chart: ChartCard = {
		...cardOf({ ...preset, id: "chart", type: "line" }),
		cell: { x: 6, y: 7 },
	};

	// Act
	const [reset] = resetChart([chart], "chart", [preset]);

	// Assert
	expect(reset).toMatchObject({ type: "column", cell: { x: 6, y: 7 } });
});
