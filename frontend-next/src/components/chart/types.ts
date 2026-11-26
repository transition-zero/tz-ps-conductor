import type { ReactNode } from "react";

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

/** The time window, in snapshot indexes. */
export interface ChartWindow {
	offset: number;
	length: number;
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
	/** Hands back the plot's rectangle, in pixels from the panel's own top left. */
	onPlot?: (plot: PlotRect) => void;
}

export interface ChartProps extends PanelProps {
	/**
	 * Every snapshot's label over the whole period, which the time window and the
	 * silhouette index. Left out, the time positions are taken as the snapshots.
	 */
	period?: readonly string[];
	/** One number per snapshot over the whole period, drawn as the overview strip. */
	silhouette?: readonly number[];
	onWindowChange?: (window: ChartWindow | null) => void;
}

export interface ChartPanelProps extends PanelProps {
	/** The position under the pointer or chosen by key, as an index into `positions`. */
	hovered?: number | null;
	onHover?: (position: number | null) => void;
	readout?: ReactNode;
}
