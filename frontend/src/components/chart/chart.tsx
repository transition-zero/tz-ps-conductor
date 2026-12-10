import { useLingui } from "@lingui/react/macro";
import {
	type CSSProperties,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { formatValue } from "@/components/chart/format";
import { ChartLegend, matchesFilter } from "@/components/chart/legend";
import { ChartOverviewStrip } from "@/components/chart/overview-strip";
import {
	PART_OF_WHOLE,
	roundTicks,
	STACKED,
	valueRange,
} from "@/components/chart/range";
import { ChartReadout, compactReading } from "@/components/chart/readout";
import { ChartPanel, HEIGHT } from "@/components/chart/renderer-tanstack";
import {
	BAND_PADDING,
	barLabelRoom,
	CANVAS_BARS,
	MARGIN,
	slantedLabelRoom,
} from "@/components/chart/renderer-tanstack-definitions";
import { ChartShareYAxis } from "@/components/chart/share-y-axis";
import {
	ChartStoreContext,
	createChartStore,
	entryId,
	sameWindow,
	useChartStore,
} from "@/components/chart/store";
import {
	MIN_ZOOM,
	positionEnd,
	positionRange,
	shadedPositions,
	spanWindow,
	windowBounds,
} from "@/components/chart/time";
import { ChartTimeWindow } from "@/components/chart/time-window";
import type {
	ChartEntry,
	ChartFacet,
	ChartPositions,
	ChartProps,
	PlotRect,
} from "@/components/chart/types";
import { ChartZoom } from "@/components/chart/zoom";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";

/** Shares the store of a `ChartStoreContext` above it, so controls placed outside it drive it. */
export function Chart({
	onWindowChange,
	initialWindow = null,
	...props
}: ChartProps) {
	const [own] = useState(() => createChartStore(initialWindow));
	const store = useContext(ChartStoreContext) ?? own;
	useEffect(
		() =>
			store.subscribe((state, previous) => {
				if (state.window !== previous.window) onWindowChange?.(state.window);
			}),
		[store, onWindowChange],
	);
	return (
		<ChartStoreContext value={store}>
			<ChartLayout {...props} />
		</ChartStoreContext>
	);
}

/** The thinnest a column chart over groups draws a bar before its plot scrolls sideways, in pixels. */
export const MIN_BAR_WIDTH = 8;
const FACET_HEIGHT = 180;
const DIMMED_SHARE = "20%";
// The library's defaults: a value tick every 48px up a plot, at most 7, and every 92px
// across one, at most 8.
const TICK_SPACING = 48;
const MAX_TICKS = 7;
const ACROSS_TICK_SPACING = 92;
const MAX_ACROSS_TICKS = 8;
// Two steps on a short panel can round a range out to twice its size.
const MIN_TICKS = 3;

function sliceEntry(entry: ChartEntry, start: number, end: number): ChartEntry {
	return {
		...entry,
		colours: entry.colours?.slice(start, end),
		values: entry.values.slice(start, end),
		negative: entry.negative.slice(start, end),
		band: entry.band && {
			lower: entry.band.lower.slice(start, end),
			upper: entry.band.upper.slice(start, end),
		},
		reference: entry.reference?.slice(start, end),
		readoutValues: entry.readoutValues?.slice(start, end),
	};
}

function ChartLayout({
	entries,
	silhouette,
	period,
	facets,
	maxHeight,
	onHover,
	onReading,
	shade,
	timeWindowControl = true,
	zeroRows = false,
	caption,
	whole = false,
	exported = false,
	scrolls = true,
	...panel
}: ChartProps) {
	const { t, i18n } = useLingui();
	const { type, positions, unit, title } = panel;
	const hidden = useChartStore((state) => state.hidden);
	const hovered = useChartStore((state) => state.hovered);
	const highlighted = useChartStore((state) => state.highlighted);
	const filter = useChartStore((state) => state.filter);
	const hover = useChartStore((state) => state.hover);
	const timeWindow = useChartStore((state) => state.window);
	const home = useChartStore((state) => state.home);
	const zoom = useChartStore((state) => state.zoom);
	const reset = useChartStore((state) => state.reset);
	const shareY = useChartStore((state) => state.shareY);
	const pie = PART_OF_WHOLE.has(type);
	const ownTimeWindow = timeWindowControl && positions.kind === "time";
	const snapshots = positions.kind === "time" ? positions.snapshots : undefined;
	const stripRow = snapshots && (silhouette || caption || timeWindow || home);
	// Without the period, a snapshot no position starts is labelled "".
	const labels = useMemo(() => {
		if (period || !snapshots) return period ?? [];
		const named = new Map(snapshots.map(({ index, label }) => [index, label]));
		const count = (snapshots.at(-1)?.index ?? -1) + 1;
		return Array.from({ length: count }, (_, index) => named.get(index) ?? "");
	}, [period, snapshots]);
	useEffect(() => {
		if (
			snapshots &&
			timeWindow &&
			timeWindow.offset + timeWindow.length > labels.length
		)
			zoom(null);
	}, [snapshots, timeWindow, labels.length, zoom]);
	const [start, end] = snapshots
		? positionRange(snapshots, timeWindow, labels.length)
		: [0, Number.POSITIVE_INFINITY];
	const shownTime = useMemo(
		() =>
			snapshots
				? { kind: "time" as const, snapshots: snapshots.slice(start, end) }
				: undefined,
		[snapshots, start, end],
	);
	const shownPositions: ChartPositions = shownTime ?? positions;
	const shadeFrom = shade?.from;
	const shadeTo = shade?.to;
	const windowEnd = timeWindow
		? timeWindow.offset + timeWindow.length
		: labels.length;
	// A host that buckets only the window passes no position past it, so the last one's
	// bucket would otherwise run to the period's end.
	const shaded = useMemo(
		() =>
			snapshots && shownTime && shadeFrom !== undefined && shadeTo !== undefined
				? shadedPositions(
						shownTime.snapshots,
						Math.min(positionEnd(snapshots, end - 1, labels.length), windowEnd),
						shadeFrom,
						shadeTo,
					)
				: undefined,
		[snapshots, shownTime, end, labels.length, windowEnd, shadeFrom, shadeTo],
	);
	const panels = useMemo(
		() => facets?.panels ?? [{ title, entries }],
		[facets, title, entries],
	);
	// shortcut: a column chart on a canvas redraws every bar to dim, so it does not dim on
	// hover; dim on the canvas alone if wanted. As `signedRows` draws it, a stacked entry counts twice
	// only when its shown values hold both signs.
	const signs = (values: readonly number[]) =>
		values.slice(start, end).some((value) => value !== 0);
	const canvas =
		(type === "column" || type === "stacked-column") &&
		panels.some(
			(facet) =>
				facet.entries.reduce(
					(rows, entry) =>
						hidden.has(entryId(entry))
							? rows
							: rows +
								(Math.min(end, entry.values.length) - start) *
									(type === "stacked-column" &&
									signs(entry.negative) &&
									signs(entry.values)
										? 2
										: 1),
					0,
				) > CANVAS_BARS,
		);
	const lit =
		highlighted !== null &&
		!hidden.has(highlighted) &&
		!canvas &&
		entries.some((entry) => entryId(entry) === highlighted)
			? highlighted
			: null;
	// By the legend's labels, which a facet's own may not match.
	const faded = useMemo(
		() =>
			new Set(
				entries
					.filter((entry) => !matchesFilter(entry.label, filter))
					.map(entryId),
			),
		[entries, filter],
	);
	const drawn = useMemo(
		() =>
			panels.map((facet) => ({
				title: facet.title,
				entries: facet.entries
					.filter((entry) => !hidden.has(entryId(entry)))
					.map((entry) => {
						const bright =
							lit === null
								? !faded.has(entryId(entry))
								: lit === entryId(entry);
						const dim = (colour: string) =>
							bright
								? colour
								: `color-mix(in srgb, ${colour} ${DIMMED_SHARE}, transparent)`;
						const sliced = snapshots ? sliceEntry(entry, start, end) : entry;
						return {
							...sliced,
							colour: dim(entry.colour),
							colours: sliced.colours?.map(dim),
						};
					}),
			})),
		[panels, hidden, lit, faded, snapshots, start, end],
	);
	// A pie's legend gives each entry's share of the window.
	const legendEntries = useMemo(
		() =>
			pie && snapshots
				? entries.map((entry) => sliceEntry(entry, start, end))
				: entries,
		[pie, snapshots, entries, start, end],
	);
	const shownCount =
		shownPositions.kind === "time"
			? shownPositions.snapshots.length
			: shownPositions.names.length;
	// A hover past the last position, left by replaced positions or set on a shared store
	// before this chart mounted, is cleared; until then nothing reads it.
	const shownHovered =
		hovered !== null &&
		Number.isInteger(hovered) &&
		hovered >= 0 &&
		hovered < shownCount
			? hovered
			: null;
	useEffect(() => {
		if (hovered !== null && shownHovered === null) hover(null);
	}, [hovered, shownHovered, hover]);
	const hoveredPosition = shownHovered === null ? null : start + shownHovered;
	const reported = useRef<number | null>(null);
	const latestOnHover = useRef(onHover);
	useEffect(() => {
		latestOnHover.current = onHover;
		if (hoveredPosition === reported.current) return;
		reported.current = hoveredPosition;
		onHover?.(hoveredPosition);
	}, [hoveredPosition, onHover]);
	useEffect(
		() => () => {
			if (reported.current !== null) latestOnHover.current?.(null);
			hover(null);
		},
		[hover],
	);
	const reading = compactReading(
		i18n,
		drawn[0]?.entries ?? [],
		shownPositions,
		shownHovered,
	);
	const readingTitle = reading?.title;
	const readingValue = reading?.value;
	const latestOnReading = useRef(onReading);
	latestOnReading.current = onReading;
	useEffect(() => () => latestOnReading.current?.(null), []);
	useEffect(() => {
		latestOnReading.current?.(
			readingTitle === undefined
				? null
				: { title: readingTitle, value: readingValue },
		);
	}, [readingTitle, readingValue]);
	// A bar chart over groups stacks its entries in each row.
	const stacked =
		STACKED.has(type) || (type === "bar" && positions.kind === "groups");
	const [plotWidth, setPlotWidth] = useState<number>();
	const [plotHeight, setPlotHeight] = useState<number>();
	const [measured, setMeasured] = useState<number>();
	const measure = useCallback((node: HTMLDivElement | null) => {
		if (!node) return;
		// Unlaid out, it measures 0, which is no room to judge by.
		const read = () =>
			setMeasured(node.getBoundingClientRect().width || undefined);
		read();
		const observer = new ResizeObserver(read);
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	// The panel that last moved the position announces its readout; the rest follow it.
	const [announcer, setAnnouncer] = useState(0);
	const store = useContext(ChartStoreContext);
	const hovers = useMemo(
		() =>
			drawn.map((_, index) => (position: number | null) => {
				if (position !== store?.getState().hovered) setAnnouncer(index);
				hover(position);
			}),
		[drawn, store, hover],
	);
	const { onPlot } = panel;
	const firstPlot = useCallback(
		(plot: PlotRect) => {
			setPlotWidth(plot.width);
			setPlotHeight(plot.height);
			onPlot?.(plot);
		},
		[onPlot],
	);
	const facetHeight = panel.height ?? FACET_HEIGHT;
	const height = facets ? facetHeight : panel.height;
	// Turned labels take a strip from the panel, so a facet's plot is read once drawn.
	const facetPlot = plotHeight ?? facetHeight - MARGIN.top - MARGIN.bottom;
	// Every panel takes the same ticks, so a panel's own tick count cannot round the
	// shared range differently.
	const yTicks = useMemo(() => {
		const range =
			facets && shareY && !pie
				? valueRange(
						drawn.map((facet) => facet.entries),
						{ stacked, banded: type === "line", positions: shownCount },
					)
				: undefined;
		if (!range) return undefined;
		const plot = facetPlot;
		// A bar chart over groups runs its values across the plot, whose width the first
		// panel reports.
		const count =
			stacked && type === "bar" && plotWidth !== undefined
				? Math.max(
						MIN_TICKS,
						Math.min(
							MAX_ACROSS_TICKS,
							Math.floor(plotWidth / ACROSS_TICK_SPACING),
						),
					)
				: Math.max(
						MIN_TICKS,
						Math.min(MAX_TICKS, Math.floor(plot / TICK_SPACING)),
					);
		return roundTicks(range, count);
	}, [
		facets,
		shareY,
		pie,
		drawn,
		stacked,
		type,
		plotWidth,
		facetPlot,
		shownCount,
	]);
	// Under one axis, bar panels leave the same room for their totals, so a value draws
	// at one length in every panel.
	const labelRoom = useMemo(() => {
		if (!facets || !shareY || type !== "bar" || positions.kind !== "groups")
			return undefined;
		const rooms = drawn.map((facet) =>
			barLabelRoom({
				entries: facet.entries,
				labels: positions.names,
				formatValue: (value) => formatValue(i18n, value),
			}),
		);
		return [
			Math.max(0, ...rooms.map(([left]) => left)),
			Math.max(0, ...rooms.map(([, right]) => right)),
		] as const;
	}, [facets, shareY, type, positions, drawn, i18n]);
	const blank = useMemo(
		() => [
			{
				label: "",
				colour: "transparent",
				values:
					shownPositions.kind === "time"
						? shownPositions.snapshots.map(() => 0)
						: shownPositions.names.map(() => 0),
				negative: [],
			},
		],
		[shownPositions],
	);

	const zoomTo = (from: number, to: number) => {
		const index = snapshots?.[start + from]?.index;
		if (!snapshots || index === undefined) return;
		const [low, high] = windowBounds(timeWindow, labels.length);
		const first = Math.max(low, index);
		const last = Math.min(
			high,
			positionEnd(snapshots, start + to, labels.length),
		);
		if (last - first >= MIN_ZOOM) zoom(spanWindow(first, last, labels.length));
	};

	// A column chart over groups too narrow for its bars is drawn wider, to scroll.
	// Counted over every entry, hidden or not, so hiding one moves no label.
	const bars =
		type === "column" ? Math.max(1, panels[0]?.entries.length ?? 1) : 1;
	const needed =
		MARGIN.left +
		MARGIN.right +
		Math.ceil(
			(MIN_BAR_WIDTH * bars * (shownCount + BAND_PADDING)) / (1 - BAND_PADDING),
		);
	const room = panel.width ?? measured;
	const wide =
		scrolls &&
		!facets &&
		positions.kind === "groups" &&
		(type === "column" || type === "stacked-column") &&
		room !== undefined &&
		needed > room
			? needed
			: undefined;

	const shown = i18n.number(facets?.panels.length ?? 1);
	const of = i18n.number(facets?.total ?? 1);
	const draw = (facet: ChartFacet, index: number) => {
		const facetTitle = facet.title;
		const props = {
			...panel,
			title: facets ? t`${title}: ${facetTitle}` : title,
			// A panel with every entry hidden keeps its positions, so hover and keys still work.
			entries:
				facet.entries.length > 0 || pie || !facets ? facet.entries : blank,
			yRange: facets ? undefined : panel.yRange,
			width: facets ? undefined : (wide ?? panel.width),
			pinYAxis: wide !== undefined,
			onPlot: index === 0 ? firstPlot : undefined,
			yTicks,
			labelRoom,
			height,
			pinAxis:
				!facets &&
				type === "bar" &&
				positions.kind === "groups" &&
				(height ?? HEIGHT) > HEIGHT,
		};
		const readout = onReading ? undefined : (
			<ChartReadout
				hovered={shownHovered}
				entries={facet.entries}
				positions={shownPositions}
				unit={unit}
				total={STACKED.has(type)}
				zeroRows={zeroRows}
				compact={panel.compactReadout}
				announce={index === Math.min(announcer, drawn.length - 1)}
				room={facets ? facetPlot : undefined}
			/>
		);
		return pie ? (
			<ChartPanel {...props} />
		) : shownTime ? (
			<ChartZoom
				{...props}
				positions={shownTime}
				hovered={shownHovered}
				onHover={hovers[index]}
				readout={readout}
				shade={shaded}
				onZoom={zoomTo}
				onReset={reset}
			/>
		) : (
			<ChartPanel
				{...props}
				hovered={shownHovered}
				onHover={hovers[index]}
				readout={readout}
			/>
		);
	};

	const legend =
		(entries.length > 1 ||
			entries.some((entry) => hidden.has(entryId(entry)))) &&
		(pie ? (
			<div className="@container w-full min-w-0 @lg/pie:w-auto @lg/pie:flex-1">
				<ChartLegend
					entries={legendEntries}
					pie
					maxHeight={panel.height ?? HEIGHT}
					dashes={false}
					whole={whole}
				/>
			</div>
		) : (
			<ChartLegend
				entries={entries}
				pie={false}
				dashes={type === "line"}
				width={room}
				whole={exported}
			/>
		));

	return (
		<div ref={measure} className="flex flex-col gap-2">
			{(ownTimeWindow || (facets && !pie)) && (
				<div className="flex items-center justify-end gap-3 empty:hidden">
					{facets && !pie && <ChartShareYAxis />}
					{ownTimeWindow && <ChartTimeWindow labels={labels} />}
				</div>
			)}
			{facets ? (
				<div className="@container">
					<div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
						{drawn.map((facet, index) => (
							<div key={facet.title} className="flex min-w-0 flex-col gap-1">
								<OverflowTooltip
									text={facet.title}
									focusable
									render={
										<span
											data-export-text
											className="truncate font-medium text-sm"
										/>
									}
								/>
								{draw(facet, index)}
							</div>
						))}
					</div>
				</div>
			) : pie ? (
				<div className="@container/pie">
					<div className="flex flex-col gap-2 @lg/pie:flex-row @lg/pie:items-center">
						{drawn[0] &&
							(type === "treemap" ? (
								// A treemap has no size of its own: it takes two thirds of a wide card.
								<div className="w-full min-w-0 @lg/pie:flex-2">
									{draw(drawn[0], 0)}
								</div>
							) : (
								draw(drawn[0], 0)
							))}
						{legend}
					</div>
				</div>
			) : drawn[0] && wide !== undefined ? (
				<ScrollArea
					data-slot="chart-scroll-x"
					orientation="horizontal"
					// Room for the scrollbar, which would otherwise lie over turned labels.
					className={cn(
						positions.kind === "groups" &&
							slantedLabelRoom(positions.names, wide) > 0 &&
							"pb-2.5",
					)}
					// The pinned value axis sits at the left, which a fade would hide.
					style={{ "--scroll-fade-s-size": "0px" } as CSSProperties}
				>
					{draw(drawn[0], 0)}
				</ScrollArea>
			) : drawn[0] &&
				maxHeight !== undefined &&
				(panel.height ?? HEIGHT) > maxHeight ? (
				<ScrollArea
					data-slot="chart-scroll"
					className="flex min-h-0 flex-col"
					// The pinned value axis sits at the bottom, which a fade would hide.
					style={{ maxHeight, "--scroll-fade-b-size": "0px" } as CSSProperties}
				>
					{draw(drawn[0], 0)}
				</ScrollArea>
			) : (
				drawn[0] && draw(drawn[0], 0)
			)}
			{facets && facets.total > facets.panels.length && (
				<span data-export-text className="text-muted-foreground text-xs">
					{t`Showing ${shown} of ${of} · open full view for all`}
				</span>
			)}
			{snapshots && silhouette && (
				<div className="flex">
					<ChartOverviewStrip labels={labels} silhouette={silhouette} />
				</div>
			)}
			{stripRow && (
				// Fixed height, so Reset zoom appearing mid-drag cannot move the strip.
				<div
					className={cn(
						"flex min-w-0 items-center gap-3 text-muted-foreground text-xs",
						whole ? "min-h-6" : "h-6",
					)}
				>
					<p
						className={cn("min-w-0 flex-1", !whole && "truncate")}
						title={caption}
					>
						{caption}
					</p>
					{!sameWindow(timeWindow, home) && (
						<Button variant="ghost" size="xs" onClick={reset}>
							{t`Reset zoom`}
						</Button>
					)}
				</div>
			)}
			{(facets || !pie) && legend}
			{caption && !stripRow && (
				<p
					className={cn("text-muted-foreground text-xs", !whole && "truncate")}
					title={caption}
				>
					{caption}
				</p>
			)}
		</div>
	);
}
