import { useLingui } from "@lingui/react/macro";
import { useCallback, useMemo, useState } from "react";
import {
	Chart,
	type ChartEntry,
	type ChartWindow,
	entryColours,
	type PlotRect,
} from "@/components/chart";
import {
	editedBuckets,
	overlaid,
	reduceBuckets,
	type SeriesDraftOverlay,
	seriesBuckets,
} from "@/features/series/reduce";

export interface SeriesChartSeries {
	label: string;
	/** NaN where a timestep holds no number; left out for a series only the draft holds. */
	saved?: ArrayLike<number>;
	draft?: SeriesDraftOverlay;
}

export interface SeriesChartProps {
	title: string;
	unit: string | null;
	/** The time axis: every timestep's label. */
	labels: readonly string[];
	series: readonly SeriesChartSeries[];
	width?: number;
	height?: number;
	onWindowChange?: (window: ChartWindow | null) => void;
	/** The first timestep of the hovered bucket, as an index into `labels`. */
	onHover?: (timestep: number | null) => void;
}

const EDITED = "var(--warning)";
const SAVED = "var(--foreground-faint)";
// The plot's width before the chart first reports it: a 600px chart less its margins.
const PLOT_WIDTH = 540;
const SILHOUETTE = 240;

/** Draws each series reduced to a bucket a pixel or fewer, the draft over the saved values. */
export function SeriesChart({
	title,
	unit,
	labels,
	series,
	width,
	height,
	onWindowChange,
	onHover,
}: SeriesChartProps) {
	const { t } = useLingui();
	const [timeWindow, setTimeWindow] = useState<ChartWindow | null>(null);
	const [plotWidth, setPlotWidth] = useState(PLOT_WIDTH);
	const lines = useMemo(
		() => series.map((one) => overlaid(labels.length, one.saved, one.draft)),
		[series, labels.length],
	);
	const starts = useMemo(
		() => seriesBuckets(labels, timeWindow, plotWidth),
		[labels, timeWindow, plotWidth],
	);
	const end = timeWindow
		? timeWindow.offset + timeWindow.length
		: labels.length;
	const positions = useMemo(
		() => ({
			kind: "time" as const,
			snapshots: starts.map((index) => ({
				index,
				label: labels[index] ?? "",
			})),
		}),
		[starts, labels],
	);
	const entries = useMemo(() => {
		const colours = entryColours(series.length);
		const single = series.length === 1;
		const reduced = starts.some(
			(start, bucket) => (starts[bucket + 1] ?? end) - start > 1,
		);
		return series.flatMap((one, index): ChartEntry[] => {
			const { values, edited } =
				lines[index] ?? overlaid(0, undefined, undefined);
			const colour = colours[index] ?? "var(--brand)";
			const now = reduceBuckets(values, starts, end);
			const band = reduced ? { lower: now.min, upper: now.max } : undefined;
			const marks = edited && editedBuckets(edited, starts, end);
			if (!one.saved || !marks?.includes(true))
				return [
					{ label: one.label, colour, values: now.mean, negative: [], band },
				];
			// The edited and saved stretches reach one bucket either side, to meet the draft line.
			const near = marks.map(
				(mark, bucket) =>
					mark || marks[bucket - 1] === true || marks[bucket + 1] === true,
			);
			const saved = reduceBuckets(one.saved, starts, end).mean;
			const name = one.label;
			return [
				{
					label: single ? t`Draft` : name,
					colour,
					values: now.mean.map((value, bucket) =>
						marks[bucket] ? Number.NaN : value,
					),
					negative: [],
					band,
				},
				{
					label: single ? t`Edited` : t`${name} edited`,
					colour: EDITED,
					values: now.mean.map((value, bucket) =>
						near[bucket] ? value : Number.NaN,
					),
					negative: [],
				},
				{
					label: single ? t`Saved` : t`${name} saved`,
					colour: SAVED,
					dashed: true,
					values: saved.map((value, bucket) =>
						near[bucket] ? value : Number.NaN,
					),
					negative: [],
				},
			];
		});
	}, [series, lines, starts, end, t]);
	const silhouette = useMemo(() => {
		const step = Math.max(1, Math.ceil(labels.length / SILHOUETTE));
		const chunks = Array.from(
			{ length: Math.ceil(labels.length / step) },
			(_, chunk) => chunk * step,
		);
		const means = lines.map(
			({ values }) => reduceBuckets(values, chunks, labels.length).mean,
		);
		return chunks.map((_, chunk) => {
			const finite = means
				.map((mean) => mean[chunk] ?? Number.NaN)
				.filter(Number.isFinite);
			return finite.length
				? finite.reduce((sum, value) => sum + value, 0) / finite.length
				: 0;
		});
	}, [lines, labels.length]);

	const windowChange = useCallback(
		(next: ChartWindow | null) => {
			setTimeWindow(next);
			onWindowChange?.(next);
		},
		[onWindowChange],
	);
	const hover = useCallback(
		(position: number | null) =>
			onHover?.(
				position === null
					? null
					: (positions.snapshots[position]?.index ?? null),
			),
		[onHover, positions],
	);
	const plot = useCallback((rect: PlotRect) => setPlotWidth(rect.width), []);

	return (
		<Chart
			type="line"
			title={title}
			entries={entries}
			positions={positions}
			period={labels}
			silhouette={silhouette}
			unit={unit}
			width={width}
			height={height}
			onWindowChange={windowChange}
			onHover={hover}
			onPlot={plot}
		/>
	);
}
