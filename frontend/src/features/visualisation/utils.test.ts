import type {
	ComponentTypeDescription,
	FieldDescription,
	FilterConditionOperator,
	GroupedSeries,
	GroupedValues,
	GroupKey,
	MeasureDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import { expect, test, vi } from "vitest";
import { calmColour } from "@/features/networks/utils";
import { chartPresets } from "@/features/visualisation/cards";
import { filterCaption, filterFields } from "@/features/visualisation/filters";
import {
	availableCharts,
	byCarrier,
	type ChartSettings,
	carrierLooks,
	chartView,
	dataTable,
	dropLineSide,
	isCustomised,
	markdownName,
	readableMeasures,
	readsResults,
	shapeOf,
	titleOf,
	valueChoices,
	valueQuery,
} from "@/features/visualisation/utils";
import { i18n } from "@/i18n";
import { field } from "@/test/components";
import { PRESETS } from "@/test/dashboards";

const parses = vi.hoisted(() => ({
	names: [] as string[],
	calls: [] as string[],
}));
vi.mock("@tz-ps-conductor/sdk/expressions/names", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@tz-ps-conductor/sdk/expressions/names")
		>();
	return {
		...actual,
		namedReferences: (expression: string) => {
			parses.names.push(expression);
			return actual.namedReferences(expression);
		},
	};
});
vi.mock("@tz-ps-conductor/sdk/expressions/calls", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@tz-ps-conductor/sdk/expressions/calls")
		>();
	return {
		...actual,
		calledFunctions: (expression: string) => {
			parses.calls.push(expression);
			return actual.calledFunctions(expression);
		},
	};
});

const CHARTS = chartPresets(PRESETS);

const PERIOD = ["2011-01-01 00:00", "2011-01-01 01:00"];

function preset(id: string, changes: Partial<ChartSettings> = {}) {
	const found = CHARTS.find((chart) => chart.id === id);
	if (!found) throw new Error(`no preset ${id}`);
	const { title: _, ...settings } = found;
	return { ...settings, ...changes };
}

function key(by: string, values: string[], has_other = false): GroupKey {
	return { by, values, total: values.length + (has_other ? 5 : 0), has_other };
}

function series(
	groups: number[],
	values: GroupedSeries["values"],
): GroupedSeries {
	return { groups, values, negative: null };
}

function answer(
	keys: GroupKey[],
	all: GroupedSeries[],
	overTime = true,
): GroupedValues {
	return {
		version_id: "v7",
		results_run_id: null,
		expression: "Generator.p_max_pu",
		unit: "MW",
		varies_over_time: overTime,
		component_types: ["Generator"],
		aggregate: "sum",
		time: overTime
			? { offset: 0, limit: 2, reduced_by: "mean", starts: [0, 1] }
			: null,
		keys,
		series: all,
		ignored_page_keys: [],
		columns: [],
	};
}

const view = (
	values: GroupedValues,
	settings: ChartSettings,
	carriers = carrierLooks([]),
) => chartView(i18n, values, settings, PERIOD, byCarrier(carriers));

test("an entry grouped by carrier takes the carrier's own colour, calmed", () => {
	// Arrange
	const carriers = carrierLooks([
		{ component_type: "Carrier", name: "gas", color: "#d35050" },
	]);

	// Act
	const { props } = view(
		answer([key("carrier", ["gas"])], [series([0], [1, 2])]),
		preset("availability"),
		carriers,
	);

	// Assert
	expect(props.entries.map(({ colour }) => colour)).toEqual([
		calmColour("#d35050"),
	]);
});

test("with no colour key, each bar along a carrier axis takes its carrier's colour", () => {
	// Arrange
	const carriers = carrierLooks([
		{ component_type: "Carrier", name: "gas", color: "#d35050" },
	]);

	// Act
	const { props } = view(
		answer(
			[key("carrier", ["gas", "wind"], true)],
			[series([], [4, 3, 2])],
			false,
		),
		preset("installed-capacity"),
		carriers,
	);

	// Assert
	expect(props.entries).toHaveLength(1);
	expect(props.entries[0]?.colours).toEqual([
		calmColour("#d35050"),
		"var(--brand)",
	]);
});

test("Other takes the faint colour, and other groups cycle the palette", () => {
	// Act
	const { props } = view(
		answer(
			[key("carrier", ["wind", "gas"], true)],
			[series([0], [1, 2]), series([1], [1, 2]), series([2], [1, 2])],
		),
		preset("availability"),
	);

	// Assert
	expect(props.entries.map(({ label, colour }) => [label, colour])).toEqual([
		["wind", "var(--chart-1)"],
		["gas", "var(--chart-2)"],
		["Other", "var(--foreground-faint)"],
	]);
});

test("a single entry takes the accent", () => {
	// Act
	const { props } = view(
		answer([], [series([], [1, 2])]),
		preset("availability", { colour: null }),
	);

	// Assert
	expect(props.entries.map(({ colour }) => colour)).toEqual(["var(--brand)"]);
});

test("panels follow the facet key's values and then Other, and a panel with no series is left out", () => {
	// Act
	const { props } = view(
		answer(
			[key("carrier", ["wind"]), key("bus", ["north", "south", "east"], true)],
			[series([0, 1], [1, 2]), series([0, 3], [1, 2]), series([0, 0], [1, 2])],
		),
		preset("availability", { facet: "bus" }),
	);

	// Assert
	expect(props.facets?.panels.map(({ title }) => title)).toEqual([
		"north",
		"south",
		"Other",
	]);
	expect(props.facets?.total).toBe(8);
	expect(props.entries[0]?.values).toEqual([3, 6]);
});

test("with no X axis, the one value is the one position", () => {
	// Act
	const { props } = view(
		answer([], [series([], [3])], false),
		preset("installed-capacity", { x: "" }),
	);

	// Assert
	expect(props.positions).toEqual({ kind: "groups", names: [""] });
	expect(props.entries.map(({ values }) => values)).toEqual([[3]]);
});

test("with no X axis, each group of the first key is an entry, and a panel holds only the groups it has", () => {
	// Arrange
	const sparse = answer(
		[key("carrier", ["wind", "gas"], true), key("bus", ["north", "south"])],
		[series([0], [5, null, 1]), series([1], [null, 7, null])],
		false,
	);

	// Act
	const { props } = view(
		sparse,
		preset("installed-capacity", { x: "", colour: "carrier", facet: "bus" }),
	);

	// Assert
	expect(props.entries.map(({ label, values }) => [label, values])).toEqual([
		["wind", [5]],
		["gas", [7]],
		["Other", [1]],
	]);
	expect(
		props.facets?.panels.map(({ title, entries }) => [
			title,
			entries.map(({ label }) => label),
		]),
	).toEqual([
		["north", ["wind", "Other"]],
		["south", ["gas"]],
	]);
});

test("with no X axis, a split answer keeps each group's value below zero", () => {
	// Act
	const { props } = view(
		answer(
			[key("carrier", ["wind", "gas"])],
			[{ groups: [], values: [5, 7], negative: [-1, null] }],
			false,
		),
		preset("installed-capacity", { x: "", colour: "carrier" }),
	);

	// Assert
	expect(
		props.entries.map(({ label, values, negative }) => [
			label,
			values,
			negative,
		]),
	).toEqual([
		["wind", [5], [-1]],
		["gas", [7], [0]],
	]);
});

test("a pie's slices are its X axis groups", () => {
	// Act
	const { props } = view(
		answer([key("carrier", ["wind", "gas"])], [series([], [3, 5])], false),
		preset("generation-share"),
	);

	// Assert
	expect(props.entries.map(({ label, values }) => [label, values])).toEqual([
		["wind", [3]],
		["gas", [5]],
	]);
	expect(props.positions).toEqual({ kind: "groups", names: [""] });
});

test("the silhouette is the total across entries, below zero included", () => {
	// Act
	const { silhouette } = view(
		answer(
			[key("carrier", ["wind", "gas"])],
			[series([0], [1, 2]), { groups: [1], values: [3, 4], negative: [-1, 0] }],
		),
		preset("availability"),
	);

	// Assert
	expect(silhouette).toEqual([3, 6]);
});

test("two groups that would read alike each carry their own name", () => {
	// Arrange
	const carriers = carrierLooks([
		{ component_type: "Carrier", name: "ocgt", nice_name: "Gas" },
		{ component_type: "Carrier", name: "ccgt", nice_name: "Gas" },
		{ component_type: "Carrier", name: "misc", nice_name: "Other" },
	]);

	// Act
	const { props } = view(
		answer(
			[key("carrier", ["ocgt", "ccgt", "misc"], true)],
			[0, 1, 2, 3].map((index) => series([index], [1, 2])),
		),
		preset("availability"),
		carriers,
	);

	// Assert
	expect(props.entries.map(({ label }) => label)).toEqual([
		"Gas (ocgt)",
		"Gas (ccgt)",
		"Other (misc)",
		"Other",
	]);
});

test("a group named like the roll-up carries its own name beside Other", () => {
	// Act
	const { props } = view(
		answer(
			[key("carrier", ["Other", "wind"], true)],
			[0, 1, 2].map((index) => series([index], [1, 2])),
		),
		preset("availability"),
	);

	// Assert
	expect(props.entries.map(({ label }) => label)).toEqual([
		"Other (Other)",
		"wind",
		"Other",
	]);
});

test("a missing value stays missing beside a measured 0, and a row with no value is left out", () => {
	// Act
	const table = dataTable(
		i18n,
		answer(
			[key("carrier", ["wind", "gas"])],
			[
				{ groups: [0], values: [0, null], negative: null },
				{ groups: [1], values: [null, null], negative: null },
			],
		),
		preset("availability"),
		PERIOD,
		carrierLooks([]),
	);

	// Assert
	expect(table).toEqual({
		columns: ["Time", "wind MW", "gas MW"],
		rows: [{ labels: ["2011-01-01 00:00"], values: [0, null] }],
	});
});

test("an unbounded value reads as infinity in the table and draws as 0, and NaN reads as no value", () => {
	// Arrange
	const unbounded = answer(
		[key("carrier", ["wind"])],
		[{ groups: [0], values: ["Infinity", "NaN"], negative: null }],
	);

	// Act
	const table = dataTable(
		i18n,
		unbounded,
		preset("availability"),
		PERIOD,
		carrierLooks([]),
	);
	const { props } = view(unbounded, preset("availability"));

	// Assert
	expect(table.rows.map(({ values }) => values)).toEqual([[Infinity]]);
	expect(props.entries[0]?.values).toEqual([0, 0]);
});

test("the table holds only the positions in the chart's window", () => {
	// Act
	const table = dataTable(
		i18n,
		answer([key("carrier", ["wind"])], [series([0], [1, 2])]),
		preset("availability"),
		PERIOD,
		carrierLooks([]),
		{ offset: 1, length: 1 },
	);

	// Assert
	expect(table.rows).toEqual([{ labels: ["2011-01-01 01:00"], values: [2] }]);
});

test("the last bucket ends where the answer does, so a window past it holds no row", () => {
	// Act
	const table = dataTable(
		i18n,
		answer([key("carrier", ["wind"])], [series([0], [1, 2])]),
		preset("availability"),
		PERIOD,
		carrierLooks([]),
		{ offset: 2, length: 1 },
	);

	// Assert
	expect(table.rows).toEqual([]);
});

test("a chart with no X axis has no X column, and one row of its value", () => {
	// Act
	const table = dataTable(
		i18n,
		answer([], [series([], [3])], false),
		preset("installed-capacity", { x: "" }),
		PERIOD,
		carrierLooks([]),
	);

	// Assert
	expect(table).toEqual({
		columns: ["Sum p_nom MW"],
		rows: [{ labels: [], values: [3] }],
	});
});

test("a chart with no X axis coloured by carrier has one row, with a column per carrier", () => {
	// Act
	const table = dataTable(
		i18n,
		answer([key("carrier", ["wind", "gas"])], [series([], [3, 5])], false),
		preset("installed-capacity", { x: "", colour: "carrier" }),
		PERIOD,
		carrierLooks([]),
	);

	// Assert
	expect(table).toEqual({
		columns: ["wind MW", "gas MW"],
		rows: [{ labels: [], values: [3, 5] }],
	});
});

test("a pie's table has a row per slice and one column of the value", () => {
	// Act
	const table = dataTable(
		i18n,
		answer([key("carrier", ["wind", "gas"])], [series([], [3, 5])], false),
		preset("generation-share"),
		PERIOD,
		carrierLooks([]),
	);

	// Assert
	expect(table).toEqual({
		columns: ["carrier", "Sum Supply MW"],
		rows: [
			{ labels: ["wind"], values: [3] },
			{ labels: ["gas"], values: [5] },
		],
	});
});

test("a label still shared once groups carry their names is numbered", () => {
	// Arrange
	const carriers = carrierLooks([
		{ component_type: "Carrier", name: "ocgt", nice_name: "Gas" },
		{ component_type: "Carrier", name: "ccgt", nice_name: "Gas" },
		{ component_type: "Carrier", name: "x", nice_name: "Gas (ocgt)" },
	]);

	// Act
	const { props } = view(
		answer(
			[key("carrier", ["ocgt", "ccgt", "x"])],
			[0, 1, 2].map((index) => series([index], [1, 2])),
		),
		preset("availability"),
		carriers,
	);

	// Assert
	const labels = props.entries.map(({ label }) => label);
	expect(new Set(labels).size).toBe(3);
	expect(labels).toEqual(["Gas (ocgt)", "Gas (ccgt)", "Gas (ocgt) (2)"]);
});

test("a numbered label is never one another group already has", () => {
	// Arrange
	const carriers = carrierLooks([
		{ component_type: "Carrier", name: "ocgt", nice_name: "Gas" },
		{ component_type: "Carrier", name: "ccgt", nice_name: "Gas" },
		{ component_type: "Carrier", name: "x", nice_name: "Gas (ocgt)" },
		{ component_type: "Carrier", name: "y", nice_name: "Gas (ocgt) (3)" },
	]);

	// Act
	const { props } = view(
		answer(
			[key("carrier", ["ocgt", "ccgt", "x", "y"])],
			[0, 1, 2, 3].map((index) => series([index], [1, 2])),
		),
		preset("availability"),
		carriers,
	);

	// Assert
	const labels = props.entries.map(({ label }) => label);
	expect(new Set(labels).size).toBe(4);
});

test("a chart that reads a port-family member, such as Link.p2, is one the network can draw", () => {
	// Arrange
	const description = getGetFrameworkComponentTypeResponseMock();
	const [template] = description.fields;
	const link = {
		...description,
		component_type: "Link",
		fields: [
			{
				...(template as NonNullable<typeof template>),
				name: "p1",
				is_output: true,
				references: null,
			},
		],
		port_families: [
			{
				name: "p",
				members: "p2, p3, …",
				pattern: "^p(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
				base: "p1",
				input: false,
				references: null,
			},
		],
	};
	const chart = preset("availability", {
		componentType: "Link",
		value: {
			id: "statistic:flow",
			name: "flow",
			expression: "Link.p2",
			unit: null,
		},
	});

	// Act
	const charts = availableCharts([chart], true, [link], []);

	// Assert
	expect(charts).toEqual([chart]);
});

test("a series the answer did not split by sign is split for the chart, keeping each net value", () => {
	// Act
	const { props } = view(
		answer(
			[key("carrier", ["gas", "wind"]), key("bus", ["north", "south"])],
			[series([0, 0], [5, -7]), series([1, 1], [3, 0])],
		),
		preset("availability", { colour: "carrier", facet: "bus" }),
	);

	// Assert
	const [north, south] = props.facets?.panels ?? [];
	expect(north?.entries[0]).toMatchObject({
		values: [5, 0],
		negative: [0, -7],
	});
	expect(south?.entries[0]).toMatchObject({ values: [3, 0], negative: [0, 0] });
});

test("a formula reads results when it calls objective, and not when it calls only total_timestep_weight", () => {
	// Act
	const objective = readsResults("objective() / total_timestep_weight()", []);
	const weight = readsResults("2 * total_timestep_weight()", []);

	// Assert
	expect([objective, weight]).toEqual([true, false]);
});

test("a formula calling a measure only its framework declares has that measure's shape", () => {
	// Arrange
	const heat = {
		name: "heat_output",
		arguments: ["components?"],
		description: "Heat put out.",
		unit: "MWh",
		dimensions: ["components" as const, "time" as const],
		component_types: null,
	};

	// Act
	const shape = shapeOf("heat_output()", [], [heat], new Set());

	// Assert
	expect(shape).toEqual({ components: true, time: true });
});

test("a framework's power built-in times an energy measure has a shape, its hours left to the server", () => {
	// Arrange
	const described = (name: string) => ({
		name,
		arguments: ["components?"],
		description: name,
		unit: "MW",
		dimensions: ["components" as const, "time" as const],
		component_types: null,
	});

	// Act
	const shape = shapeOf(
		"power_trace() * heat_output()",
		[],
		[described("power_trace"), described("heat_output")],
		new Set(["power_trace"]),
	);

	// Assert
	expect(shape).toEqual({ components: true, time: true });
});

const DESCRIPTIONS: ComponentTypeDescription[] = [
	{
		component_type: "Generator",
		url_token: "generators",
		display: getGetFrameworkComponentTypeResponseMock().display,
		fields: [
			{
				...field("carrier", { value_type: "string" }),
				references: reference("Carrier"),
			},
			{
				...field("bus", { value_type: "string" }),
				references: reference("Bus"),
			},
			field("control", { value_type: "string" }),
			field("p_nom", { unit: "MW" }),
			field("p_nom_extendable", { value_type: "bool" }),
		],
		port_families: [],
		referenced_by: [],
	},
	{
		component_type: "Line",
		url_token: "lines",
		display: getGetFrameworkComponentTypeResponseMock().display,
		fields: [
			{
				...field("bus0", { value_type: "string" }),
				display_name: "From bus",
				references: reference("Bus"),
			},
			{
				...field("bus1", { value_type: "string" }),
				display_name: "To bus",
				references: reference("Bus"),
			},
		],
		port_families: [],
		referenced_by: [],
	},
	{
		component_type: "Bus",
		url_token: "buses",
		display: getGetFrameworkComponentTypeResponseMock().display,
		fields: [
			field("country", { value_type: "string" }),
			field("carrier", { value_type: "string" }),
			field("v_nom", { unit: "kV" }),
		],
		port_families: [],
		referenced_by: [],
	},
];

const WORDS = {
	descriptions: DESCRIPTIONS,
	carriers: carrierLooks([
		{ component_type: "Carrier", name: "onwind", nice_name: "Onshore wind" },
		{ component_type: "Carrier", name: "solar", nice_name: "Solar" },
	]),
	framework: "pypsa",
	presets: CHARTS,
};

function reference(type: string): FieldDescription["references"] {
	return {
		kind: "component",
		component_types: [type],
		type_from_field: null,
		component_type: null,
		strength: null,
		also_catalogue: false,
	};
}

type Rows = [string, FilterConditionOperator, ...(string | null)[]][];

function filtered(
	rows: Rows,
	match: ChartSettings["filter"]["match"] = "all",
	changes: Partial<ChartSettings> = {},
) {
	return preset("installed-capacity", {
		...changes,
		filter: {
			match,
			conditions: rows.map(([key, operator, ...values], index) => ({
				id: `row-${index}`,
				key,
				operator,
				values,
			})),
		},
	});
}

const title = (settings: ChartSettings) => titleOf(i18n, settings, WORDS);

test.each<[string, Rows, string]>([
	[
		"one to three values are named, joined with and",
		[["carrier", "in", "solar", "onwind"]],
		"Installed capacity by carrier for solar and onshore wind",
	],
	[
		"three values are named with commas, then and",
		[["carrier", "in", "solar", "onwind", "nuclear"]],
		"Installed capacity by carrier for solar, onshore wind and nuclear",
	],
	[
		"four values or more are counted",
		[["carrier", "in", "solar", "onwind", "nuclear", "coal"]],
		"Installed capacity by carrier for 4 carriers",
	],
	[
		"is none of with one or two left out names them",
		[["carrier", "not in", "coal", "lignite"]],
		"Installed capacity by carrier, excluding coal and lignite",
	],
	[
		"is none of with three or more left out counts them",
		[["carrier", "not in", "coal", "lignite", "oil"]],
		"Installed capacity by carrier, excluding 3 carriers",
	],
	[
		"a bus filter always counts its buses",
		[["bus", "in", "b1", "b2"]],
		"Installed capacity by carrier at 2 buses",
	],
	[
		"a country field reads as any other text field, each code as stored",
		[["bus.country", "in", "DE", "FR"]],
		"Installed capacity by carrier where bus country is DE or FR",
	],
	[
		"a country field left out says excluding, as any other text field",
		[["bus.country", "not in", "DE"]],
		"Installed capacity by carrier, excluding DE",
	],
	[
		"a yes/no field says where it is yes or no",
		[["p_nom_extendable", "in", "True"]],
		"Installed capacity by carrier where p nom extendable is yes",
	],
	[
		"a number row says its comparison and unit",
		[["p_nom", ">", "100"]],
		"Installed capacity by carrier with p nom over 100 MW",
	],
	[
		"a lower and an upper bound read as between",
		[
			["p_nom", ">", "100"],
			["p_nom", "<=", "1000"],
		],
		"Installed capacity by carrier with p nom between 100 MW and 1 GW",
	],
	[
		"1,000 MW and above reads in GW to one decimal",
		[["p_nom", ">=", "1,520"]],
		"Installed capacity by carrier with p nom at least 1.5 GW",
	],
	[
		"a second number clause drops with and joins with and",
		[
			["p_nom", ">", "100"],
			["bus.v_nom", "=", "380"],
		],
		"Installed capacity by carrier with p nom over 100 MW and bus v nom of 380 kV",
	],
	[
		"any other text field says where it is one or another",
		[["control", "in", "PV", "PQ"]],
		"Installed capacity by carrier where control is PV or PQ",
	],
	[
		"clauses follow carrier, other text, bus, through a reference, number, then yes/no",
		[
			["p_nom_extendable", "in", "False"],
			["p_nom", "<", "50"],
			["bus.country", "in", "DE"],
			["bus", "in", "b1"],
			["control", "in", "PV"],
			["carrier", "in", "solar"],
		],
		"Installed capacity by carrier for solar, where control is PV, at 1 bus, where bus country is DE, with p nom under 50 MW, where p nom extendable is no",
	],
	[
		"consecutive where clauses share one where",
		[
			["p_nom_extendable", "in", "True"],
			["bus.country", "in", "DE"],
			["control", "in", "PV"],
		],
		"Installed capacity by carrier where control is PV, bus country is DE and p nom extendable is yes",
	],
	[
		"a run of where clauses after another clause takes one comma",
		[
			["bus.country", "in", "DE"],
			["control", "in", "PV"],
			["carrier", "in", "solar"],
		],
		"Installed capacity by carrier for solar, where control is PV and bus country is DE",
	],
	[
		"rows not applied add nothing",
		[
			["carrier", "in"],
			["p_nom", ">", ""],
			["p_nom", "<", "-"],
		],
		"Installed capacity by carrier",
	],
])("the title: %s", (_, rows, expected) => {
	// Act
	const written = title(filtered(rows));

	// Assert
	expect(written).toBe(expected);
});

test.each<[FilterConditionOperator, string]>([
	[">=", "at least"],
	["<", "under"],
	["<=", "at most"],
	["=", "of"],
	["!=", "other than"],
])("the title: a number row on %s says %s", (operator, words) => {
	// Act
	const written = title(filtered([["p_nom", operator, "100"]]));

	// Assert
	expect(written).toBe(
		`Installed capacity by carrier with p nom ${words} 100 MW`,
	);
});

test("the title: in or mode the clauses read where …, or …", () => {
	// Act
	const written = title(
		filtered(
			[
				["p_nom_extendable", "in", "True"],
				["carrier", "in", "nuclear"],
			],
			"any",
		),
	);

	// Assert
	expect(written).toBe(
		"Installed capacity by carrier where carrier is nuclear, or p nom extendable is yes",
	);
});

test("the title: a customised card writes its own title before the clauses", () => {
	// Act
	const written = title(
		filtered([["carrier", "in", "solar"]], "all", { aggregate: "mean" }),
	);

	// Assert
	expect(written).toBe("p_nom by carrier for solar");
});

test.each<[string, Rows, ChartSettings["filter"]["match"], string | undefined]>(
	[
		[
			"counts what each row keeps",
			[
				["carrier", "in", "solar", "onwind"],
				["bus.country", "in", "DE", "FR"],
			],
			"all",
			"Filtered to 2 carriers and 2 countries",
		],
		[
			"says all but for is none of",
			[["carrier", "not in", "coal", "lignite"]],
			"all",
			"Filtered to all but 2 carriers",
		],
		[
			"names a yes/no field and its answer",
			[["p_nom_extendable", "in", "True"]],
			"all",
			"Filtered to p nom extendable: yes",
		],
		[
			"says a number row's comparison",
			[
				["carrier", "in", "solar"],
				["p_nom", ">", "100"],
				["p_nom", "<=", "1000"],
			],
			"all",
			"Filtered to 1 carrier, p nom over 100 MW and p nom at most 1 GW",
		],
		[
			"reads Any of in or mode",
			[
				["carrier", "in", "solar", "onwind"],
				["bus.country", "in", "DE"],
			],
			"any",
			"Any of: 2 carriers and 1 bus country",
		],
		["is left out with no row applied", [["carrier", "in"]], "all", undefined],
	],
)("the caption's filter line %s", (_, rows, match, expected) => {
	// Act
	const line = filterCaption(i18n, filtered(rows, match), WORDS);

	// Assert
	expect(line).toBe(expected);
});

test("a card sends the rows applied as its filter, for its own type", () => {
	// Arrange
	const settings = filtered(
		[
			["carrier", "in", "solar"],
			["control", "in"],
			["p_nom", ">", "1,000"],
			["p_nom", "<", ""],
		],
		"any",
	);

	// Act
	const query = valueQuery(settings, "pypsa");

	// Assert
	expect(query.filter).toEqual({
		component_type: "Generator",
		match: "any",
		conditions: [
			{ key: "carrier", operator: "in", values: ["solar"] },
			{ key: "p_nom", operator: ">", values: ["1000"] },
		],
	});
});

test("a card with no row applied sends no filter", () => {
	// Act
	const query = valueQuery(filtered([["carrier", "in"]]), "pypsa");

	// Assert
	expect(query).not.toHaveProperty("filter");
});

test("filters do not make a preset customised", () => {
	// Act
	const customised = isCustomised(
		filtered([["carrier", "in", "solar"]]),
		CHARTS,
	);

	// Assert
	expect(customised).toBe(false);
});

test.each<[string, Rows, string]>([
	[
		"a bus field of any name counts buses",
		[["bus0", "in", "a", "b"]],
		"Line capacity at 2 buses",
	],
	["one bus is a bus", [["bus0", "in", "a"]], "Line capacity at 1 bus"],
])("the title: %s", (_, rows, expected) => {
	// Act
	const written = title(filtered(rows, "all", line()));

	// Assert
	expect(written).toBe(expected);
});

function line(): Partial<ChartSettings> {
	const { id: _, ...rest } = preset("line-capacity");
	return rest;
}

test("the caption counts buses by a bus field of any name", () => {
	// Act
	const caption = filterCaption(
		i18n,
		filtered([["bus0", "not in", "a", "b"]], "all", line()),
		WORDS,
	);

	// Assert
	expect(caption).toBe("Filtered to all but 2 buses");
});

test.each<[string, Rows, string]>([
	[
		"a bus row counts its buses",
		[
			["carrier", "in", "nuclear"],
			["bus", "in", "b1", "b2"],
		],
		"Installed capacity by carrier where carrier is nuclear, or bus at 2 buses",
	],
	[
		"is none of names up to two left out",
		[
			["carrier", "not in", "coal", "lignite"],
			["p_nom_extendable", "in", "True"],
		],
		"Installed capacity by carrier where carrier is not coal or lignite, or p nom extendable is yes",
	],
	[
		"is none of counts three left out or more",
		[
			["carrier", "not in", "coal", "lignite", "oil"],
			["p_nom_extendable", "in", "True"],
		],
		"Installed capacity by carrier where carrier is not one of 3 carriers, or p nom extendable is yes",
	],
	[
		"a number row says is before its comparison",
		[
			["p_nom", ">", "100"],
			["p_nom_extendable", "in", "True"],
		],
		"Installed capacity by carrier where p nom is over 100 MW, or p nom extendable is yes",
	],
	[
		"an equals row says is and its number",
		[
			["p_nom", "=", "100"],
			["carrier", "in", "solar"],
		],
		"Installed capacity by carrier where carrier is solar, or p nom is 100 MW",
	],
])("the title in or mode: %s", (_, rows, expected) => {
	// Act
	const written = title(filtered(rows, "any"));

	// Assert
	expect(written).toBe(expected);
});

test("a card that is not one component type keeps its rows but applies none", () => {
	// Arrange
	const settings = filtered([["carrier", "in", "solar"]], "all", {
		componentType: "StorageUnit",
		value: {
			id: "measure:optimal_energy_capacity()",
			name: "Optimal energy capacity",
			expression: "optimal_energy_capacity()",
			unit: null,
		},
	});

	// Act
	const query = valueQuery(settings, "pypsa");
	const written = title(settings);
	const caption = filterCaption(i18n, settings, WORDS);

	// Assert
	expect(query).not.toHaveProperty("filter");
	expect(written).not.toContain("solar");
	expect(caption).toBeUndefined();
});

test("a row can keep the components with no value", () => {
	// Arrange
	const settings = filtered([["carrier", "in", null]]);

	// Act
	const query = valueQuery(settings, "pypsa");
	const written = title(settings);

	// Assert
	expect(query.filter?.conditions).toEqual([
		{ key: "carrier", operator: "in", values: [null] },
	]);
	expect(written).toBe("Installed capacity by carrier for no carrier");
});

test.each([
	["a number too large to be finite", `1${"0".repeat(309)}`],
	["a comma that is not a thousands separator", "1,5"],
])("a number row is not applied with %s", (_, typed) => {
	// Act
	const query = valueQuery(filtered([["p_nom", ">", typed]]), "pypsa");

	// Assert
	expect(query).not.toHaveProperty("filter");
});

test("a number row sends thousands separators away and keeps its decimals", () => {
	// Act
	const query = valueQuery(filtered([["p_nom", ">", "1,000.5"]]), "pypsa");

	// Assert
	expect(query.filter?.conditions?.[0]?.values).toEqual(["1000.5"]);
});

test("the title keeps a small number's precision", () => {
	// Act
	const written = title(filtered([["p_nom", ">", "0.0001"]]));

	// Assert
	expect(written).toBe(
		"Installed capacity by carrier with p nom over 0.0001 MW",
	);
});

test("a measure of one type applies the card's rows", () => {
	// Arrange
	const settings = {
		...preset("generation-share"),
		filter: filtered([["carrier", "in", "solar"]]).filter,
	};

	// Act
	const query = valueQuery(settings, "pypsa");

	// Assert
	expect(query.filter?.component_type).toBe("Generator");
});

test.each<[string, string]>([
	["one named component", 'Generator["g1"].p_nom'],
	["one component named by its name", 'Generator[name="g1"].p_nom'],
	["one named component, after a space", 'Generator ["g1"].p_nom'],
])("a formula that reads only %s applies no row", (_, expression) => {
	// Arrange
	const settings = filtered([["carrier", "in", "solar"]], "all", {
		value: { id: `formula:${expression}`, name: "f", expression, unit: null },
	});

	// Act
	const query = valueQuery(settings, "pypsa");
	const written = title(settings);

	// Assert
	expect(query).not.toHaveProperty("filter");
	expect(written).not.toContain("solar");
});

test("a formula that reads a named component beside the whole type applies its rows", () => {
	// Arrange
	const expression = 'Generator.p_nom - Generator["g1"].p_nom';
	const settings = filtered([["carrier", "in", "solar"]], "all", {
		value: { id: `formula:${expression}`, name: "f", expression, unit: null },
	});

	// Act
	const query = valueQuery(settings, "pypsa");

	// Assert
	expect(query.filter?.component_type).toBe("Generator");
});

test.each<[string, Rows, string, string]>([
	[
		"no bus alone",
		[["bus0", "in", null]],
		"Line capacity with no bus",
		"Filtered to no bus",
	],
	[
		"buses and no bus",
		[["bus0", "in", "a", "b", null]],
		"Line capacity at 2 buses or no bus",
		"Filtered to 2 buses or no bus",
	],
	[
		"no bus left out",
		[["bus0", "not in", null]],
		"Line capacity with any bus",
		"Filtered to all with any bus",
	],
	[
		"a bus and no bus left out",
		[["bus0", "not in", "a", null]],
		"Line capacity, excluding 1 bus and no bus",
		"Filtered to all but 1 bus and no bus",
	],
])("a bus row with %s says so", (_, rows, written, caption) => {
	// Arrange
	const settings = filtered(rows, "all", line());

	// Act
	const said = [title(settings), filterCaption(i18n, settings, WORDS)];

	// Assert
	expect(said).toEqual([written, caption]);
});

test.each<[ChartSettings["filter"]["match"], string, string]>([
	[
		"all",
		"Line capacity from bus at 2 buses, to bus at 3 buses",
		"Filtered to from bus at 2 buses and to bus at 3 buses",
	],
	[
		"any",
		"Line capacity where from bus at 2 buses, or to bus at 3 buses",
		"Any of: from bus at 2 buses and to bus at 3 buses",
	],
])(
	"two bus rows in %s mode each say which end they are",
	(match, written, caption) => {
		// Arrange
		const settings = filtered(
			[
				["bus0", "in", "a", "b"],
				["bus1", "in", "c", "d", "e"],
			],
			match,
			line(),
		);

		// Act
		const said = [title(settings), filterCaption(i18n, settings, WORDS)];

		// Assert
		expect(said).toEqual([written, caption]);
	},
);

test("the title keeps a tiny number from reading as 0", () => {
	// Act
	const written = title(filtered([["p_nom", ">", "0.000000000000000000001"]]));

	// Assert
	expect(written).toBe(
		"Installed capacity by carrier with p nom over 0.000000000000000000001 MW",
	);
});

test.each<[string, ChartSettings["filter"]["match"], string, string]>([
	[
		"and",
		"all",
		"Line capacity where from bus country is DE and to bus country is FR",
		"Filtered to 1 from bus country and 1 to bus country",
	],
	[
		"or",
		"any",
		"Line capacity where from bus country is DE, or to bus country is FR",
		"Any of: 1 from bus country and 1 to bus country",
	],
])(
	"in %s mode, rows through two ends to one field say which end they are",
	(_, match, written, caption) => {
		// Arrange
		const settings = filtered(
			[
				["bus0.country", "in", "DE"],
				["bus1.country", "in", "FR"],
			],
			match,
			line(),
		);

		// Act
		const said = [title(settings), filterCaption(i18n, settings, WORDS)];

		// Assert
		expect(said).toEqual([written, caption]);
	},
);

test("rows left out through two ends to one field say which end they are", () => {
	// Arrange
	const settings = filtered(
		[
			["bus0.country", "not in", "DE"],
			["bus1.country", "not in", "FR"],
		],
		"all",
		line(),
	);

	// Act
	const written = title(settings);

	// Assert
	expect(written).toBe(
		"Line capacity where from bus country is not DE and to bus country is not FR",
	);
});

test("one row in or mode reads as a row in and mode", () => {
	// Arrange
	const settings = filtered([["carrier", "in", "solar"]], "any");

	// Act
	const said = [title(settings), filterCaption(i18n, settings, WORDS)];

	// Assert
	expect(said).toEqual([
		"Installed capacity by carrier for solar",
		"Filtered to 1 carrier",
	]);
});

test.each<[string, string, string]>([
	[
		"carrier",
		"Installed capacity by carrier for no carrier",
		"Filtered to no carrier",
	],
	[
		"control",
		"Installed capacity by carrier where control has no value",
		"Filtered to no control",
	],
])(
	"a %s row of no value alone says so in the title and the caption",
	(key, written, caption) => {
		// Arrange
		const settings = filtered([[key, "in", null]]);

		// Act
		const said = [title(settings), filterCaption(i18n, settings, WORDS)];

		// Assert
		expect(said).toEqual([written, caption]);
	},
);

test("the caption says the end of a row whose noun another row shares", () => {
	// Act
	const caption = filterCaption(
		i18n,
		filtered([
			["carrier", "in", "solar", "onwind"],
			["bus.carrier", "in", "AC"],
		]),
		WORDS,
	);

	// Assert
	expect(caption).toBe("Filtered to 2 carriers and 1 bus carrier");
});

test("the caption says the end of a row leaving out only no value when another row shares its noun", () => {
	// Act
	const caption = filterCaption(
		i18n,
		filtered([
			["carrier", "in", "solar"],
			["bus.carrier", "not in", null],
		]),
		WORDS,
	);

	// Assert
	expect(caption).toBe("Filtered to 1 carrier and all with any bus carrier");
});

const CONSTRUCTOR: MeasureDescription = {
	name: "constructor",
	arguments: ["components?"],
	description: "A measure named like a property every object inherits.",
	unit: "MWh",
	dimensions: ["components"],
	component_types: null,
};

test("a built-in named like an inherited property is readable and offered", () => {
	// Arrange
	const generator: ComponentTypeDescription = {
		...getGetFrameworkComponentTypeResponseMock(),
		component_type: "Generator",
		fields: [],
	};

	// Act
	const readable = readableMeasures([], [CONSTRUCTOR]);
	const groups = valueChoices(
		i18n,
		{},
		"Generator",
		[generator],
		readable,
		new Set(["constructor"]),
		[],
		true,
		[],
	);

	// Assert
	expect(readable).toEqual([CONSTRUCTOR]);
	expect(
		groups.flatMap(({ items }) =>
			items.map(({ formula }) => formula.expression),
		),
	).toEqual(["constructor(Generator)"]);
});

// Every card checks and captions its formula on every render, and a dashboard draws
// every card again on each change: parsing each formula each time held the page.
test("a formula is parsed once, however often the charts that read it are checked", () => {
	// Arrange
	const chart = preset("availability", {
		componentType: "Link",
		value: {
			id: "statistic:once",
			name: "once",
			expression: "Link.p_nom_once",
			unit: null,
		},
	});

	// Act
	for (let render = 0; render < 3; render++) {
		availableCharts([chart], true, [], []);
		readsResults("Link.p_nom_once", []);
	}

	// Assert
	expect(
		parses.names.filter((each) => each === "Link.p_nom_once"),
	).toHaveLength(1);
	expect(
		parses.calls.filter((each) => each === "Link.p_nom_once"),
	).toHaveLength(1);
});

test.each([
	[
		"the first heading",
		"Intro line\n\n## **Key** findings\n\n# Later",
		"Key findings",
	],
	[
		"the first line where there is no heading",
		"\n\n- [x] See [the *plan*](https://example.org)",
		"See the plan",
	],
	["nothing for an empty card", "  \n", ""],
])(
	"a Markdown card is named by %s, without its Markdown",
	(_, markdown, name) => {
		expect(markdownName(markdown)).toBe(name);
	},
);

test("a Markdown card's name is cut to 80 characters with an ellipsis", () => {
	// Act
	const name = markdownName(`# ${"a".repeat(100)}`);

	// Assert
	expect([...name]).toHaveLength(80);
	expect(name.endsWith("a…")).toBe(true);
});

test("the drop line sits in the gap the dragged tab would land in", () => {
	// Arrange
	const ids = ["overview", "dispatch", "storage"];
	const sides = (id: string, at: number) =>
		ids.map((each) => dropLineSide(ids, { id, at }, each));

	// Act and assert
	expect(sides("dispatch", 2)).toEqual([undefined, undefined, "end"]);
	expect(sides("dispatch", 0)).toEqual(["start", undefined, undefined]);
	expect(sides("overview", 1)).toEqual([undefined, "end", undefined]);
	expect(sides("storage", 1)).toEqual(["end", undefined, undefined]);
	expect(dropLineSide(ids, undefined, "overview")).toBeUndefined();
});

test("a reference field's plural is its type's, not its own name's", () => {
	// Act
	const [own] = filterFields("Line", DESCRIPTIONS);

	// Assert
	expect(own?.fields.find(({ key }) => key === "bus0")).toMatchObject({
		noun: "from bus",
		plural: "buses",
	});
});
