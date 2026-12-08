import { useLingui } from "@lingui/react";
import type { ChartScene, SceneNode } from "@tanstack/charts";
import { createChartCursor } from "@tanstack/charts/cursor";
import { serializeChartSvg } from "@tanstack/charts/export";
import { Chart } from "@tanstack/charts/react";
import {
	type CSSProperties,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { formatTick, formatValue } from "@/components/chart/format";
import { PART_OF_WHOLE } from "@/components/chart/range";
import { ChartPieReadout } from "@/components/chart/readout";
import {
	areaDefinition,
	barDefinition,
	columnDefinition,
	DIMMED_OPACITY,
	lineDefinition,
	type PanelInput,
	pieDefinition,
	shareTotals,
	stackedAreaDefinition,
	stackedColumnDefinition,
	stackedLineDefinition,
	treemapDefinition,
} from "@/components/chart/renderer-tanstack-definitions";
import { timeLabels } from "@/components/chart/time";
import type {
	ChartEntry,
	ChartPanelProps,
	ChartType,
	PlotRect,
} from "@/components/chart/types";
import { useMeasureText } from "@/components/chart/use-measure-text";
import { useDarkMode } from "@/hooks/use-dark-mode";

export { serializeChartSvg };

export const HEIGHT = 280;
const PINNED_STRIP = 40;
// The gap and one row: a pinned chart's readout sits this far from its bar.
const BAR_ROOM = 32;
const READOUT_GAP = 12;
// The readout card's width where the plot has room for it.
const READOUT_WIDTH = 240;
const COMPACT_READOUT_WIDTH = 176;
// Plot left beside a readout that opens to the side, so it can flip at either edge.
const FLIP_ROOM = 40;
const DOT_RADIUS = 3.5;
// A tile's label sits this far inside its corner.
const TILE_PADDING = 8;
// `text-xs` at the default root size, and its line height, where the computed font or line
// height is unknown (jsdom, or `normal`).
const TILE_FONT = 12;
const TILE_LEADING = 4 / 3;
// jsdom has no canvas to measure with: there a character is taken as 0.6em.
const TILE_CHAR = 0.6;
// A canvas keeps its last fill style when it refuses one. Two, because a valid colour
// can equal one of them but not both.
const UNREAD = ["#010203", "#040506"];
export const CROSSHAIR_TYPES = new Set<ChartType>([
	"line",
	"area",
	"stacked-area",
	"stacked-line",
]);

interface Surface {
	ariaLabel: string;
	width?: number;
	height: number;
	onRender: (context: { scene: ChartScene }) => void;
	onSlice: (slice: ShareSlice | null) => void;
}

interface ShareSlice {
	entry: number;
	value: number;
	fraction: number;
	x: number;
	y: number;
}

// Each type's definition infers its own datum, so each is handed to <Chart> on its own.
function chartFor(
	type: ChartType,
	overTime: boolean,
	input: PanelInput,
	{ onSlice, ...surface }: Surface,
) {
	switch (type) {
		case "column":
			return (
				<Chart definition={columnDefinition(input, !overTime)} {...surface} />
			);
		case "stacked-column":
			return (
				<Chart
					definition={stackedColumnDefinition(input, !overTime)}
					{...surface}
				/>
			);
		case "bar":
			return overTime ? (
				<Chart definition={columnDefinition(input)} {...surface} />
			) : (
				<Chart definition={barDefinition(input)} {...surface} />
			);
		case "line":
			return <Chart definition={lineDefinition(input)} {...surface} />;
		case "area":
			return <Chart definition={areaDefinition(input)} {...surface} />;
		case "stacked-area":
			return <Chart definition={stackedAreaDefinition(input)} {...surface} />;
		case "stacked-line":
			return <Chart definition={stackedLineDefinition(input)} {...surface} />;
		case "pie":
			return (
				<Chart
					definition={pieDefinition(input)}
					{...surface}
					onFocusChange={(point) =>
						onSlice(
							point && {
								entry: point.datum.entry,
								value: point.datum.value,
								fraction: point.datum.fraction,
								x: point.x,
								y: point.y,
							},
						)
					}
				/>
			);
		case "treemap":
			return (
				<Chart
					definition={treemapDefinition(input)}
					{...surface}
					onFocusChange={(point) => {
						const tile = point?.datum.data;
						onSlice(
							tile && point
								? {
										entry: tile.entry,
										value: tile.value,
										fraction: tile.value / totalOf(input),
										x: point.x,
										y: point.y,
									}
								: null,
						);
					}}
				/>
			);
	}
}

const totalOf = (input: PanelInput) =>
	shareTotals(input).reduce((sum, slice) => sum + slice.value, 0);

// Made outside ChartPanel on purpose: a closure made inside it shares the scope that holds
// the last scene, and a definition keeps its closures, so each scene would keep the one
// before it alive.
const formatters = (
	i18n: ReturnType<typeof useLingui>["i18n"],
): Pick<PanelInput, "formatTick" | "formatValue"> => ({
	formatTick: (value, step) => formatTick(i18n, value, step),
	formatValue: (value) => formatValue(i18n, value),
});

const surfaceCallbacks = (
	setScene: (scene: ChartScene) => void,
	setSlice: (slice: ShareSlice | null) => void,
): Pick<Surface, "onRender" | "onSlice"> => ({
	onRender: (context) => setScene(context.scene),
	onSlice: setSlice,
});

export function ChartPanel({
	type,
	title,
	entries,
	positions,
	unit,
	yRange,
	yTicks,
	labelRoom,
	pinAxis = false,
	pinYAxis = false,
	width,
	height = HEIGHT,
	hovered = null,
	onHover,
	readout,
	onPlot,
	compactReadout = false,
}: ChartPanelProps) {
	const { i18n } = useLingui();
	const [cursor] = useState(() => createChartCursor<number, number>());
	const [scene, setScene] = useState<ChartScene | null>(null);
	const [slice, setSlice] = useState<ShareSlice | null>(null);
	const sliceEntry = slice && entries[slice.entry];
	const readoutRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const [readoutHeight, setReadoutHeight] = useState(0);
	const horizontal = type === "bar" && positions.kind === "groups";
	// Only a horizontal bar chart places its readout by its height; a read elsewhere
	// would lay out the page on every pointer move.
	useLayoutEffect(() => {
		if (horizontal)
			setReadoutHeight(readoutRef.current?.getBoundingClientRect().height ?? 0);
	});
	// Called on a change, or once when onPlot arrives, so an inline onPlot that sets
	// state cannot loop.
	const plot = useRef<PlotRect>(null);
	const told = useRef(false);
	useEffect(() => {
		if (!scene) return;
		const { x, y, width, height } = scene.chart;
		const last = plot.current;
		const changed = !(
			last?.x === x &&
			last.y === y &&
			last.width === width &&
			last.height === height
		);
		if (changed) plot.current = { x, y, width, height };
		if (!onPlot) {
			told.current = false;
			return;
		}
		if (plot.current && (changed || !told.current)) {
			told.current = true;
			onPlot(plot.current);
		}
	}, [scene, onPlot]);
	const axis = horizontal ? "y" : "x";

	useEffect(
		() =>
			cursor.subscribe(() => {
				const state = cursor.getState();
				const position = state?.anchor === "value" ? state.value[axis] : null;
				onHover?.(typeof position === "number" ? position : null);
			}),
		[cursor, axis, onHover],
	);
	useEffect(() => {
		const state = cursor.getState();
		const current = state?.anchor === "value" ? state.value[axis] : null;
		if ((current ?? null) === hovered) return;
		cursor.setState(
			hovered === null
				? null
				: {
						anchor: "value",
						value: axis === "x" ? { x: hovered } : { y: hovered },
						source: "programmatic",
						pinned: false,
					},
		);
	}, [cursor, axis, hovered]);

	const columns = Math.round(scene?.chart.width ?? 0);
	const chartWidth = scene?.width ?? 0;
	const [measureText, measureTextOf] = useMeasureText();
	const panelNode = useCallback(
		(node: HTMLDivElement | null) => {
			panelRef.current = node;
			measureTextOf(node);
		},
		[measureTextOf],
	);
	// The pinned axis strip takes its height from the plot, so the panel keeps its own.
	const chartHeight = pinAxis ? height - PINNED_STRIP : height;
	const input = useMemo<PanelInput>(
		() => ({
			entries,
			labels:
				positions.kind === "time"
					? timeLabels(i18n, positions.snapshots)
					: positions.names,
			unit,
			yRange,
			yTicks,
			labelRoom,
			pinAxis,
			...formatters(i18n),
			cursor,
			columns,
			width: chartWidth,
			height: chartHeight,
			measureText,
		}),
		[
			entries,
			positions,
			unit,
			yRange,
			yTicks,
			labelRoom,
			pinAxis,
			i18n,
			cursor,
			columns,
			chartWidth,
			chartHeight,
			measureText,
		],
	);
	const overTime = positions.kind === "time";
	const { chart, total } = useMemo(
		() => ({
			chart: chartFor(type, overTime, input, {
				ariaLabel: title,
				width,
				height: chartHeight,
				...surfaceCallbacks(setScene, setSlice),
			}),
			total: PART_OF_WHOLE.has(type) ? totalOf(input) : 0,
		}),
		[type, overTime, input, title, width, chartHeight],
	);
	const readoutWidth = compactReadout ? COMPACT_READOUT_WIDTH : READOUT_WIDTH;
	const anchor = readoutAnchor(
		scene,
		hovered,
		horizontal,
		readoutHeight,
		readoutWidth,
	);
	// A key that moves past what a scrolling card shows brings the position into view.
	const keyed = useRef(false);
	useEffect(() => {
		if (hovered === null || !keyed.current) return;
		keyed.current = false;
		readoutRef.current?.scrollIntoView?.({ block: "nearest" });
	}, [hovered]);
	const dots =
		CROSSHAIR_TYPES.has(type) && hovered !== null
			? hoverDots(scene, hovered)
			: [];

	return (
		<div
			ref={panelNode}
			data-slot="chart-panel"
			data-state={scene === null ? "drawing" : "drawn"}
			data-width={chartWidth || undefined}
			className="relative text-muted-foreground text-xs"
			style={{ width }}
			onKeyDownCapture={() => {
				keyed.current = true;
			}}
			onPointerMoveCapture={() => {
				keyed.current = false;
			}}
			onBlurCapture={() => {
				keyed.current = false;
			}}
		>
			{pinYAxis && scene && (
				// Sticks to the scroller's left edge; its own height is none, so it moves nothing.
				<div
					aria-hidden
					data-slot="chart-pinned-y-axis"
					className="sticky start-0 z-20 h-0"
					style={{ width: scene.chart.x }}
				>
					<div
						className="absolute inset-x-0 top-0 bg-card"
						// The plot's own tick labels are 11px; ending at the plot's foot leaves the
						// group labels below uncovered.
						style={{ height: scene.chart.y + scene.chart.height, fontSize: 11 }}
					>
						{scene.scales.y?.ticks.map((tick) => (
							<span
								key={tick.position}
								className="absolute end-1 -translate-y-1/2 tabular-nums"
								style={{ top: tick.position }}
							>
								{tick.label}
							</span>
						))}
						{unit && <span className="absolute top-0 start-0">{unit}</span>}
					</div>
				</div>
			)}
			{chart}
			{pinAxis && scene && (
				<div
					aria-hidden
					data-slot="chart-pinned-axis"
					className="sticky bottom-0 z-20 bg-card"
					style={{ height: PINNED_STRIP }}
				>
					{scene.scales.x?.ticks.map((tick) => (
						<span
							key={tick.position}
							data-export-text
							className="absolute top-1 -translate-x-1/2 tabular-nums"
							style={{ left: tick.position }}
						>
							{tick.label}
						</span>
					))}
					{unit && (
						<span
							data-export-text
							className="absolute bottom-1 -translate-x-1/2 font-medium"
							style={{ left: scene.chart.x + scene.chart.width / 2 }}
						>
							{unit}
						</span>
					)}
				</div>
			)}
			{type === "pie" ? (
				<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
					<span
						data-export-text
						className="font-semibold text-base text-foreground"
					>
						{formatTick(i18n, total)}
					</span>
					{unit && <span data-export-text>{unit}</span>}
				</div>
			) : (
				unit &&
				!horizontal &&
				type !== "treemap" && (
					<span data-export-text className="absolute top-0 start-0">
						{unit}
					</span>
				)
			)}
			{type === "treemap" && (
				<TreemapLabels
					scene={scene}
					input={input}
					total={total}
					hovered={sliceEntry}
					panel={panelRef.current}
				/>
			)}
			{PART_OF_WHOLE.has(type) && slice && sliceEntry && (
				<div
					data-slot="chart-readout"
					className="pointer-events-none absolute z-10"
					style={readoutBeside(slice, scene)}
				>
					<ChartPieReadout
						entry={sliceEntry}
						value={slice.value}
						share={slice.fraction}
						unit={unit}
					/>
				</div>
			)}
			{dots.length > 0 && (
				<svg
					aria-hidden
					className="pointer-events-none absolute inset-0 size-full"
				>
					{dots.map((point) => (
						<circle
							key={point.entry}
							cx={point.x}
							cy={point.y}
							r={DOT_RADIUS}
							fill={point.color}
						/>
					))}
				</svg>
			)}
			{readout && (
				<div
					ref={readoutRef}
					data-slot="chart-readout"
					className="pointer-events-none absolute z-10"
					style={{
						width: readoutWidth,
						...anchor,
						// A key scrolls the readout and the bar beside it clear of the pinned axis.
						...(pinAxis && {
							scrollMarginTop: BAR_ROOM,
							scrollMarginBottom: PINNED_STRIP + BAR_ROOM,
						}),
					}}
				>
					{readout}
				</div>
			)}
		</div>
	);
}

function readoutAnchor(
	scene: ChartScene | null,
	hovered: number | null,
	horizontal: boolean,
	height: number,
	readoutWidth: number,
) {
	if (!scene || hovered === null) return undefined;
	const { chart, scales } = scene;
	const scale = horizontal ? scales.y : scales.x;
	if (!scale) return undefined;
	const at = scale.map(hovered);
	if (horizontal) {
		const width = Math.min(readoutWidth, chart.width);
		const end = chart.y + chart.height;
		const below = at + READOUT_GAP;
		const top = below + height <= end ? below : at - READOUT_GAP - height;
		return {
			left: Math.min(chart.x + READOUT_GAP, chart.x + chart.width - width),
			top: Math.max(chart.y, Math.min(top, end - height)),
			width,
		};
	}
	const width = Math.max(0, Math.min(readoutWidth, chart.width - FLIP_ROOM));
	const side =
		at + READOUT_GAP + width > chart.x + chart.width
			? at - READOUT_GAP - width
			: at + READOUT_GAP;
	const left = Math.max(chart.x, Math.min(side, chart.x + chart.width - width));
	return { left, top: chart.y, width };
}

function readoutBeside(
	{ x, y }: { x: number; y: number },
	scene: ChartScene | null,
): CSSProperties {
	const width = scene?.width ?? Number.POSITIVE_INFINITY;
	const height = scene?.height ?? Number.POSITIVE_INFINITY;
	const leftward = x + READOUT_GAP + READOUT_WIDTH > width && x > width - x;
	const room = (leftward ? x : width - x) - READOUT_GAP;
	return {
		...(leftward
			? { right: width - x + READOUT_GAP }
			: { left: x + READOUT_GAP }),
		...(y > height / 2
			? { bottom: height - y + READOUT_GAP }
			: { top: y + READOUT_GAP }),
		maxWidth: Math.max(COMPACT_READOUT_WIDTH, Math.min(READOUT_WIDTH, room)),
	};
}

function TreemapLabels({
	scene,
	input,
	total,
	hovered,
	panel,
}: {
	scene: ChartScene | null;
	input: PanelInput;
	total: number;
	hovered: ChartEntry | null | undefined;
	panel: HTMLElement | null;
}) {
	const { i18n } = useLingui();
	// Re-renders on a theme change, so a label picks its colour again.
	useDarkMode();
	// Read from the drawn panel, so an export frame's own font and theme are the ones used.
	const style = panel ? getComputedStyle(panel) : null;
	const size = Number.parseFloat(style?.fontSize ?? "") || TILE_FONT;
	const line =
		Number.parseFloat(style?.lineHeight ?? "") || size * TILE_LEADING;
	const font = (weight: number) =>
		`${weight} ${size}px ${style?.fontFamily || "sans-serif"}`;
	const resolve = (colour: string) =>
		colour.replace(/var\((--[\w-]+)\)/g, (_, name: string) =>
			(style?.getPropertyValue(name) ?? "").trim(),
		);
	const backdrop = backdropOf(panel);
	const entries = new Map(
		shareTotals(input).map((tile) => [tile.key, input.entries[tile.entry]]),
	);
	return tilesOf(scene).map((tile) => {
		const entry = entries.get(tile.key);
		if (!entry) return null;
		const share = i18n.number(tile.value / total, {
			style: "percent",
			maximumFractionDigits: 1,
		});
		const room = tile.width - 2 * TILE_PADDING;
		const height = tile.height - 2 * TILE_PADDING;
		const lines = height / line;
		if (textWidth(share, font(400), size) > room || lines < 1) return null;
		return (
			<div
				key={tile.key}
				aria-hidden
				// The foreground colour stands in where there is no canvas to choose with.
				className="pointer-events-none absolute flex flex-col overflow-hidden whitespace-nowrap text-foreground"
				style={{
					left: tile.x + TILE_PADDING,
					top: tile.y + TILE_PADDING,
					maxWidth: room,
					maxHeight: height,
					color:
						backdrop &&
						readableOn(
							resolve(entry.colour),
							backdrop,
							hovered && hovered !== entry ? DIMMED_OPACITY : 1,
						),
				}}
			>
				{entry.label &&
					textWidth(entry.label, font(600), size) <= room &&
					lines >= 2 && (
						<span data-export-text className="font-semibold">
							{entry.label}
						</span>
					)}
				<span data-export-text>{share}</span>
			</div>
		);
	});
}

// The nearest painted background behind the panel: a card, or the assistant's page.
function backdropOf(element: Element | null) {
	for (let node = element; node; node = node.parentElement) {
		const colour = getComputedStyle(node).backgroundColor;
		if (colour && colour !== "transparent" && colour !== "rgba(0, 0, 0, 0)")
			return colour;
	}
	return undefined;
}

let canvas: CanvasRenderingContext2D | null | undefined;
function canvasContext() {
	if (canvas === undefined)
		canvas =
			typeof CanvasRenderingContext2D === "undefined"
				? null
				: document
						.createElement("canvas")
						.getContext("2d", { willReadFrequently: true });
	return canvas;
}

function textWidth(text: string, font: string, size: number) {
	const context = canvasContext();
	if (!context) return text.length * TILE_CHAR * size;
	context.font = font;
	return context.measureText(text).width;
}

// Black on a tile, as painted over its backdrop at its opacity, lighter than luminance 0.179, white on a
// darker one: there the two contrasts meet, so every tile keeps at least 4.58:1.
function readableOn(colour: string, backdrop: string, opacity: number) {
	const context = canvasContext();
	if (!context) return undefined;
	context.clearRect(0, 0, 1, 1);
	for (const [fill, alpha] of [
		[backdrop, 1],
		[colour, opacity],
	] as const) {
		const painted = UNREAD.some((sentinel) => {
			context.fillStyle = sentinel;
			context.fillStyle = fill;
			return context.fillStyle !== sentinel;
		});
		if (!painted) return undefined;
		context.globalAlpha = alpha;
		context.fillRect(0, 0, 1, 1);
	}
	context.globalAlpha = 1;
	const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
	const linear = (channel: number) => {
		const value = channel / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	const luminance =
		0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
	return luminance > 0.179 ? "#000" : "#fff";
}

const isTile = (
	datum: unknown,
): datum is { data: { key: string; value: number } } =>
	typeof datum === "object" &&
	datum !== null &&
	"data" in datum &&
	isRow(datum.data) &&
	"key" in datum.data;

function tilesOf(scene: ChartScene | null) {
	const tiles: {
		key: string;
		value: number;
		x: number;
		y: number;
		width: number;
		height: number;
	}[] = [];
	const walk = (nodes: readonly SceneNode[]) => {
		for (const node of nodes) {
			if (node.kind === "group") walk(node.children);
			const datum = node.kind === "rect" && node.interaction?.point?.datum;
			if (node.kind === "rect" && isTile(datum)) {
				const { x, y, width, height } = node;
				tiles.push({
					key: datum.data.key,
					value: datum.data.value,
					x,
					y,
					width,
					height,
				});
			}
		}
	};
	walk(scene?.nodes ?? []);
	return tiles;
}

const isRow = (datum: unknown): datum is { entry: number; value: number } =>
	typeof datum === "object" &&
	datum !== null &&
	"entry" in datum &&
	"value" in datum;

// The library's own focused dots would draw a hidden circle at every point, which a
// year of hours cannot afford.
function hoverDots(scene: ChartScene | null, hovered: number) {
	const entries = new Map<
		number,
		{
			net: number;
			dots: { x: number; y: number; color: string; value: number }[];
		}
	>();
	for (const point of scene?.points ?? []) {
		const { datum, y1Value: low, y2Value: high } = point;
		if (point.xValue !== hovered || !isRow(datum) || datum.value === 0)
			continue;
		const edge =
			typeof low === "number" && typeof high === "number"
				? scene?.scales.y?.map(Math.abs(low) > Math.abs(high) ? low : high)
				: undefined;
		const entry = entries.get(datum.entry) ?? { net: 0, dots: [] };
		entry.net += datum.value;
		entry.dots.push({
			x: point.x,
			y: edge ?? point.y,
			color: point.color,
			value: datum.value,
		});
		entries.set(datum.entry, entry);
	}
	return [...entries].flatMap(([entry, { net, dots }]) => {
		const dot = dots.find((dot) => Math.sign(dot.value) === Math.sign(net));
		return dot ? [{ entry, x: dot.x, y: dot.y, color: dot.color }] : [];
	});
}
