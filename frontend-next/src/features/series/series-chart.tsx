import { useLingui } from "@lingui/react/macro";
import {
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useStore } from "zustand";
import {
	Chart,
	type ChartEntry,
	ChartStoreContext,
	type ChartWindow,
	createChartStore,
	entryColours,
	POSITION_LABEL_ROOM,
	parseLabels,
	VALUE_AXIS_ROOM,
} from "@/components/chart";
import {
	editedBuckets,
	overlaid,
	reduceBuckets,
	type SeriesDraftOverlay,
	seriesBuckets,
} from "@/features/series/reduce";

export interface SeriesChartSeries {
	/** Identifies the series across renders; its position in `series` when left out. */
	key?: string;
	label: string;
	/** NaN where a timestep holds no number; left out for a series only the draft holds. */
	saved?: ArrayLike<number>;
	draft?: SeriesDraftOverlay;
	/** Draws the line dashed, as a static value is. */
	dashed?: boolean;
}

export interface SeriesChartProps {
	title: string;
	unit: string | null;
	/** The time axis: every timestep's label. */
	labels: readonly string[];
	series: readonly SeriesChartSeries[];
	/** The chart's width; left out, it fills its container and measures it. */
	width?: number;
	height?: number;
	/** Leaves out the time window control and the overview strip. */
	compact?: boolean;
	onWindowChange?: (window: ChartWindow | null) => void;
	/** The hovered bucket's first timestep and the one after its last, as indexes into `labels`. */
	onHover?: (timestep: number | null, end?: number) => void;
	timeWindowControl?: boolean;
}

// The design draws one series in the first palette colour in both themes, so its edits
// in amber stand apart from it; the accent is amber in the dark theme.
const SINGLE = "var(--chart-1)";

/** Each series' colour on the chart, in order; one series takes the first palette colour. */
export const seriesColours = (count: number): readonly string[] =>
	count === 1 ? [SINGLE] : entryColours(count);
const EDITED = "var(--warning)";
const SAVED = "var(--foreground-faint)";
const WIDTH = 600;
const SILHOUETTE = 240;
const BUDGET_SHARE = 0.95;

/**
 * Draws each series reduced to a bucket a pixel or fewer, the draft over the saved values:
 * one series' edits in amber over its saved line dashed, several series' each in its own
 * colour.
 */
export function SeriesChart({
	title,
	unit,
	labels,
	series,
	width,
	height,
	compact = false,
	onWindowChange,
	onHover,
	timeWindowControl,
}: SeriesChartProps) {
	const { t } = useLingui();
	// The window is read from the store the chart uses, so a chart mounted under a store
	// already zoomed reduces only what it shows.
	const [own] = useState(createChartStore);
	const store = useContext(ChartStoreContext) ?? own;
	const timeWindow = useStore(store, (state) => state.window);
	const box = useRef<HTMLDivElement>(null);
	const [measured, setMeasured] = useState<number>();
	// Measured before the chart first draws, and as laid out: getBoundingClientRect takes
	// in a transform, such as a dialog's zoom-in, which ends with no resize to correct it.
	useLayoutEffect(() => {
		const element = box.current;
		if (width !== undefined || !element) return;
		setMeasured(element.clientWidth);
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setMeasured(entry.contentRect.width);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [width]);
	// The plot is the chart less the room the chart keeps either side of it. The last label
	// depends on the buckets, so the buckets are made for that fixed room, not the plot
	// measured: a measured plot could swap two bucketings back and forth for ever. The
	// chart estimates a label's width, and a real font can run a few pixels wider, hence
	// the margin.
	const budget = Math.max(
		1,
		Math.floor(
			BUDGET_SHARE *
				((width ?? (measured || WIDTH)) -
					VALUE_AXIS_ROOM -
					POSITION_LABEL_ROOM),
		),
	);
	const lines = useMemo(
		() =>
			series.map((one, index) => ({
				one,
				id: JSON.stringify(
					one.key === undefined ? ["place", index] : ["key", one.key],
				),
				...overlaid(labels.length, one.saved, one.draft),
			})),
		[series, labels.length],
	);
	const times = useMemo(() => parseLabels(labels), [labels]);
	const starts = useMemo(
		() => seriesBuckets(times, labels.length, timeWindow, budget),
		[times, labels.length, timeWindow, budget],
	);
	const end = timeWindow
		? Math.min(timeWindow.offset + timeWindow.length, labels.length)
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
		const single = lines.length === 1;
		const colours = seriesColours(lines.length);
		const reduced = starts.some(
			(start, bucket) => (starts[bucket + 1] ?? end) - start > 1,
		);
		return lines.flatMap(({ one, id, values, edited }, index): ChartEntry[] => {
			const colour = colours[index] ?? SINGLE;
			const name = one.label;
			const now = reduceBuckets(values, starts, end);
			const band = reduced ? { lower: now.min, upper: now.max } : undefined;
			const marks = edited && editedBuckets(edited, starts, end);
			if (!one.saved || !marks?.includes(true))
				return [
					{
						id,
						label: name,
						colour,
						values: now.mean,
						negative: [],
						band,
						...(one.dashed && { dashed: true }),
					},
				];
			// The edited and saved lines reach one bucket either side to meet the draft
			// line; the readout gives them only where the draft edits.
			const near = marks.map(
				(mark, bucket) =>
					mark || marks[bucket - 1] === true || marks[bucket + 1] === true,
			);
			const nearOnly = (line: readonly number[]) =>
				line.map((value, bucket) => (near[bucket] ? value : Number.NaN));
			const editedOnly = (line: readonly number[]) =>
				line.map((value, bucket) => (marks[bucket] ? value : Number.NaN));
			const saved = reduceBuckets(one.saved, starts, end).mean;
			if (!single)
				return [
					{
						id,
						label: name,
						colour,
						values: now.mean,
						negative: [],
						band,
						reference: nearOnly(saved),
					},
				];
			// The draft line comes after the edited one, so where two edits' reaches meet
			// over unedited buckets, the draft line draws over the amber.
			return [
				{
					id: JSON.stringify([id, "edited"]),
					label: t`Edited`,
					colour: EDITED,
					values: nearOnly(now.mean),
					readoutValues: editedOnly(now.mean),
					negative: [],
				},
				{
					id,
					label: t`Draft`,
					colour,
					values: now.mean.map((value, bucket) =>
						marks[bucket] ? Number.NaN : value,
					),
					negative: [],
					band,
				},
				{
					id: JSON.stringify([id, "saved"]),
					label: t`Saved`,
					colour: SAVED,
					dashed: true,
					values: nearOnly(saved),
					readoutValues: editedOnly(saved),
					negative: [],
				},
			];
		});
	}, [lines, starts, end, t]);
	const chunks = useMemo(() => {
		const step = Math.max(1, Math.ceil(labels.length / SILHOUETTE));
		return Array.from(
			{ length: Math.ceil(labels.length / step) },
			(_, chunk) => chunk * step,
		);
	}, [labels.length]);
	const silhouette = useMemo(() => {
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
	}, [lines, chunks, labels.length]);

	// The hover and the window are read from the store in one render, so a zoom that
	// clears the hover never pairs the old bucket's place with the new buckets. The
	// timestep, not the place, is compared and reported: rebucketing can keep the place.
	const hovered = useStore(store, (state) => state.hovered);
	const timestep =
		hovered === null ? null : (positions.snapshots[hovered]?.index ?? null);
	const next =
		hovered === null
			? undefined
			: (positions.snapshots[hovered + 1]?.index ?? end);
	const reported = useRef<number | null>(null);
	const reportedNext = useRef<number | undefined>(undefined);
	const latestOnHover = useRef(onHover);
	useEffect(() => {
		latestOnHover.current = onHover;
		if (timestep === reported.current && next === reportedNext.current) return;
		reported.current = timestep;
		reportedNext.current = next;
		if (timestep === null) onHover?.(null);
		else onHover?.(timestep, next);
	}, [timestep, next, onHover]);
	useEffect(
		() => () => {
			if (reported.current !== null) latestOnHover.current?.(null);
		},
		[],
	);

	return (
		<div ref={box} data-slot="series-chart" className="min-w-0">
			{(width !== undefined || measured !== undefined) && (
				<ChartStoreContext value={store}>
					<Chart
						type="line"
						title={title}
						entries={entries}
						positions={positions}
						period={labels}
						silhouette={compact ? undefined : silhouette}
						timeWindowControl={timeWindowControl ?? !compact}
						unit={unit}
						width={width}
						height={height}
						onWindowChange={onWindowChange}
						zeroRows
					/>
				</ChartStoreContext>
			)}
		</div>
	);
}
