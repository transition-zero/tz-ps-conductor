import type {
	GroupedSeries,
	GroupedValues,
	GroupKey,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import { expect, test } from "vitest";
import { calmColour } from "@/features/networks/utils";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import {
	availableCharts,
	type ChartSettings,
	carrierLooks,
	chartView,
	dataTable,
	readsResults,
	shapeOf,
} from "@/features/visualisation/utils";
import { i18n } from "@/i18n";

const PERIOD = ["2011-01-01 00:00", "2011-01-01 01:00"];

function preset(id: string, changes: Partial<ChartSettings> = {}) {
	const found = DEFAULT_CHARTS.find((chart) => chart.id === id);
	if (!found) throw new Error(`no preset ${id}`);
	return { ...found, ...changes };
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
	};
}

const view = (
	values: GroupedValues,
	settings: ChartSettings,
	carriers = carrierLooks([]),
) => chartView(i18n, values, settings, PERIOD, carriers);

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
