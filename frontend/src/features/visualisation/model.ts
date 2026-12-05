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
		| "pie";
	x_limit: "largest" | "all";
	filter: ValueFilter | null;
}

/**
 * A table's column: a formula the server works out, or, with `inputs`, one calculated
 * row by row from the table's own formula columns, its expression naming `inputs[0]` as
 * `#1`.
 */
export interface TableColumn extends Formula {
	inputs?: string[];
	percent?: boolean;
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
	columns: TableColumn[];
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
	| UnreadableCard;

type Unplaced<T> = T extends Placed ? Omit<T, "id"> : never;
export type CardContent = Unplaced<
	ChartCard | TableCard | MetricCard | MarkdownCard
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
	/** A display of a version this build does not read, written back as it came. */
	unread?: Record<string, unknown>;
	cards: Card[];
}
