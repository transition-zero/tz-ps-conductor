import { t } from "@lingui/core/macro";
import type {
	Panel,
	PanelQuery,
	View,
	ViewPreset,
	ViewWrite,
} from "@tz-ps-conductor/sdk/generated/model";
import { settingsOf } from "@/features/visualisation/cards";
import { FACET_LIMIT, GROUPS_KEPT } from "@/features/visualisation/constants";
import { savedFilter } from "@/features/visualisation/filters";
import { CARD_WIDTHS } from "@/features/visualisation/grid";
import type {
	Card,
	CardContent,
	ChartCard,
	ChartCardCols,
	Dashboard,
	Formula,
	MetricCard,
	TableCard,
	TableRowCondition,
} from "@/features/visualisation/model";
import LAYOUTS from "@/features/visualisation/starting-layouts.json";
import { openingTime, windowedQuery } from "@/features/visualisation/utils";

// The version of the display this build writes. A display of another version is not
// read: a card shows that it needs a newer build, and a save writes it back unchanged.
const DISPLAY = 1;

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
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

const named = ({ id, name, unit }: Formula): Named => ({ id, name, unit });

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

const groupBy = (...keys: (string | null)[]) =>
	keys.filter((key): key is string => key !== null && key !== "");

// A table and a metric send no window, no limits and no sign split, and a saved panel
// holds what it sends.
const NO_WINDOW = { limits: {}, split_by_sign: false } as const;

/**
 * The panel a card is stored as, which reads back as that card. `period` is the network's
 * snapshot labels, which give a chart over time the window it saves.
 */
export function writePanel(card: Card, period: readonly string[]): Panel {
	const { id, cols, rows, cell } = card;
	const placed = {
		v: DISPLAY,
		kind: card.kind,
		cols,
		rows,
		...(cell && { cell }),
	};
	switch (card.kind) {
		case "unreadable":
			return cell && isFields(card.panel.display)
				? { ...card.panel, id, display: { ...card.panel.display, cell } }
				: { ...card.panel, id };
		case "chart": {
			const settings = settingsOf(card);
			return {
				id,
				query: {
					component_type: card.component_type || null,
					...(card.value && { expression: card.value.expression }),
					group_by: groupBy(card.x, card.colour, card.facet),
					aggregate: card.aggregate,
					filter: savedFilter(card.filter),
					...windowedQuery(
						settings,
						openingTime(settings, period),
						FACET_LIMIT,
						GROUPS_KEPT[card.cols],
					),
				},
				display: {
					...placed,
					preset: card.preset,
					result: card.result,
					type: card.type,
					resolution: card.resolution,
					x_limit: card.x_limit,
					x: card.x,
					colour: card.colour,
					facet: card.facet,
					formula: card.value && named(card.value),
				},
			};
		}
		case "table": {
			const expressions = card.columns.map(({ expression }) => expression);
			return {
				id,
				query: {
					component_type: card.component_type || null,
					...(expressions.length === 1
						? { expression: expressions[0] }
						: expressions.length > 1 && { expressions }),
					group_by: groupBy(card.group_by),
					...(card.aggregate && { aggregate: card.aggregate }),
					filter: savedFilter(card.filter),
					...NO_WINDOW,
				},
				display: {
					...placed,
					title: card.title,
					columns: card.columns.map(named),
					sort: card.sort,
					total: card.total,
					...(card.row_filter !== undefined && {
						row_filter: card.row_filter,
					}),
				},
			};
		}
		case "metric": {
			const { label, trend, source } = card;
			return source.kind === "run_fact"
				? {
						id,
						query: null,
						display: { ...placed, label, trend, fact: source.name },
					}
				: {
						id,
						query: {
							component_type: source.component_type,
							expression: source.value.expression,
							aggregate: source.aggregate,
							filter: savedFilter(source.filter),
							...NO_WINDOW,
						},
						display: {
							...placed,
							label,
							trend,
							formula: named(source.value),
						},
					};
		}
		case "markdown":
			return {
				id,
				query: null,
				display: { ...placed, markdown: card.markdown },
			};
	}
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
		...(isFields(display) && !read && { unread: display }),
		cards: view.panels.map(readPanel),
	};
}

export function writeView(
	dashboard: Pick<
		Dashboard,
		"name" | "needs_results" | "layout" | "cards" | "unread"
	>,
	period: readonly string[],
): ViewWrite {
	return {
		name: dashboard.name,
		display: dashboard.unread ?? {
			v: DISPLAY,
			needs_results: dashboard.needs_results,
			layout: dashboard.layout,
		},
		panels: dashboard.cards.map((card) => writePanel(card, period)),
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
	"generation-share": { type: "pie", result: true },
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
	demand: { type: "line", result: false },
	availability: { type: "line", result: false, resolution: "daily" },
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
		type: "stacked-column",
		result: true,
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

/** A card of a starting layout, and what the layout draws differently from its default. */
interface LayoutEntry {
	preset?: string;
	fact?: string;
	[drawn: string]: unknown;
}
type Layouts = Record<string, Record<string, LayoutEntry[]>>;

const FACTS: Record<string, { id: string; label: string }> = {
	objective: { id: "objective", label: "Objective" },
	solve_seconds: { id: "solve-time", label: "Solve time" },
};

/** The ids of the views a network starts with, which are also their layouts'. */
export const STARTING_IDS = ["default", "results"] as const;

const startingName = (id: (typeof STARTING_IDS)[number]) =>
	id === "default" ? t`Overview` : t`Results`;

function layoutCards(
	entries: readonly LayoutEntry[],
	presets: readonly ViewPreset[],
): Card[] {
	return entries.flatMap((entry): Card[] => {
		const { preset: id, fact: name, ...drawn } = entry;
		if (name !== undefined) {
			const fact = FACTS[name];
			return fact
				? [
						{
							kind: "metric",
							cols: 3,
							rows: 2,
							label: fact.label,
							source: { kind: "run_fact", name },
							trend: false,
							...drawn,
							id: fact.id,
						} as Card,
					]
				: [];
		}
		const preset = presets.find((each) => each.id === id);
		const content = preset && presetContent(preset);
		return content ? [{ ...content, ...drawn, id } as Card] : [];
	});
}

const STARTING = new WeakMap<readonly ViewPreset[], Map<string, Dashboard[]>>();

/**
 * The views a network of `framework` starts with, before anything is saved: the same
 * objects for the same presets, as a card's chart settings are held against its object.
 * A preset the server does not offer is left out.
 */
export function startingViews(
	framework: string,
	presets: readonly ViewPreset[],
): Dashboard[] {
	let byFramework = STARTING.get(presets);
	if (!byFramework) {
		byFramework = new Map();
		STARTING.set(presets, byFramework);
	}
	const key = framework.toLowerCase();
	let views = byFramework.get(key);
	if (!views) {
		const layouts = (LAYOUTS as Layouts)[key] ?? {};
		views = STARTING_IDS.map((id) => ({
			id,
			name: startingName(id),
			revision: "",
			needs_results: id === "results",
			layout: id,
			cards: layoutCards(layouts[id] ?? [], presets),
		}));
		byFramework.set(key, views);
	}
	return views;
}

/** The cards "Restore default" puts back on a view, from the starting view it matches. */
export function defaultCards(
	framework: string,
	presets: readonly ViewPreset[],
	needsResults: boolean,
): Card[] {
	const layouts = (LAYOUTS as Layouts)[framework.toLowerCase()] ?? {};
	return layoutCards(
		layouts[needsResults ? "results" : "default"] ?? [],
		presets,
	);
}

/** Whether `cards` are the ones "Restore default" would put back. */
export const holdsDefault = (
	cards: readonly Card[],
	restored: readonly Card[],
) =>
	// Both sides take no period: this compares the cards, not the windows they save.
	JSON.stringify(cards.map((card) => writePanel(card, []))) ===
	JSON.stringify(restored.map((card) => writePanel(card, [])));
