import { t } from "@lingui/core/macro";
import type {
	Panel,
	PanelQuery,
	StartingView,
	View,
	ViewPreset,
} from "@tz-ps-conductor/sdk/generated/model";
import { CARD_WIDTHS } from "@/features/visualisation/grid";
import {
	BRANCH_VIEWS,
	type BranchView,
	BUS_VIEWS,
	type BusView,
	type Card,
	type CardContent,
	type ChartCard,
	type ChartCardCols,
	type Dashboard,
	type Formula,
	type MapBuses,
	type MapCard,
	type MapValue,
	type MeritCard,
	type MetricCard,
	type TableCard,
	type TableRowCondition,
} from "@/features/visualisation/model";

// The version of the display this build writes. A display of another version is not
// read: a card shows that it needs a newer build, and a save writes it back unchanged.
export const DISPLAY = 1;

type Fields = Record<string, unknown>;

export const isFields = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown): value is string | null =>
	value === null || isText(value);
const oneOf =
	<T extends string>(choices: readonly T[]) =>
	(value: unknown): value is T =>
		choices.includes(value as T);

const CHART_TYPES = oneOf<ChartCard["type"]>([
	"column",
	"stacked-column",
	"bar",
	"line",
	"area",
	"stacked-area",
	"stacked-line",
	"pie",
	"treemap",
]);
const RESOLUTIONS = oneOf<ChartCard["resolution"]>([
	"as-modelled",
	"daily",
	"weekly",
	"monthly",
]);
// A chart once drew what fell outside its largest groups as one bar; it now shows its
// largest groups alone.
const RETIRED_OTHER = "other";
const X_LIMITS = oneOf<ChartCard["x_limit"]>(["largest", "all"]);
const CHART_AGGREGATES = oneOf<ChartCard["aggregate"]>([
	"sum",
	"mean",
	"max",
	"min",
]);
const TABLE_AGGREGATES = oneOf<NonNullable<TableCard["aggregate"]>>([
	"mean",
	"max",
	"min",
]);

type Named = Omit<Formula, "expression">;

const ROW_OPERATORS = oneOf<TableRowCondition["operator"]>([
	"in",
	"not in",
	">",
	">=",
	"<",
	"<=",
	"=",
	"!=",
]);
const isRowCondition = (value: unknown): value is TableRowCondition =>
	isFields(value) &&
	isText(value.column) &&
	ROW_OPERATORS(value.operator) &&
	Array.isArray(value.values) &&
	value.values.every(isTextOrNull);

const isNamed = (value: unknown): value is Named =>
	isFields(value) &&
	isText(value.id) &&
	isText(value.name) &&
	isTextOrNull(value.unit);

export const named = ({ id, name, unit }: Formula): Named => ({
	id,
	name,
	unit,
});

function readChart(display: Fields, query: PanelQuery | null) {
	const { preset, result, type, resolution, x_limit, x, colour, facet } =
		display;
	const formula = display.formula;
	if (
		query === null ||
		!isTextOrNull(preset) ||
		typeof result !== "boolean" ||
		!CHART_TYPES(type) ||
		!RESOLUTIONS(resolution) ||
		!(X_LIMITS(x_limit) || x_limit === RETIRED_OTHER) ||
		!isText(x) ||
		!isTextOrNull(colour) ||
		!isTextOrNull(facet) ||
		!(formula === null || isNamed(formula)) ||
		query.expressions != null ||
		(formula === null) !== (query.expression === undefined)
	)
		return undefined;
	const aggregate = query.aggregate ?? "sum";
	if (!CHART_AGGREGATES(aggregate)) return undefined;
	return {
		kind: "chart",
		preset,
		result,
		component_type: query.component_type ?? "",
		value:
			formula === null
				? null
				: { ...formula, expression: query.expression ?? "" },
		x,
		colour,
		facet,
		aggregate,
		resolution,
		type,
		x_limit: x_limit === RETIRED_OTHER ? "largest" : x_limit,
		filter: query.filter ?? null,
	} satisfies Omit<ChartCard, "id" | "cols" | "rows">;
}

function readTable(display: Fields, query: PanelQuery | null) {
	const { title, columns, sort, total, row_filter } = display;
	const expressions =
		query?.expressions ??
		(query?.expression === undefined ? [] : [query.expression]);
	const [group_by, ...more] = query?.group_by ?? [];
	if (
		query === null ||
		group_by === undefined ||
		more.length > 0 ||
		!isTextOrNull(title) ||
		!Array.isArray(columns) ||
		!columns.every(isNamed) ||
		columns.length !== expressions.length ||
		!(
			sort === null ||
			(isFields(sort) &&
				(sort.column === null || typeof sort.column === "number") &&
				typeof sort.descending === "boolean")
		) ||
		typeof total !== "boolean" ||
		!(
			row_filter === undefined ||
			(Array.isArray(row_filter) && row_filter.every(isRowCondition))
		) ||
		!(
			query.aggregate === undefined ||
			query.aggregate === "sum" ||
			TABLE_AGGREGATES(query.aggregate)
		)
	)
		return undefined;
	return {
		kind: "table",
		title,
		component_type: query.component_type ?? "",
		group_by,
		columns: columns.map((column, index) => ({
			...column,
			expression: expressions[index] ?? "",
		})),
		sort: sort as TableCard["sort"],
		total,
		filter: query.filter ?? null,
		...(TABLE_AGGREGATES(query.aggregate) && { aggregate: query.aggregate }),
		...(row_filter !== undefined && {
			row_filter: row_filter.map(({ column, operator, values }) => ({
				column,
				operator,
				values,
			})),
		}),
	} satisfies Omit<TableCard, "id" | "cols" | "rows">;
}

function readMetric(display: Fields, query: PanelQuery | null) {
	const { label, trend, fact, formula } = display;
	if (!isText(label) || typeof trend !== "boolean") return undefined;
	const metric = { kind: "metric", label, trend } as const;
	if (isText(fact) && query === null)
		return {
			...metric,
			source: { kind: "run_fact", name: fact },
		} satisfies Omit<MetricCard, "id" | "cols" | "rows">;
	if (!isNamed(formula) || query?.expression === undefined) return undefined;
	return {
		...metric,
		source: {
			kind: "formula",
			component_type: query.component_type ?? null,
			value: { ...formula, expression: query.expression },
			aggregate: query.aggregate ?? "sum",
			filter: query.filter ?? null,
		},
	} satisfies Omit<MetricCard, "id" | "cols" | "rows">;
}

function readMarkdown({ markdown }: Fields) {
	return isText(markdown)
		? ({ kind: "markdown", markdown } as const)
		: undefined;
}

const BRANCH_VIEW = oneOf<BranchView>(BRANCH_VIEWS);
const BUS_VIEW = oneOf<BusView>(BUS_VIEWS);

const isFormula = (value: unknown): value is Formula =>
	isNamed(value) && isText((value as Fields).expression);

function readMapValue<V extends string>(
	fields: Fields,
	isView: (value: unknown) => value is V,
): MapValue<V> | undefined {
	if (isView(fields.view)) return { view: fields.view };
	if (isFormula(fields.formula)) {
		const { id, name, expression, unit } = fields.formula;
		return { formula: { id, name, expression, unit } };
	}
	return undefined;
}

function readMap(display: Fields, query: PanelQuery | null) {
	const { title, branches, buses } = display;
	if (query !== null || !isTextOrNull(title)) return undefined;
	const lines =
		branches === null
			? null
			: isFields(branches)
				? readMapValue(branches, BRANCH_VIEW)
				: undefined;
	let bus: MapBuses | null | undefined;
	if (buses === null) bus = null;
	else if (isFields(buses) && isText(buses.component_type)) {
		const value = readMapValue(buses, BUS_VIEW);
		const aggregate = buses.aggregate;
		bus =
			value === undefined ||
			!(aggregate === null || CHART_AGGREGATES(aggregate))
				? undefined
				: { component_type: buses.component_type, value, aggregate };
	}
	if (lines === undefined || bus === undefined) return undefined;
	return {
		kind: "map",
		title,
		branches: lines,
		buses: bus,
	} satisfies Omit<MapCard, "id" | "cols" | "rows">;
}

const isTexts = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every(isText);

function readMerit(
	{ map, count, buses, added, hidden }: Fields,
	query: PanelQuery | null,
) {
	if (query !== null || !isTextOrNull(map)) return undefined;
	return {
		kind: "merit",
		map,
		count:
			typeof count === "number" && Number.isInteger(count) && count > 0
				? count
				: 4,
		buses: isTexts(buses) ? buses : null,
		added: isTexts(added) ? added : [],
		hidden: isTexts(hidden) ? hidden : [],
	} satisfies Omit<MeritCard, "id" | "cols" | "rows">;
}

const labelOf = (display: Fields) =>
	[display.title, display.label, display.heading].find(isText) ?? "";

// Far below any dashboard's last card: a saved row or height past it is not on the grid.
const LAST_ROW = 10_000;

/** A stored panel as a card, or a card that says it cannot be drawn: never a throw. */
export function readPanel(panel: Panel): Card {
	const { id, query, display } = panel;
	const fields = isFields(display) ? display : {};
	const placed =
		(CARD_WIDTHS as readonly unknown[]).includes(fields.cols) &&
		Number.isInteger(fields.rows) &&
		Number(fields.rows) < LAST_ROW;
	const cols = (placed ? fields.cols : 6) as ChartCardCols;
	const rows = placed ? Math.max(1, Number(fields.rows)) : 2;
	const stored = isFields(fields.cell) ? fields.cell : {};
	const within = (value: unknown, end: number) =>
		Number.isInteger(value) && Number(value) >= 0 && Number(value) < end;
	// A cell off the grid is read as none, and the card flows in order.
	const cell =
		within(stored.x, 12) && within(stored.y, LAST_ROW)
			? { cell: { x: Number(stored.x), y: Number(stored.y) } }
			: {};
	const read =
		placed && fields.v === DISPLAY && rows === fields.rows
			? fields.kind === "chart"
				? readChart(fields, query)
				: fields.kind === "table"
					? readTable(fields, query)
					: fields.kind === "metric"
						? readMetric(fields, query)
						: fields.kind === "markdown"
							? readMarkdown(fields)
							: fields.kind === "map"
								? readMap(fields, query)
								: fields.kind === "merit"
									? readMerit(fields, query)
									: undefined
			: undefined;
	return read
		? ({ ...read, id, cols, rows, ...cell } as Card)
		: {
				kind: "unreadable",
				id,
				cols,
				rows,
				...cell,
				label: labelOf(fields),
				panel,
			};
}

export function readView(view: View): Dashboard {
	const { display } = view;
	const read = isFields(display) && display.v === DISPLAY;
	return {
		id: view.id,
		name: view.name,
		revision: view.revision,
		needs_results: read && display.needs_results === true,
		layout: read && isText(display.layout) ? display.layout : null,
		link_timelines: !read || display.link_timelines !== false,
		...(isFields(display) && !read && { unread: display }),
		cards: view.panels.map(readPanel),
	};
}

/**
 * How a preset is drawn when it is added, by its id. The server's preset holds only
 * the query; the name and unit of a calculated formula live here.
 */
interface PresetLook {
	kind?: "metric";
	type?: ChartCard["type"];
	result: boolean;
	resolution?: ChartCard["resolution"];
	formula?: Named;
	/** A table's columns, in its query's order of `expressions`. */
	columns?: Named[];
	/** Draws the query's second group as small charts rather than colours. */
	facetSecond?: true;
}

const column = (id: string, name: string, unit: string | null = null) => ({
	id: `calculated:${id}`,
	name,
	unit,
});

const PRESET_LOOKS: Record<string, PresetLook> = {
	dispatch: { type: "stacked-area", result: true },
	"storage-dispatch": { type: "stacked-area", result: true },
	"generation-share": { type: "treemap", result: true },
	"nodal-prices": { type: "line", result: true },
	"state-of-charge": { type: "line", result: true },
	curtailment: { type: "column", result: true },
	emissions: {
		type: "column",
		result: true,
		formula: { id: "calculated:emissions", name: "Emissions", unit: "t" },
	},
	"line-loading": {
		type: "bar",
		result: true,
		formula: {
			id: "calculated:line-loading",
			name: "Line loading",
			unit: null,
		},
	},
	"investment-cost": { type: "column", result: true },
	"operating-cost": { type: "column", result: true },
	"installed-capacity": { type: "column", result: false },
	"capacity-by-bus": { type: "stacked-column", result: false },
	demand: { type: "area", result: false },
	availability: { type: "line", result: false },
	"line-capacity": { type: "bar", result: false },
	"link-capacity": { type: "bar", result: false },
	"storage-power": { type: "column", result: false },
	"storage-energy": {
		type: "column",
		result: false,
		formula: {
			id: "calculated:storage-energy",
			name: "Energy capacity",
			unit: "MWh",
		},
	},
	"marginal-cost": { type: "column", result: false },
	"capital-cost": { type: "column", result: false },
	"input-investment-cost": {
		type: "column",
		result: false,
		formula: {
			id: "calculated:input-investment-cost",
			name: "Planned investment cost",
			unit: "currency",
		},
	},
	co2: {
		kind: "metric",
		result: true,
		formula: { id: "calculated:total-emissions", name: "CO₂", unit: "t" },
	},
	"total-curtailment": {
		kind: "metric",
		result: true,
		formula: {
			id: "calculated:total-curtailment",
			name: "Total curtailment",
			unit: "MWh",
		},
	},
	"peak-line-loading": {
		kind: "metric",
		result: true,
		formula: {
			id: "calculated:peak-line-loading",
			name: "Peak line loading",
			unit: "%",
		},
	},
	"total-capacity": {
		kind: "metric",
		result: false,
		formula: {
			id: "calculated:total-capacity",
			name: "Installed capacity",
			unit: "MW",
		},
	},
	"total-optimal-capacity": {
		kind: "metric",
		result: true,
		formula: {
			id: "calculated:total-optimal-capacity",
			name: "Optimal capacity",
			unit: "MW",
		},
	},
	"total-storage-energy": {
		kind: "metric",
		result: false,
		formula: {
			id: "calculated:total-storage-energy",
			name: "Storage energy",
			unit: "MWh",
		},
	},
	"total-line-capacity": {
		kind: "metric",
		result: false,
		formula: {
			id: "calculated:total-line-capacity",
			name: "Line capacity",
			unit: "MVA",
		},
	},
	"peak-demand": {
		kind: "metric",
		result: false,
		formula: { id: "calculated:peak-demand", name: "Peak demand", unit: "MW" },
	},
	"generator-assumptions": {
		result: false,
		columns: [
			column("marginal-cost", "Marginal cost"),
			column("capital-cost", "Capital cost"),
			column("efficiency", "Efficiency"),
		],
	},
	"storage-by-carrier": {
		result: false,
		columns: [
			column("storage-power", "Power"),
			column("storage-energy", "Energy", "MWh"),
		],
	},
	"generation-by-carrier": {
		result: true,
		columns: [
			column("installed-capacity", "Installed capacity"),
			column("optimal-capacity", "Optimal capacity"),
			column("supply", "Supply"),
			column("curtailment", "Curtailment"),
		],
	},
	"generation-by-bus": { type: "stacked-area", result: true },
	"demand-by-bus": { type: "stacked-area", result: false },
	"capture-price": {
		type: "column",
		result: true,
		facetSecond: true,
		formula: {
			id: "calculated:capture-price",
			name: "Capture price",
			unit: "currency/MWh",
		},
	},
	"curtailment-by-bus": {
		type: "column",
		result: true,
		facetSecond: true,
		formula: {
			id: "calculated:curtailment-by-bus",
			name: "Curtailed power",
			unit: "MW",
		},
	},
	"line-energy-flow": {
		type: "bar",
		result: true,
		formula: {
			id: "calculated:line-energy-flow",
			name: "Energy flow",
			unit: "MWh",
		},
	},
	"link-energy-flow": {
		type: "bar",
		result: true,
		formula: {
			id: "calculated:link-energy-flow",
			name: "Energy flow",
			unit: "MWh",
		},
	},
	"line-flows": { type: "line", result: true },
	"price-spread-by-bus": {
		type: "column",
		result: true,
		formula: {
			id: "calculated:price-spread-by-bus",
			name: "Price spread",
			unit: "currency/MWh",
		},
	},
	"cost-by-carrier": {
		result: true,
		columns: [
			column("investment", "Investment"),
			column("operating", "Operating"),
			column("total-cost", "Total", "currency"),
		],
	},
};

/** The formula of a preset's query as the Value list names it. */
function presetFormula(
	{ id, title, query }: ViewPreset,
	look: PresetLook | undefined,
): Formula | null {
	const expression = query.expression;
	if (expression === undefined) return null;
	if (look?.formula) return { ...look.formula, expression };
	const attribute = /^\w+\.(\w+)$/.exec(expression);
	if (attribute)
		return {
			id: `attribute:${expression}`,
			name: attribute[1] ?? expression,
			expression,
			unit: null,
		};
	const measure = /^(\w+)\(\w+\)$/.exec(expression);
	if (measure)
		return {
			id: `measure:${expression}`,
			name: measure[1] ?? expression,
			expression,
			unit: null,
		};
	return { id: `calculated:${id}`, name: title, expression, unit: null };
}

/**
 * The card a preset adds: drawn as its look says, or for an id this build does not
 * know, as a column chart (a line over time) that reads the network's inputs. None for
 * a chart whose aggregate a chart cannot draw.
 */
export function presetContent(preset: ViewPreset): CardContent | undefined {
	const look = PRESET_LOOKS[preset.id];
	const { query } = preset;
	if (query.expressions) {
		const aggregate = query.aggregate ?? "sum";
		if (aggregate !== "sum" && !TABLE_AGGREGATES(aggregate)) return undefined;
		return {
			kind: "table",
			cols: 12,
			rows: 7,
			title: null,
			component_type: query.component_type ?? "",
			group_by: query.group_by?.[0] ?? "",
			columns: query.expressions.map((expression, at) => ({
				...(look?.columns?.[at] ?? column(`${preset.id}-${at}`, expression)),
				expression,
			})),
			sort: null,
			total: false,
			filter: query.filter ?? null,
			...(aggregate !== "sum" && { aggregate }),
		};
	}
	const value = presetFormula(preset, look);
	if (look?.kind === "metric" && value)
		return {
			kind: "metric",
			cols: 3,
			rows: 2,
			label: value.name,
			source: {
				kind: "formula",
				component_type: query.component_type ?? null,
				value,
				aggregate: query.aggregate ?? "sum",
				filter: query.filter ?? null,
			},
			trend: false,
		};
	const [x = "", second = null, third = null] = query.group_by ?? [];
	const [colour, facet] = look?.facetSecond ? [null, second] : [second, third];
	const overTime = x === "time";
	const aggregate = query.aggregate ?? "sum";
	if (!CHART_AGGREGATES(aggregate)) return undefined;
	return {
		kind: "chart",
		cols: 12,
		rows: overTime ? 10 : 8,
		preset: preset.id,
		result: look?.result ?? false,
		component_type: query.component_type ?? "",
		value,
		x,
		colour,
		facet,
		aggregate,
		resolution: look?.resolution ?? "as-modelled",
		type: look?.type ?? (overTime ? "line" : "column"),
		x_limit: "largest",
		filter: query.filter ?? null,
	};
}

/** The ids of the views a network starts with, which are also their layouts'. */
export const STARTING_IDS = ["default", "results"] as const;

const startingName = (id: string) =>
	id === "default" ? t`Overview` : id === "results" ? t`Results` : undefined;

const STARTING = new WeakMap<readonly StartingView[], Dashboard[]>();

/**
 * The views a network shows before anything is saved, as the server answers them: the
 * same objects for the same answer, as a card's chart settings are held against its
 * object. A view this build knows takes its own name, so the tab reads in the person's
 * language.
 */
export function readStartingViews(views: readonly StartingView[]): Dashboard[] {
	let read = STARTING.get(views);
	if (!read) {
		read = identifyStartingViews(
			views.map((view) => readView({ ...view, id: "", revision: "" })),
		);
		STARTING.set(views, read);
	}
	return read;
}

/** Each view under its layout, and a view that saves none under an index. */
function identifyStartingViews(read: readonly Dashboard[]): Dashboard[] {
	const layouts = new Set(
		read.flatMap((view) => (view.layout === null ? [] : [view.layout])),
	);
	return read.map((view, at) => {
		const id = view.layout ?? unusedId(`${at}`, layouts);
		return { ...view, id, name: startingName(id) ?? view.name };
	});
}

/**
 * Another view's layout may be "1", and two views under one id leave the second
 * unselectable, so an index is moved until no layout holds it.
 */
function unusedId(at: string, layouts: ReadonlySet<string>): string {
	let id = at;
	while (layouts.has(id)) id = `${id}-`;
	return id;
}

/**
 * The cards "Restore default" puts back on a view, from the starting view of the same
 * layout. Undefined where no starting view has that layout, which is a view there is no
 * default to put back on: two starting views can read the same data, so the first of those
 * is another view's default and not this one's.
 */
export function startingCards(
	starting: readonly Dashboard[],
	layout: string | null,
): Card[] | undefined {
	if (layout === null) return undefined;
	return starting.find((view) => view.layout === layout)?.cards;
}
