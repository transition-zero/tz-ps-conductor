import type { ReactNode } from "react";

export interface ChartReading {
	title: string;
	value: number | undefined;
}

export type ChartType =
	| "column"
	| "stacked-column"
	| "bar"
	| "line"
	| "area"
	| "stacked-area"
	| "stacked-line"
	| "pie"
	| "treemap";

/**
 * One legend entry; its `id`, or else its `label`, is its identity, unique across the
 * chart's entries and facets, and keeps a hidden entry hidden when its label changes.
 * `values` holds what is at or above zero, `negative` what is below it. A value that is
 * not finite leaves a gap in a line and no row in the readout.
 */
export interface ChartEntry {
	id?: string;
	label: string;
	colour: string;
	/** A colour for each position, in place of `colour`. */
	colours?: readonly string[];
	values: readonly number[];
	negative: readonly number[];
	/** A line chart shades each position from `lower` to `upper` behind the line. */
	band?: { lower: readonly number[]; upper: readonly number[] };
	/** A line chart draws the entry's line dashed. */
	dashed?: boolean;
	/**
	 * A line chart draws these values dashed in the entry's colour under its line, as part
	 * of the entry: hidden with it, with no legend entry or readout row of its own.
	 */
	reference?: readonly number[];
	/**
	 * The net value the readout gives in place of `values` and `negative`; a value that is
	 * not finite gives no row.
	 */
	readoutValues?: readonly number[];
}

export type ChartPositions =
	| {
			kind: "time";
			snapshots: readonly { index: number; label: string }[];
	  }
	| { kind: "groups"; names: readonly string[] };

/** Indexes are into the whole period. */
export interface ChartWindow {
	offset: number;
	length: number;
}

/** `title` is its identity, unique across the chart's facets. */
export interface ChartFacet {
	title: string;
	entries: readonly ChartEntry[];
}

export interface PlotRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface PanelProps {
	type: ChartType;
	title: string;
	entries: readonly ChartEntry[];
	positions: ChartPositions;
	unit: string | null;
	yRange?: readonly [number, number];
	width?: number;
	height?: number;
	/**
	 * Hands back the plot's rectangle, in pixels from the panel's own top left; called
	 * again only when the rectangle changes.
	 */
	onPlot?: (plot: PlotRect) => void;
	/**
	 * A one-line readout of the position and the first solid entry's value there, or a
	 * dashed one's where every entry is dashed, for a chart of one series in a narrow place.
	 */
	compactReadout?: boolean;
}

export interface ChartProps extends PanelProps {
	/**
	 * Every snapshot's label over the whole period, which the time window indexes.
	 * Left out, each time position labels the snapshot it starts; with bucketed
	 * positions the snapshots between them get no label, which hides the date
	 * controls.
	 */
	period?: readonly string[];
	/** The overview strip's silhouette: any number of values, stretched over the whole period. */
	silhouette?: readonly number[];
	onWindowChange?: (window: ChartWindow | null) => void;
	/** The window a chart with no `ChartStoreContext` above it opens on; null for the whole period. */
	initialWindow?: ChartWindow | null;
	/** A chart of one panel taller than this scrolls inside it. */
	maxHeight?: number;
	/** The position under the pointer or chosen by key, as an index into `positions`. */
	onHover?: (position: number | null) => void;
	/**
	 * Snapshots `from` up to `to`, indexes into the whole period, that a time chart
	 * shades behind its lines.
	 */
	shade?: { from: number; to: number };
	/**
	 * Set, the chart draws no readout of its own and hands the compact one's reading here
	 * instead, for a host to show beside the chart; null once nothing is hovered.
	 */
	onReading?: (reading: ChartReading | null) => void;
	/**
	 * False leaves out the chart's own time window control, for a caller that places
	 * `ChartTimeWindow` beside the chart under one `ChartStoreContext`.
	 */
	timeWindowControl?: boolean;
	/**
	 * True gives an entry at zero a readout row of its own, for a chart of a few named
	 * lines; otherwise it is counted in "N more at 0".
	 */
	zeroRows?: boolean;
	/**
	 * Splits the chart into one panel per facet group, all on the chart's positions,
	 * each filling its grid cell and `height` tall (180 by default). `entries` is then
	 * only the legend's, `silhouette` should be the total across panels, `width` and
	 * `yRange` are ignored, and `onPlot` reports the first panel's plot. `total`
	 * counts every facet, drawn or not.
	 */
	facets?: { panels: readonly ChartFacet[]; total: number };
	/** A time chart shows it under the overview strip, beside Reset zoom. */
	caption?: string;
	/** Draws the caption and a pie's legend whole, wrapped, for a container that scrolls. */
	whole?: boolean;
	/** Draws every legend entry, wrapped, with no "+N more" or filter box, for an export. */
	exported?: boolean;
	/** False keeps a column chart too narrow for its bars at its width, for an export. */
	scrolls?: boolean;
}

export interface ChartPanelProps extends PanelProps {
	/**
	 * Fixes the value axis to these ticks, from the first to the last; `yRange` is then
	 * ignored.
	 */
	yTicks?: readonly number[];
	/** Pixels a bar chart over groups leaves for its totals, left of zero and right. */
	labelRoom?: readonly [number, number];
	/** Draws a bar chart's value axis in a strip that stays in view while the plot scrolls. */
	pinAxis?: boolean;
	/** Draws the value axis in a strip that stays at the left while the plot scrolls sideways. */
	pinYAxis?: boolean;
	/** The position under the pointer or chosen by key, as an index into `positions`. */
	hovered?: number | null;
	onHover?: (position: number | null) => void;
	readout?: ReactNode;
}
