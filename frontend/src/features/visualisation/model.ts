import type {
	Panel,
	PanelQueryAggregate,
	ValueFilter,
} from "@tz-ps-conductor/sdk/generated/model";

export type ChartCardCols = 3 | 4 | 6 | 8 | 9 | 12;

export interface Formula {
	id: string;
	name: string;
	expression: string;
	unit: string | null;
}

interface Placed {
	id: string;
	cols: ChartCardCols;
	rows: number;
	/** The card's cell on the grid; a card saved before cards had one has none. */
	cell?: { x: number; y: number };
}

export interface ChartCard extends Placed {
	kind: "chart";
	preset: string | null;
	result: boolean;
	component_type: string;
	value: Formula | null;
	x: string;
	colour: string | null;
	facet: string | null;
	aggregate: "sum" | "mean" | "max" | "min";
	resolution: "as-modelled" | "daily" | "weekly" | "monthly";
	type:
		| "column"
		| "stacked-column"
		| "bar"
		| "line"
		| "area"
		| "stacked-area"
		| "stacked-line"
		| "pie"
		| "treemap";
	x_limit: "largest" | "all";
	filter: ValueFilter | null;
}

export interface TableSort {
	column: number | null;
	descending: boolean;
}

export interface TableRowCondition {
	column: string;
	operator: "in" | "not in" | ">" | ">=" | "<" | "<=" | "=" | "!=";
	values: (string | null)[];
}

export interface TableCard extends Placed {
	kind: "table";
	/** Null shows the title the table makes for itself. */
	title: string | null;
	component_type: string;
	group_by: string;
	columns: Formula[];
	sort: TableSort | null;
	total: boolean;
	filter: ValueFilter | null;
	/** How each column combines a row's components; a sum when absent. */
	aggregate?: Exclude<PanelQueryAggregate, "sum" | "count">;
	/** The grid's column filters, the rows column's under `ROWS_COLUMN`, applied to the rows returned. */
	row_filter?: TableRowCondition[];
}

export interface RunFactSource {
	kind: "run_fact";
	name: string;
}

export interface FormulaSource {
	kind: "formula";
	component_type: string | null;
	value: Formula;
	aggregate: PanelQueryAggregate;
	filter: ValueFilter | null;
}

export interface MetricCard extends Placed {
	kind: "metric";
	label: string;
	source: RunFactSource | FormulaSource;
	trend: boolean;
}

export interface MarkdownCard extends Placed {
	kind: "markdown";
	markdown: string;
}

export const BRANCH_VIEWS = [
	"power-flow",
	"peak-loading",
	"average-loading",
	"hours-at-limit",
	"energy-moved",
	"capacity-added",
] as const;
export type BranchView = (typeof BRANCH_VIEWS)[number];

export const BUS_VIEWS = [
	"price",
	"average-price",
	"net-import-export",
	"generation",
	"installed-capacity",
	"demand",
	"storage-level",
] as const;
export type BusView = (typeof BUS_VIEWS)[number];

/** A map layer's value: one of the client's views by id, or a formula copied in whole. */
export type MapValue<V> = { view: V } | { formula: Formula };

export interface MapBuses {
	component_type: string;
	value: MapValue<BusView>;
	/** Null for buses, which take one value each. */
	aggregate: Exclude<PanelQueryAggregate, "count"> | null;
}

export interface MapCard extends Placed {
	kind: "map";
	/** Null shows the title the layers make. */
	title: string | null;
	branches: MapValue<BranchView> | null;
	buses: MapBuses | null;
}

export interface MeritCard extends Placed {
	kind: "merit";
	/** The id of the map card it follows; null follows the first map on the dashboard. */
	map: string | null;
	/** How many buses it shows while it follows the map's view. */
	count: number;
	/** Buses picked by search, shown in place of the map's; null follows the map. */
	buses: string[] | null;
	/** Buses added from the map, shown beside the others whichever way they are picked. */
	added: string[];
	hidden: string[];
}

/** A panel this build cannot read, kept as it came so a save writes it back unchanged. */
export interface UnreadableCard extends Placed {
	kind: "unreadable";
	label: string;
	panel: Panel;
}

export type Card =
	| ChartCard
	| TableCard
	| MetricCard
	| MarkdownCard
	| MapCard
	| MeritCard
	| UnreadableCard;

type Unplaced<T> = T extends Placed ? Omit<T, "id"> : never;
export type CardContent = Unplaced<
	ChartCard | TableCard | MetricCard | MarkdownCard | MapCard | MeritCard
>;

/**
 * A view as the dashboards show it. `layout` names the starting layout it was made
 * from, which "Restore default" and an old link to it read.
 */
export interface Dashboard {
	id: string;
	name: string;
	/** Empty for a starting view not yet saved. */
	revision: string;
	needs_results: boolean;
	layout: string | null;
	/** Whether its map cards play one timeline together; linked when left out. */
	link_timelines?: boolean;
	/** A display of a version this build does not read, written back as it came. */
	unread?: Record<string, unknown>;
	cards: Card[];
}
