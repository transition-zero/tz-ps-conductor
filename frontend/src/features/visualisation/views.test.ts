import type { Panel } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import { openingWindow, timeQuery } from "@/components/chart";
import { settingsOf, tableGridFilters } from "@/features/visualisation/cards";
import { FACET_LIMIT, GROUPS_KEPT } from "@/features/visualisation/constants";
import type {
	Card,
	ChartCard,
	TableCard,
} from "@/features/visualisation/model";
import { writePanel, writeView } from "@/features/visualisation/saved-views";
import { valueQuery } from "@/features/visualisation/utils";
import {
	presetContent,
	readPanel,
	readStartingViews,
	readView,
	startingCards,
} from "@/features/visualisation/views";
import {
	CHART_PRESETS,
	METRIC_PRESETS,
	OBJECTIVE_CARD,
	OVERVIEW_CARDS,
	PRESETS,
	presetCard,
	RESULTS_CARDS,
	STARTING_VIEWS,
	TABLE_PRESETS,
} from "@/test/dashboards";

// Most of these tests read a panel back, which no window takes part in.
const panelOf = (card: Card, period: readonly string[] = []) =>
	writePanel(card, period);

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
	const read = CARDS.map((card) => readPanel(panelOf(card)));

	// Assert
	expect(read).toEqual(CARDS);
});

test("a map card is stored with no query and its layers in its display", () => {
	// Act
	const panel = panelOf(CARDS.at(-2) as Card);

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
	const panel = panelOf(CARDS.at(-2) as Card);

	// Act
	const read = readPanel({
		...panel,
		display: { ...(panel.display as object), branches: { view: "voltage" } },
	});

	// Assert
	expect(read.kind).toBe("unreadable");
});

test("a treemap card reads back as a treemap", () => {
	// Arrange
	const card = presetCard("generation-share", { type: "treemap" });

	// Act
	const read = readPanel(panelOf(card));

	// Assert
	expect(read).toEqual(card);
});

test("a cell off the grid reads as none", () => {
	// Arrange
	const [card] = CARDS;
	const panel = panelOf({ ...(card as Card), cell: { x: 0, y: 0 } });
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
	const panel = panelOf(card as Card);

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
	const read = placed.map((card) => readPanel(panelOf(card)));

	// Assert
	expect(read).toEqual(placed);
});

test("each kind of card reads back from its panel as the server answers it, with its unset fields null", () => {
	// Act
	const read = CARDS.map((card) => {
		const panel = panelOf(card);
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
	const panel = panelOf(CARDS[0] as Card);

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
			limits: { bus: { count: FACET_LIMIT } },
			split_by_sign: true,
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
		panelOf(card as Card),
	);

	// Assert
	expect(table?.query).toEqual({
		component_type: "Generator",
		expressions: ["Generator.p_nom", "supply(Generator)"],
		group_by: ["carrier"],
		filter: null,
		limits: {},
		split_by_sign: false,
	});
	expect(single?.query).toEqual({
		component_type: "Generator",
		expression: "Generator.p_nom",
		group_by: ["component"],
		filter: null,
		limits: {},
		split_by_sign: false,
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
	const panel = panelOf(CARDS[2] as Card);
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
			display: (panelOf(CARDS[0] as Card).display as object) ?? {},
		},
	],
	[
		"a table with a rows filter entry that is not a condition",
		{
			...panelOf(CARDS[2] as Card),
			display: {
				...(panelOf(CARDS[2] as Card).display as object),
				row_filter: [null],
			},
		},
	],
	[
		"a table whose aggregate a table cannot draw",
		{
			...panelOf(CARDS[2] as Card),
			query: {
				...(panelOf(CARDS[2] as Card).query as object),
				aggregate: "count",
			},
		},
	],
	[
		"a table whose columns do not match its formulas",
		{
			...panelOf(CARDS[2] as Card),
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
				...(panelOf(CARDS[0] as Card).display as object),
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
				...(panelOf(CARDS[0] as Card).display as object),
				formula: null,
			},
		},
	],
	[
		"a table grouped by two keys",
		{
			...panelOf(CARDS[2] as Card),
			query: {
				...panelOf(CARDS[2] as Card).query,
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
	expect(panelOf(card)).toEqual(panel);
});

test.each(unreadable)(
	"%s reads as a card that cannot be drawn and is written back unchanged",
	(_, panel) => {
		// Act
		const card = readPanel(panel);

		// Assert
		expect(card.kind).toBe("unreadable");
		expect(panelOf(card)).toEqual(panel);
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
	const panel = panelOf(CARDS[0] as Card);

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
	const written = writeView(dashboard, []);
	const read = readView({ id: "v1", revision: "r1", ...written });

	// Assert
	expect(written.display).toEqual({
		v: 1,
		needs_results: true,
		layout: "results",
		link_timelines: true,
	});
	expect(read).toEqual({
		id: "v1",
		revision: "r1",
		...dashboard,
		link_timelines: true,
	});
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
	const written = writeView({ ...read, name: "Renamed" }, []);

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
	const panel = panelOf({ ...content, id: "assumptions" } as Card);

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

test("a network shows the starting views the server answers, unsaved", () => {
	// Act
	const views = readStartingViews(STARTING_VIEWS);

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
});

test("the same answer reads back as the same objects", () => {
	// Arrange
	const views = readStartingViews(STARTING_VIEWS);

	// Act, Assert
	expect(readStartingViews(STARTING_VIEWS)).toBe(views);
});

test("a starting view this build does not know keeps the name the server gave it", () => {
	// Arrange
	const served = [
		{
			name: "Costs",
			display: { v: 1, needs_results: true, layout: "costs" },
			panels: [],
		},
	];

	// Act
	const [view] = readStartingViews(served);

	// Assert
	expect([view?.id, view?.name]).toEqual(["costs", "Costs"]);
});

test("Restore default puts back the cards of the starting view of the same layout", () => {
	// Arrange
	const views = readStartingViews(STARTING_VIEWS);

	// Act, Assert
	expect(startingCards(views, "results")).toEqual(RESULTS_CARDS);
	expect(startingCards(views, "default")).toEqual(OVERVIEW_CARDS);
	expect(startingCards(views, null)).toBeUndefined();
});

test("a view whose layout no starting view has has no default to put back", () => {
	// Arrange
	const views = readStartingViews(STARTING_VIEWS);

	// Act, Assert
	expect(startingCards(views, "costs")).toBeUndefined();
	expect(startingCards([], "default")).toBeUndefined();
});

test("a starting view that saves no layout does not take another view's layout as its id", () => {
	// Arrange
	const served = [
		{
			name: "Costs",
			display: { v: 1, needs_results: false, layout: "1" },
			panels: [],
		},
		{ name: "Spare", display: { v: 1, needs_results: false }, panels: [] },
	];

	// Act
	const read = readStartingViews(served);

	// Assert
	expect(new Set(read.map((view) => view.id)).size).toBe(2);
});

const HOUR = 3_600_000;
const HOURLY_YEAR = Array.from({ length: 8_760 }, (_, index) =>
	new Date(Date.parse("2030-01-01T00:00Z") + index * HOUR)
		.toISOString()
		.slice(0, 16)
		.replace("T", " "),
);

const OVER_TIME: Card = {
	kind: "chart",
	id: "over-time",
	cols: 6,
	rows: 7,
	preset: null,
	result: false,
	component_type: "Generator",
	value: {
		id: "p_nom",
		name: "Capacity",
		expression: "Generator.p_nom",
		unit: "MW",
	},
	x: "time",
	colour: "carrier",
	facet: null,
	aggregate: "sum",
	resolution: "as-modelled",
	type: "stacked-area",
	x_limit: "largest",
	filter: null,
};

const BY_CARRIER: Card = {
	...OVER_TIME,
	id: "by-carrier",
	cols: 3,
	x: "carrier",
	colour: null,
	type: "stacked-column",
};

test("a chart over time saves the window it opens on and its sign split", () => {
	// Act
	const panel = panelOf(OVER_TIME, HOURLY_YEAR);

	// Assert
	expect(panel.query).toMatchObject({
		time: { offset: 0, limit: 168 },
		limits: {},
		split_by_sign: true,
	});
});

test("a chart by a category saves the group limit its width gives, and no window", () => {
	// Act
	const panel = panelOf(BY_CARRIER, HOURLY_YEAR);

	// Assert
	expect(panel.query).toMatchObject({
		limits: { carrier: { count: GROUPS_KEPT[3] } },
		split_by_sign: true,
	});
	expect(panel.query?.time).toBeUndefined();
});

test("a chart over a network with no snapshots saves no window", () => {
	// Act
	const panel = panelOf(OVER_TIME, []);

	// Assert
	expect(panel.query?.time).toBeUndefined();
});

test("a metric card saves no window and no limits", () => {
	// Arrange
	const metric = { ...(METRIC_PRESETS[0]?.card as Card), id: "co2" };

	// Act
	const panel = panelOf(metric, HOURLY_YEAR);

	// Assert
	expect(panel.query?.time).toBeUndefined();
	expect(panel.query?.limits).toEqual({});
	expect(panel.query?.split_by_sign).toBe(false);
});

test("a chart saved with a number the user typed as 1,000 saves the 1000 its request sends", () => {
	// Arrange
	const card = presetCard("dispatch", {
		filter: {
			component_type: "Generator",
			match: "all",
			conditions: [
				{ key: "p_nom", operator: ">", values: ["1,000"] },
				{ key: "p_nom", operator: "<", values: [""] },
			],
		},
	});

	// Act
	const saved = panelOf(card, HOURLY_YEAR).query?.filter;
	const sent = valueQuery(settingsOf(card), "pypsa").filter;

	// Assert
	expect(saved?.conditions?.[0]).toEqual({
		key: "p_nom",
		operator: ">",
		values: ["1000"],
	});
	expect(saved?.conditions?.[0]).toEqual(sent?.conditions?.[0]);
	expect(saved?.conditions?.[1]).toEqual({
		key: "p_nom",
		operator: "<",
		values: [""],
	});
});

test("a saved chart panel holds the three parts the card's own request sends", () => {
	// Arrange
	const settings = settingsOf(OVER_TIME as ChartCard);

	// Act
	const panel = panelOf(OVER_TIME, HOURLY_YEAR);
	const sent = valueQuery(
		settings,
		"pypsa",
		timeQuery(
			HOURLY_YEAR,
			settings.resolution,
			openingWindow(HOURLY_YEAR),
			Number.POSITIVE_INFINITY,
		),
		FACET_LIMIT,
		GROUPS_KEPT[6],
	);

	// Assert
	expect(panel.query).toMatchObject({
		time: sent.time,
		limits: sent.limits,
		split_by_sign: sent.split_by_sign,
	});
});

test("a view with its timelines unlinked keeps them unlinked", () => {
	// Arrange
	const dashboard = {
		name: "Maps",
		needs_results: true,
		layout: null,
		link_timelines: false,
		cards: [],
	};

	// Act
	const read = readView({
		id: "v1",
		revision: "r1",
		...writeView(dashboard, []),
	});

	// Assert
	expect(read.link_timelines).toBe(false);
});
