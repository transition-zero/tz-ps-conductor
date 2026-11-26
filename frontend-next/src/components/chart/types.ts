export type ChartType =
	| "column"
	| "stacked-column"
	| "bar"
	| "line"
	| "area"
	| "stacked-area"
	| "stacked-line"
	| "pie";

/** One legend entry. `values` holds what is at or above zero, `negative` what is below it. */
export interface ChartEntry {
	label: string;
	colour: string;
	values: readonly number[];
	negative: readonly number[];
}

export type ChartPositions =
	| {
			kind: "time";
			snapshots: readonly { index: number; label: string }[];
	  }
	| { kind: "groups"; names: readonly string[] };

export interface ChartPanelProps {
	type: ChartType;
	title: string;
	entries: readonly ChartEntry[];
	positions: ChartPositions;
	unit: string | null;
	yRange?: readonly [number, number];
	width?: number;
	height?: number;
}
