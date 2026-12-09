import type { Panel } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import { tableGridFilters } from "@/features/visualisation/cards";
import type { Card, TableCard } from "@/features/visualisation/model";
import {
	defaultCards,
	presetContent,
	readPanel,
	readView,
	startingViews,
	writePanel,
	writeView,
} from "@/features/visualisation/views";
import {
	CHART_PRESETS,
	METRIC_PRESETS,
	OBJECTIVE_CARD,
	OVERVIEW_CARDS,
	PRESETS,
	presetCard,
	RESULTS_CARDS,
	TABLE_PRESETS,
} from "@/test/dashboards";

const CARDS: Card[] = [
	presetCard("dispatch", {
		facet: "bus",
		x_limit: "all",
		filter: {
			component_type: "Generator",
			match: "any",
			conditions: [{ key: "carrier", operator: "in", values: ["wind", null] }],
		},
	}),
	{
		kind: "chart",
		id: "blank",
		cols: 6,
		rows: 7,
		preset: null,
		result: false,
		component_type: "",
		value: null,
		x: "",
		colour: null,
		facet: null,
		aggregate: "sum",
		resolution: "as-modelled",
		type: "column",
		x_limit: "largest",
		filter: null,
	},
	{
		kind: "table",
		id: "table",
		cols: 12,
		rows: 8,
		title: null,
		component_type: "Generator",
		group_by: "carrier",
		columns: [
			{
				id: "a",
				name: "p_nom",
				expression: "Generator.p_nom",
				unit: "MW",
			},
			{ id: "b", name: "Supply", expression: "supply(Generator)", unit: null },
		],
		sort: { column: 1, descending: true },
		total: true,
		filter: null,
		row_filter: [
			{ column: "a", operator: ">", values: ["10"] },
			{ column: "b", operator: "<", values: ["5"] },
		],
	},
	{
		kind: "table",
		id: "one-column",
		cols: 6,
		rows: 4,
		title: "Capacity",
		component_type: "Generator",
		group_by: "component",
		columns: [
			{ id: "a", name: "p_nom", expression: "Generator.p_nom", unit: null },
		],
		sort: null,
		total: false,
		filter: null,
	},
	OBJECTIVE_CARD,
	{ ...(METRIC_PRESETS[0]?.card as Card), id: "co2" },
	{
		kind: "markdown",
		id: "note",
		cols: 4,
		rows: 3,
		markdown: "# Read me\n\n- Weekly.",
	},
	{
		kind: "map",
		id: "flow",
		cols: 12,
		rows: 14,
		title: null,
		branches: { view: "power-flow" },
		buses: {
			component_type: "Generator",
			value: { view: "generation" },
			aggregate: "mean",
		},
	},
	{
		kind: "map",
		id: "own",
		cols: 8,
		rows: 8,
		title: "Line ratio",
		branches: {
			formula: {
				id: "formula:Line.p0 / Line.s_nom",
				name: "Line ratio",
				expression: "Line.p0 / Line.s_nom",
				unit: null,
			},
		},
		buses: null,
	},
];

test("each kind of card reads back from its panel as it was written", () => {
	// Act
	const read = CARDS.map((card) => readPanel(writePanel(card)));

	// Assert
	expect(read).toEqual(CARDS);
});

test("a map card is stored with no query and its layers in its display", () => {
	// Act
	const panel = writePanel(CARDS.at(-2) as Card);

	// Assert
	expect(panel).toEqual({
		id: "flow",
		query: null,
		display: {
			v: 1,
			kind: "map",
			cols: 12,
			rows: 14,
			title: null,
			branches: { view: "power-flow" },
			buses: {
				component_type: "Generator",
				view: "generation",
				aggregate: "mean",
			},
		},
	});
});

test("a map card naming a view this build does not know reads as one that cannot be drawn", () => {
	// Arrange
	const panel = writePanel(CARDS.at(-2) as Card);

	// Act
	const read = readPanel({
		...panel,
		display: { ...(panel.display as object), branches: { view: "voltage" } },
	});

	// Assert
	expect(read.kind).toBe("unreadable");
});

test("a stored map card with a bus component but no value reads with no bus layer", () => {
	// Arrange
	const panel = writePanel(CARDS.at(-2) as Card);

	// Act
	const read = readPanel({
		...panel,
		display: {
			...(panel.display as object),
			buses: { component_type: "Generator", view: null, aggregate: "sum" },
		},
	});

	// Assert
	expect(read).toMatchObject({ kind: "map", buses: null });
});

test("a treemap card reads back as a treemap", () => {
	// Arrange
	const card = presetCard("generation-share", { type: "treemap" });

	// Act
	const read = readPanel(writePanel(card));

	// Assert
	expect(read).toEqual(card);
});

test("a cell off the grid reads as none", () => {
	// Arrange
	const [card] = CARDS;
	const panel = writePanel({ ...(card as Card), cell: { x: 0, y: 0 } });
	const off = (cell: unknown) =>
		readPanel({ ...panel, display: { ...panel.display, cell } }).cell;

	// Act / Assert
	expect(off({ x: 0, y: 2 ** 54 })).toBeUndefined();
	expect(off({ x: 12, y: 0 })).toBeUndefined();
	expect(off({ x: -1, y: 0 })).toBeUndefined();
	expect(off({ x: 11, y: 9_999 })).toEqual({ x: 11, y: 9_999 });
});

test("a card saved taller than the grid can hold reads as one that cannot be drawn", () => {
	// Arrange
	const [card] = CARDS;
	const panel = writePanel(card as Card);

	// Act
	const read = readPanel({
		...panel,
		display: { ...panel.display, rows: 2 ** 54 },
	});

	// Assert
	expect(read.kind).toBe("unreadable");
});

test("each kind of card keeps its cell on the grid through a save", () => {
	// Arrange
	const placed = CARDS.map((card, at) => ({
		...card,
		cell: { x: at, y: at * 2 },
	}));

	// Act
	const read = placed.map((card) => readPanel(writePanel(card)));

	// Assert
	expect(read).toEqual(placed);
});

test("each kind of card reads back from its panel as the server answers it, with its unset fields null", () => {
	// Act
	const read = CARDS.map((card) => {
		const panel = writePanel(card);
		return readPanel({
			...panel,
			query: panel.query && { expressions: null, filter: null, ...panel.query },
		});
	});

	// Assert
	expect(read).toEqual(CARDS);
});

test("a chart is stored as its query and a display that holds its drawing", () => {
	// Act
	const panel = writePanel(CARDS[0] as Card);

	// Assert
	expect(panel).toEqual({
		id: "dispatch",
		query: {
			component_type: "Generator",
			expression: "Generator.p",
			group_by: ["time", "carrier", "bus"],
			aggregate: "sum",
			filter: {
				component_type: "Generator",
				match: "any",
				conditions: [
					{ key: "carrier", operator: "in", values: ["wind", null] },
				],
			},
		},
		display: {
			v: 1,
			kind: "chart",
			cols: 12,
			rows: 10,
			preset: "dispatch",
			result: true,
			type: "stacked-area",
			resolution: "as-modelled",
			x_limit: "all",
			x: "time",
			colour: "carrier",
			facet: "bus",
			formula: { id: "attribute:Generator.p", name: "p", unit: null },
		},
	});
});

test("a table of several formulas sends them as expressions, and a run fact no query", () => {
	// Act
	const [table, single, fact] = [CARDS[2], CARDS[3], CARDS[4]].map((card) =>
		writePanel(card as Card),
	);

	// Assert
	expect(table?.query).toEqual({
		component_type: "Generator",
		expressions: ["Generator.p_nom", "supply(Generator)"],
		group_by: ["carrier"],
		filter: null,
	});
	expect(single?.query).toEqual({
		component_type: "Generator",
		expression: "Generator.p_nom",
		group_by: ["component"],
		filter: null,
	});
	expect(fact).toEqual({
		id: "objective",
		query: null,
		display: {
			v: 1,
			kind: "metric",
			cols: 3,
			rows: 2,
			label: "Objective",
			trend: false,
			fact: "objective",
		},
	});
});

test("a table's old column conditions, marked as the grid's or not, read back as grid filters without the mark", () => {
	// Arrange
	const panel = writePanel(CARDS[2] as Card);
	const display = {
		...panel.display,
		row_filter: [
			{ column: "a", operator: ">", values: ["10"] },
			{ column: "b", operator: "<", values: ["5"], grid: true },
		],
	};

	// Act
	const read = readPanel({ ...panel, display }) as TableCard;

	// Assert
	expect(read.row_filter).toEqual([
		{ column: "a", operator: ">", values: ["10"] },
		{ column: "b", operator: "<", values: ["5"] },
	]);
	expect(tableGridFilters(read)).toEqual({
		a: { filterType: "number", type: "greaterThan", filter: 10 },
		b: { filterType: "number", type: "lessThan", filter: 5 },
	});
});

const unreadable: [string, Panel][] = [
	[
		"a newer display",
		{
			id: "p",
			query: null,
			display: { v: 2, kind: "text", cols: 4, rows: 3, heading: "Later" },
		},
	],
	[
		"a kind this build does not know",
		{
			id: "p",
			query: null,
			display: { v: 1, kind: "map", cols: 6, rows: 5, title: "Buses" },
		},
	],
	["no display at all", { id: "p", query: null, display: {} }],
	[
		"a width off the grid",
		{
			id: "p",
			query: null,
			display: { v: 1, kind: "text", cols: 5, rows: 3, heading: "", note: "" },
		},
	],
	[
		"a chart with no query",
		{
			id: "p",
			query: null,
			display: (writePanel(CARDS[0] as Card).display as object) ?? {},
		},
	],
	[
		"a table with a rows filter entry that is not a condition",
		{
			...writePanel(CARDS[2] as Card),
			display: {
				...(writePanel(CARDS[2] as Card).display as object),
				row_filter: [null],
			},
		},
	],
	[
		"a table whose aggregate a table cannot draw",
		{
			...writePanel(CARDS[2] as Card),
			query: {
				...(writePanel(CARDS[2] as Card).query as object),
				aggregate: "count",
			},
		},
	],
	[
		"a table whose columns do not match its formulas",
		{
			...writePanel(CARDS[2] as Card),
			query: { expression: "Generator.p_nom", group_by: ["carrier"] },
		},
	],
	[
		"a chart with no formula whose query holds several",
		{
			id: "p",
			query: {
				component_type: "Generator",
				expressions: ["Generator.p_nom", "Generator.p_nom_opt"],
				group_by: ["carrier"],
			},
			display: {
				...(writePanel(CARDS[0] as Card).display as object),
				formula: null,
			},
		},
	],
	[
		"a chart with no formula whose query holds one",
		{
			id: "p",
			query: {
				component_type: "Generator",
				expression: "Generator.p_nom",
				group_by: ["carrier"],
			},
			display: {
				...(writePanel(CARDS[0] as Card).display as object),
				formula: null,
			},
		},
	],
	[
		"a table grouped by two keys",
		{
			...writePanel(CARDS[2] as Card),
			query: {
				...writePanel(CARDS[2] as Card).query,
				group_by: ["carrier", "bus"],
			},
		},
	],
	[
		"a text card, which no build stores now",
		{
			id: "p",
			query: null,
			display: {
				v: 1,
				kind: "text",
				cols: 12,
				rows: 1,
				heading: "Notes",
				note: "",
			},
		},
	],
	[
		"a Markdown card whose Markdown is not a string",
		{
			id: "p",
			query: null,
			display: { v: 1, kind: "markdown", cols: 12, rows: 1, markdown: 7 },
		},
	],
	[
		"a metric with a mistyped label",
		{
			id: "p",
			query: null,
			display: {
				v: 1,
				kind: "metric",
				cols: 3,
				rows: 2,
				label: 7,
				trend: false,
				fact: "objective",
			},
		},
	],
];

test("a Markdown panel reads and writes back unchanged", () => {
	// Arrange
	const panel: Panel = {
		id: "p",
		query: null,
		display: { v: 1, kind: "markdown", cols: 6, rows: 1, markdown: "# Hi" },
	};

	// Act
	const card = readPanel(panel);

	// Assert
	expect(card).toEqual({
		kind: "markdown",
		id: "p",
		cols: 6,
		rows: 1,
		markdown: "# Hi",
	});
	expect(writePanel(card)).toEqual(panel);
});

test.each(unreadable)(
	"%s reads as a card that cannot be drawn and is written back unchanged",
	(_, panel) => {
		// Act
		const card = readPanel(panel);

		// Assert
		expect(card.kind).toBe("unreadable");
		expect(writePanel(card)).toEqual(panel);
	},
);

test("a card that cannot be drawn keeps its place and the label it names", () => {
	// Act
	const card = readPanel(unreadable[1]?.[1] as Panel);

	// Assert
	expect(card).toEqual(
		expect.objectContaining({ cols: 6, rows: 5, label: "Buses" }),
	);
});

test("a chart saved with the retired Others as one bar reads as its largest groups", () => {
	// Arrange
	const panel = writePanel(CARDS[0] as Card);

	// Act
	const card = readPanel({
		...panel,
		display: { ...(panel.display as object), x_limit: "other" },
	});

	// Assert
	expect(card).toEqual(expect.objectContaining({ x_limit: "largest" }));
});

test("a view keeps its need for results and its starting layout in its display", () => {
	// Arrange
	const dashboard = {
		name: "Results",
		needs_results: true,
		layout: "results",
		cards: [OBJECTIVE_CARD],
	};

	// Act
	const written = writeView(dashboard);
	const read = readView({ id: "v1", revision: "r1", ...written });

	// Assert
	expect(written.display).toEqual({
		v: 1,
		needs_results: true,
		layout: "results",
	});
	expect(read).toEqual({ id: "v1", revision: "r1", ...dashboard });
	expect(
		readView({
			id: "v2",
			revision: "r1",
			name: "Old",
			display: {},
			panels: [],
		}),
	).toEqual(
		expect.objectContaining({ needs_results: false, layout: null, cards: [] }),
	);
});

test("a display of a version this build does not read is written back as it came", () => {
	// Arrange
	const display = { v: 2, needs_results: true, layout: "results", wide: true };

	// Act
	const read = readView({
		id: "v1",
		revision: "r1",
		name: "Results",
		display,
		panels: [],
	});
	const written = writeView({ ...read, name: "Renamed" });

	// Assert
	expect(written.display).toEqual(display);
});

test.each(
	[...CHART_PRESETS, ...METRIC_PRESETS, ...TABLE_PRESETS].map((each) => [
		each.id,
		each,
	]),
)("the %s preset is added as it was drawn before", (id, { card }) => {
	// Arrange
	const preset = PRESETS.find((each) => each.id === id);
	if (!preset) throw new Error(`no preset ${id}`);

	// Act
	const content = presetContent(preset);

	// Assert
	expect(content).toEqual(card);
});

test("a preset this build does not know is added as a chart of its query", () => {
	// Act
	const [overTime, byCarrier] = [["time", "carrier"], ["carrier"]].map(
		(group_by) =>
			presetContent({
				id: "hydro-inflow",
				title: "Hydro inflow",
				query: {
					component_type: "StorageUnit",
					expression: "StorageUnit.inflow * 2",
					group_by,
					aggregate: "mean",
				},
			}),
	);

	// Assert
	expect(overTime).toEqual(
		expect.objectContaining({
			kind: "chart",
			cols: 12,
			rows: 10,
			type: "line",
			result: false,
			x: "time",
			colour: "carrier",
			aggregate: "mean",
			value: {
				id: "calculated:hydro-inflow",
				name: "Hydro inflow",
				expression: "StorageUnit.inflow * 2",
				unit: null,
			},
		}),
	);
	expect(byCarrier).toEqual(
		expect.objectContaining({
			cols: 12,
			rows: 8,
			type: "column",
			colour: null,
		}),
	);
});

test("a preset of several formulas is added as a table of a column for each, in order", () => {
	// Act
	const content = presetContent({
		id: "storage-by-carrier",
		title: "Storage by carrier",
		query: {
			component_type: "StorageUnit",
			expressions: [
				"StorageUnit.p_nom",
				"StorageUnit.p_nom * StorageUnit.max_hours",
			],
			group_by: ["carrier"],
			aggregate: "sum",
		},
	});

	// Assert
	expect(content).toEqual(
		expect.objectContaining({
			kind: "table",
			title: null,
			group_by: "carrier",
			sort: null,
			total: false,
			columns: [
				expect.objectContaining({
					name: "Power",
					expression: "StorageUnit.p_nom",
				}),
				expect.objectContaining({
					name: "Energy",
					unit: "MWh",
					expression: "StorageUnit.p_nom * StorageUnit.max_hours",
				}),
			],
		}),
	);
	expect(content).not.toHaveProperty("aggregate");
});

test("a table preset of means keeps its aggregate through a save", () => {
	// Arrange
	const preset = PRESETS.find(({ id }) => id === "generator-assumptions");
	if (!preset) throw new Error("no generator-assumptions preset");
	const content = presetContent(preset);

	// Act
	const panel = writePanel({ ...content, id: "assumptions" } as Card);

	// Assert
	expect(panel.query?.aggregate).toBe("mean");
	expect(readPanel(panel)).toEqual({ ...content, id: "assumptions" });
});

test("a preset whose aggregate a chart cannot draw is not offered", () => {
	// Act
	const content = presetContent({
		id: "generator-count",
		title: "Generators",
		query: {
			component_type: "Generator",
			expression: "Generator.p_nom",
			group_by: ["carrier"],
			aggregate: "count",
		},
	});

	// Assert
	expect(content).toBeUndefined();
});

test("a PyPSA network starts with Overview and Results as they were drawn before", () => {
	// Act
	const views = startingViews("pypsa", PRESETS);

	// Assert
	expect(
		views.map(({ id, name, needs_results, layout, revision }) => ({
			id,
			name,
			needs_results,
			layout,
			revision,
		})),
	).toEqual([
		{
			id: "default",
			name: "Overview",
			needs_results: false,
			layout: "default",
			revision: "",
		},
		{
			id: "results",
			name: "Results",
			needs_results: true,
			layout: "results",
			revision: "",
		},
	]);
	expect(views[0]?.cards).toEqual(OVERVIEW_CARDS);
	expect(views[1]?.cards).toEqual(RESULTS_CARDS);
	expect(startingViews("PyPSA", PRESETS)).toBe(views);
});

test("a starting layout draws a card at its size, type, trend, sort and total", () => {
	// Act
	const [overview, results] = startingViews("pypsa", PRESETS);
	const card = (cards: Card[] | undefined, id: string) =>
		cards?.find((each) => each.id === id);

	// Assert
	expect(card(overview?.cards, "total-capacity")).toEqual(
		expect.objectContaining({ kind: "metric", cols: 3, rows: 2 }),
	);
	expect(card(overview?.cards, "storage-by-carrier")).toEqual(
		expect.objectContaining({
			kind: "table",
			cols: 6,
			rows: 6,
			sort: { column: 1, descending: true },
			total: true,
		}),
	);
	expect(card(results?.cards, "objective")).toEqual(
		expect.objectContaining({ cols: 3, rows: 3 }),
	);
	expect(card(results?.cards, "co2")).toEqual(
		expect.objectContaining({ cols: 3, rows: 3, trend: true }),
	);
	expect(card(results?.cards, "generation-by-bus")).toEqual(
		expect.objectContaining({
			cols: 12,
			rows: 14,
			x: "time",
			colour: "carrier",
			facet: "bus",
		}),
	);
	expect(card(results?.cards, "generation-by-carrier")).toEqual(
		expect.objectContaining({
			cols: 12,
			sort: { column: 2, descending: true },
			total: true,
		}),
	);
	expect(
		defaultCards("pypsa", PRESETS, true).map(({ id, cols, rows }) => [
			id,
			cols,
			rows,
		]),
	).toEqual(results?.cards.map(({ id, cols, rows }) => [id, cols, rows]));
});

test("a preset the server does not offer is left out of a starting view", () => {
	// Act
	const [overview] = startingViews(
		"pypsa",
		PRESETS.filter(({ id }) => id !== "demand-by-bus"),
	);

	// Assert
	expect(overview?.cards.map(({ id }) => id)).toEqual(
		OVERVIEW_CARDS.map(({ id }) => id).filter((id) => id !== "demand-by-bus"),
	);
	expect(
		startingViews(
			"pypsa",
			PRESETS.filter(({ id }) => id !== "co2"),
		)[1]?.cards.map(({ id }) => id),
	).toEqual(RESULTS_CARDS.map(({ id }) => id).filter((id) => id !== "co2"));
});

test("a Calliope network starts with an empty Overview and its run's objective and solve time", () => {
	// Act
	const views = startingViews("calliope", []);

	// Assert
	expect(views.map(({ name, cards }) => [name, cards])).toEqual([
		["Overview", []],
		[
			"Results",
			[
				OBJECTIVE_CARD,
				{
					...OBJECTIVE_CARD,
					id: "solve-time",
					label: "Solve time",
					source: { kind: "run_fact", name: "solve_seconds" },
				},
			],
		],
	]);
	expect(defaultCards("calliope", [], false)).toEqual([]);
});
