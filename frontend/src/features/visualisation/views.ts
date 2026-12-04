import { t } from "@lingui/core/macro";
import type {
	Panel,
	PanelQuery,
	View,
	ViewPreset,
	ViewWrite,
} from "@tz-ps-conductor/sdk/generated/model";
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
} from "@/features/visualisation/model";
import LAYOUTS from "@/features/visualisation/starting-layouts.json";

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

type Named = Omit<Formula, "expression">;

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
		!(row_filter === undefined || Array.isArray(row_filter))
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
		...(row_filter !== undefined && {
			row_filter: row_filter as NonNullable<TableCard["row_filter"]>,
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

function readText(display: Fields) {
	const { heading, note } = display;
	return isText(heading) && isText(note)
		? ({ kind: "text", heading, note } as const)
		: undefined;
}

const labelOf = (display: Fields) =>
	[display.title, display.label, display.heading].find(isText) ?? "";

/** A stored panel as a card, or a card that says it cannot be drawn: never a throw. */
export function readPanel(panel: Panel): Card {
	const { id, query, display } = panel;
	const fields = isFields(display) ? display : {};
	const placed =
		(CARD_WIDTHS as readonly unknown[]).includes(fields.cols) &&
		Number.isInteger(fields.rows);
	const cols = (placed ? fields.cols : 6) as ChartCardCols;
	const rows = placed ? Math.max(1, Number(fields.rows)) : 2;
	const read =
		placed && fields.v === DISPLAY && rows === fields.rows
			? fields.kind === "chart"
				? readChart(fields, query)
				: fields.kind === "table"
					? readTable(fields, query)
					: fields.kind === "metric"
						? readMetric(fields, query)
						: fields.kind === "text"
							? readText(fields)
							: undefined
			: undefined;
	return read
		? ({ ...read, id, cols, rows } as Card)
		: { kind: "unreadable", id, cols, rows, label: labelOf(fields), panel };
}

const groupBy = (...keys: (string | null)[]) =>
	keys.filter((key): key is string => key !== null && key !== "");

/** The panel a card is stored as, which reads back as that card. */
export function writePanel(card: Card): Panel {
	const { id, cols, rows } = card;
	const placed = { v: DISPLAY, kind: card.kind, cols, rows };
	switch (card.kind) {
		case "unreadable":
			return { ...card.panel, id };
		case "chart":
			return {
				id,
				query: {
					component_type: card.component_type || null,
					...(card.value && { expression: card.value.expression }),
					group_by: groupBy(card.x, card.colour, card.facet),
					aggregate: card.aggregate,
					filter: card.filter,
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
					filter: card.filter,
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
							filter: source.filter,
						},
						display: {
							...placed,
							label,
							trend,
							formula: named(source.value),
						},
					};
		}
		case "text":
			return {
				id,
				query: null,
				display: { ...placed, heading: card.heading, note: card.note },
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
): ViewWrite {
	return {
		name: dashboard.name,
		display: dashboard.unread ?? {
			v: DISPLAY,
			needs_results: dashboard.needs_results,
			layout: dashboard.layout,
		},
		panels: dashboard.cards.map(writePanel),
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
}

const PRESET_LOOKS: Record<string, PresetLook> = {
	dispatch: { type: "stacked-column", result: true },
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
	const [x = "", colour = null, facet = null] = query.group_by ?? [];
	const overTime = x === "time";
	const aggregate = query.aggregate ?? "sum";
	if (!CHART_AGGREGATES(aggregate)) return undefined;
	return {
		kind: "chart",
		cols: overTime ? 12 : 6,
		rows: overTime ? 9 : 7,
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

type LayoutEntry = string | { fact: string };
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
		if (typeof entry !== "string") {
			const fact = FACTS[entry.fact];
			return fact
				? [
						{
							kind: "metric",
							id: fact.id,
							cols: 3,
							rows: 2,
							label: fact.label,
							source: { kind: "run_fact", name: entry.fact },
							trend: false,
						},
					]
				: [];
		}
		const preset = presets.find(({ id }) => id === entry);
		const content = preset && presetContent(preset);
		return content ? [{ ...content, id: entry } as Card] : [];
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
	JSON.stringify(cards.map(writePanel)) ===
	JSON.stringify(restored.map(writePanel));
