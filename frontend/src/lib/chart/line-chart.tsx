import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { formatDate } from "#/lib/format-date";
import { formatNumber } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	type ChartLines,
	chartLines,
	firstIndexAbove,
	firstIndexAtLeast,
} from "./chart-series";
import { reduceLines } from "./reduce";

interface Hover {
	left: number;
	label: string;
	values: string[];
}

export interface ChartLine {
	name: string;
	values: readonly ExtendedFloat[];
}

// `--chart-series-1` to `-8` in the theme, reused in turn past the eighth line.
const LINE_COLOURS = 8;

const MIN_DRAG = 4;

// In the chart's x units: seconds since the epoch on a date axis, else the position.
// A point whose x or y is NaN is not drawn.
export interface ChartPoints {
	xs: ArrayLike<number>;
	ys: ArrayLike<number>;
}

type LineChartProps = {
	labels: readonly string[];
	label: string;
	height?: number;
	points?: ChartPoints;
	// Draws the x axis as positions even where the labels read as dates.
	isPositional?: boolean;
	// Opens zoomed to this many leading steps.
	initialSteps?: number;
	// A bare line: no axes, hover or zoom.
	compact?: boolean;
	// A translucent band over these steps, from `from` to `to` inclusive, behind the
	// line. It moves with the x axis and changing it does not reset the zoom.
	highlight?: { from: number; to: number };
	// A click that is not a zoom's drag, with the step under the pointer.
	onStepClick?: (step: number) => void;
} & (
	| { values: readonly ExtendedFloat[]; lines?: undefined }
	// Several lines over `labels`, with a legend naming them and the span shown.
	| { lines: readonly ChartLine[]; values?: undefined }
);

const NO_VALUES: readonly ExtendedFloat[] = [];

function useColours(): string {
	const [version, setVersion] = useState(0);
	useEffect(() => {
		const observer = new MutationObserver(() => setVersion((n) => n + 1));
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class"],
		});
		return () => observer.disconnect();
	}, []);
	return String(version);
}

export function LineChart({
	labels,
	values = NO_VALUES,
	lines,
	label,
	height = 160,
	points,
	isPositional,
	initialSteps,
	compact = false,
	highlight,
	onStepClick,
}: LineChartProps) {
	const shownLines = useMemo(
		() => lines ?? [{ name: label, values }],
		[lines, label, values],
	);
	const series = useMemo(
		() =>
			chartLines(
				lines === undefined ? labels.slice(0, values.length) : labels,
				shownLines.map((line) => line.values),
				isPositional,
			),
		[labels, lines, values, shownLines, isPositional],
	);
	const host = useRef<HTMLDivElement>(null);
	const from = highlight?.from;
	const to = highlight?.to;
	const band = useMemo(() => bandOf(series.xs, from, to), [series, from, to]);
	const bandNow = useRef(band);
	const repaintBand = useRef<() => void>(() => {});
	const reset = useRef<() => void>(() => {});
	const stepClick = useRef(onStepClick);
	useEffect(() => {
		stepClick.current = onStepClick;
	}, [onStepClick]);
	const theme = useColours();
	const [hover, setHover] = useState<Hover>();
	const [zoomed, setZoomed] = useState(false);
	const [span, setSpan] = useState<[number, number]>();
	const colours = useMemo(
		() =>
			lines === undefined
				? ["--chart-2"]
				: lines.map(
						(_, index) => `--chart-series-${(index % LINE_COLOURS) + 1}`,
					),
		[lines],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `theme` re-reads the theme's tokens.
	useEffect(() => {
		const element = host.current;
		if (element === null || series.xs.length === 0) {
			return;
		}
		setZoomed(false);
		setHover(undefined);
		const chart = drawChart(
			element,
			series,
			colours,
			height,
			points,
			initialSteps,
			compact,
			() => bandNow.current,
			{
				onHover: (index, left) =>
					setHover(
						index === undefined
							? undefined
							: {
									left,
									label: labels[index] ?? "",
									values: shownLines.map((line) => shown(line.values[index])),
								},
					),
				onZoom: setZoomed,
				onView: (from, to) => setSpan([from, to]),
				onStepClick: (index) => stepClick.current?.(index),
			},
		);
		reset.current = chart.reset;
		repaintBand.current = chart.repaintBand;
		return chart.destroy;
	}, [
		series,
		labels,
		shownLines,
		colours,
		height,
		points,
		initialSteps,
		compact,
		theme,
	]);
	useEffect(() => {
		bandNow.current = band;
		repaintBand.current();
	}, [band]);
	const spanLabel = (index: number) => {
		return series.isDated
			? formatDate(
					new Date((series.xs[index] as number) * 1000).toISOString(),
					"utc",
				)
			: (labels[index] ?? "");
	};

	return (
		<div className="relative">
			{lines !== undefined && (
				<div className="mb-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
					<ul aria-label="Lines" className="flex flex-wrap gap-x-4 gap-y-1">
						{lines.map((line, index) => (
							<li key={line.name} className="inline-flex items-center gap-1.5">
								<span
									aria-hidden="true"
									className="h-0.75 w-3.5"
									style={{ background: `var(${colours[index]})` }}
								/>
								{line.name}
							</li>
						))}
					</ul>
					{span !== undefined && (
						<span className="ms-auto text-muted-foreground">
							Showing {spanLabel(span[0])} to {spanLabel(span[1])} · drag to
							zoom
						</span>
					)}
				</div>
			)}
			<div
				ref={host}
				data-chart=""
				role="img"
				aria-label={label}
				style={{ height }}
				className="w-full"
			/>
			{hover !== undefined && (
				<div
					role="tooltip"
					className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-popover-foreground text-xs shadow-md"
					style={{ left: hover.left }}
				>
					<span className="text-muted-foreground">{hover.label}</span>
					{lines === undefined ? (
						<>
							{" · "}
							<span className="font-medium tabular-nums">
								{hover.values[0]}
							</span>
						</>
					) : (
						<dl className="mt-0.5 grid grid-cols-[auto_auto] gap-x-3">
							{lines.map((line, index) => (
								<div key={line.name} className="contents">
									<dt className="inline-flex items-center gap-1.5">
										<span
											aria-hidden="true"
											className="h-0.75 w-2.5"
											style={{ background: `var(${colours[index]})` }}
										/>
										{line.name}
									</dt>
									<dd className="text-end font-medium tabular-nums">
										{hover.values[index]}
									</dd>
								</div>
							))}
						</dl>
					)}
				</div>
			)}
			{zoomed && !compact && (
				<Button
					variant="outline"
					size="xs"
					className="absolute top-1 right-1"
					onClick={() => reset.current()}
				>
					Reset zoom
				</Button>
			)}
		</div>
	);
}

function shown(value: ExtendedFloat | undefined): string {
	return typeof value === "number" ? formatNumber(value) : (value ?? "");
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30.5 * DAY;
const YEAR = 365 * DAY;

const TIME_INCREMENTS = [
	1,
	5,
	10,
	15,
	30,
	MINUTE,
	5 * MINUTE,
	10 * MINUTE,
	15 * MINUTE,
	30 * MINUTE,
	HOUR,
	2 * HOUR,
	3 * HOUR,
	4 * HOUR,
	6 * HOUR,
	8 * HOUR,
	12 * HOUR,
	DAY,
	2 * DAY,
	3 * DAY,
	4 * DAY,
	5 * DAY,
	6 * DAY,
	7 * DAY,
	8 * DAY,
	9 * DAY,
	10 * DAY,
	15 * DAY,
	MONTH,
	2 * MONTH,
	3 * MONTH,
	4 * MONTH,
	6 * MONTH,
	YEAR,
	2 * YEAR,
	5 * YEAR,
	10 * YEAR,
	25 * YEAR,
	50 * YEAR,
	100 * YEAR,
];

function smallestStep(xs: ArrayLike<number>): number | undefined {
	let step = Number.POSITIVE_INFINITY;
	for (let index = 1; index < xs.length; index += 1) {
		step = Math.min(step, (xs[index] as number) - (xs[index - 1] as number));
	}
	return Number.isFinite(step) ? step : undefined;
}

// Every finite value a whole number, such as a status of 0 and 1.
function isWhole(values: ArrayLike<number> | undefined): boolean {
	let seen = false;
	for (let index = 0; index < (values?.length ?? 0); index += 1) {
		const value = values?.[index] as number;
		if (!Number.isNaN(value)) {
			if (!Number.isInteger(value)) {
				return false;
			}
			seen = true;
		}
	}
	return seen;
}

function isoAxisLabels(
	_u: uPlot,
	splits: number[],
	_axisIdx: number,
	_foundSpace: number,
	foundIncr: number,
): string[] {
	return splits.map((at) => {
		const iso = new Date(at * 1000).toISOString();
		return foundIncr >= DAY
			? iso.slice(0, 10)
			: `${iso.slice(0, 10)}\n${iso.slice(11, foundIncr < 60 ? 19 : 16)}`;
	});
}

// The labels' own width, the tick and the gap, so a long number is not cut.
function widestLabel(
	u: uPlot,
	values: string[] | null,
	axisIndex: number,
	cycle: number,
): number {
	const axis = u.axes[axisIndex] as uPlot.Axis;
	if (cycle > 1 || values === null) {
		return (axis as { _size?: number })._size ?? 56;
	}
	u.ctx.font = axis.font?.[0] ?? u.ctx.font;
	const widest = Math.max(
		0,
		...values.map((text) => u.ctx.measureText(text).width / uPlot.pxRatio),
	);
	return Math.ceil(widest) + (axis.ticks?.size ?? 10) + (axis.gap ?? 5);
}

// uPlot pads the right by half the y axis, less than half a date label centred on the
// last tick.
function halfDateLabel(u: uPlot): number {
	u.ctx.font = u.axes[0]?.font?.[0] ?? u.ctx.font;
	return (
		Math.ceil(u.ctx.measureText("0000-00-00").width / uPlot.pxRatio / 2) + 2
	);
}

function drawChart(
	element: HTMLDivElement,
	{ xs, ys: lines, isDated }: ChartLines,
	colours: readonly string[],
	height: number,
	points: ChartPoints | undefined,
	initialSteps: number | undefined,
	compact: boolean,
	band: () => [number, number] | undefined,
	on: {
		onHover: (index: number | undefined, left: number) => void;
		onZoom: (zoomed: boolean) => void;
		onView: (from: number, to: number) => void;
		onStepClick: (index: number) => void;
	},
) {
	const style = getComputedStyle(element);
	const token = (name: string) => style.getPropertyValue(name).trim();
	const font = `12px ${style.fontFamily}`;
	const steps = uPlot.paths.stepped?.({ align: 1 });
	const timestep = isDated ? smallestStep(xs) : undefined;
	const axis = {
		stroke: token("--muted-foreground"),
		font,
		grid: { stroke: token("--border"), width: 1 },
		ticks: { stroke: token("--border"), width: 1 },
	};
	const last = xs.length - 1;
	let zoom: [number, number] | undefined =
		initialSteps !== undefined && initialSteps < xs.length
			? [xs[0] as number, xs[initialSteps - 1] as number]
			: undefined;
	let kept: number[] = [];
	// The view carries one extra point a step past the last, so the last step has width.
	let tailed = false;
	const lastStep =
		xs.length > 1 ? (xs[last] as number) - (xs[last - 1] as number) : 1;
	let dragging = false;
	let pointed: number | undefined;
	let bandBox: HTMLDivElement | undefined;

	const paintBand = (u: uPlot) => {
		const range = band();
		if (range === undefined) {
			bandBox?.remove();
			bandBox = undefined;
			delete element.dataset.band;
			return;
		}
		element.dataset.band = range.join(",");
		if (bandBox === undefined) {
			bandBox = document.createElement("div");
			bandBox.dataset.bandBox = "";
			Object.assign(bandBox.style, {
				position: "absolute",
				top: "0",
				height: "100%",
				background: token("--muted-foreground"),
				opacity: "0.12",
				pointerEvents: "none",
			});
			u.under.append(bandBox);
		}
		const edge = u.bbox.width / uPlot.pxRatio;
		const right = Math.min(u.valToPos(range[1], "x"), edge);
		const left = u.valToPos(range[0], "x");
		bandBox.style.left = `${left}px`;
		bandBox.style.width = `${Math.max(right - left, 1)}px`;
	};

	const view = (buckets: number): uPlot.AlignedData => {
		const from =
			zoom === undefined ? 0 : Math.max(0, firstIndexAtLeast(xs, zoom[0]) - 1);
		const to =
			zoom === undefined ? last : Math.min(last, firstIndexAbove(xs, zoom[1]));
		kept = reduceLines(lines, from, to, buckets);
		if (to === last && kept.length > 0 && kept[kept.length - 1] !== last) {
			kept.push(last);
		}
		if (kept.length > 0) {
			const first =
				zoom === undefined ? 0 : Math.min(last, firstIndexAtLeast(xs, zoom[0]));
			const final =
				zoom === undefined
					? last
					: Math.max(first, firstIndexAbove(xs, zoom[1]) - 1);
			on.onView(first, final);
		}
		tailed = kept[kept.length - 1] === last;
		const x = kept.map((index) => xs[index] as number);
		if (tailed) {
			x.push((xs[last] as number) + lastStep);
		}
		return [
			Float64Array.from(x),
			...lines.map((ys) => {
				const values = kept.map((index) => {
					const value = ys[index] as number;
					return Number.isNaN(value) ? null : value;
				});
				if (tailed) {
					values.push(isWhole(ys) ? (values[values.length - 1] ?? null) : null);
				}
				return values;
			}),
		];
	};

	const width = () => Math.max(element.getBoundingClientRect().width, 1);
	const plot = new uPlot(
		{
			width: width(),
			height,
			legend: { show: false },
			tzDate: (seconds) => uPlot.tzDate(new Date(seconds * 1000), "UTC"),
			scales: {
				x: {
					time: isDated,
					// A view that reaches the last step runs on to the end of the band, so
					// the last step has room for its own band.
					range: (_u, min, max) => {
						const [low, high] = zoom ?? [min, max];
						const end = band()?.[1];
						return end !== undefined && high >= (xs[last] as number)
							? [low, Math.max(high, end)]
							: [low, high];
					},
				},
				...(points !== undefined && {
					y: {
						range: (_u: uPlot, min: number | null, max: number | null) => {
							const [pointsLow, pointsHigh] = extent(
								points,
								zoom ?? [xs[0] as number, xs[last] as number],
							);
							const low = Math.min(min ?? pointsLow, pointsLow);
							const high = Math.max(max ?? pointsHigh, pointsHigh);
							return Number.isFinite(low) && Number.isFinite(high)
								? uPlot.rangeNum(low, high, 0.1, true)
								: [0, 1];
						},
					},
				}),
			},
			padding: compact
				? [2, 2, 2, 2]
				: [null, isDated ? halfDateLabel : null, null, null],
			axes: compact
				? [{ show: false }, { show: false }]
				: [
						{
							...axis,
							...(isDated && { space: 80, values: isoAxisLabels }),
							...(timestep !== undefined && {
								incrs: TIME_INCREMENTS.filter((span) => span >= timestep),
							}),
						},
						{ ...axis, size: widestLabel },
					],
			series: [
				{},
				...colours.map((colour, index) => ({
					stroke: token(colour),
					width: 1.3,
					points: { show: false },
					spanGaps: false,
					...(steps !== undefined && isWhole(lines[index]) && { paths: steps }),
				})),
			],
			cursor: compact
				? { show: false }
				: {
						drag: { x: true, y: false, setScale: false },
						points: {
							size: 7,
							fill: (_u: uPlot, index: number) =>
								token(colours[index - 1] ?? ""),
						},
						bind: {
							dblclick: () => () => {
								reset();
								return null;
							},
						},
					},
			hooks: {
				draw: [
					(u) => {
						paintBand(u);
						element.dataset.yRange = `${u.scales.y?.min},${u.scales.y?.max}`;
						if (points !== undefined) {
							element.dataset.markers = String(
								drawPoints(u, points, token("--warning-accent")),
							);
						}
					},
				],
				setCursor: [
					(u) => {
						const index = u.cursor.idx;
						pointed =
							index === null || index === undefined
								? undefined
								: (kept[index] ?? (tailed ? last : undefined));
						on.onHover(
							dragging ? undefined : pointed,
							(u.cursor.left ?? 0) + u.bbox.left / uPlot.pxRatio,
						);
					},
				],
				setSelect: [
					(u) => {
						if (u.select.width < MIN_DRAG) {
							return;
						}
						zoom = [
							u.posToVal(u.select.left, "x"),
							u.posToVal(u.select.left + u.select.width, "x"),
						];
						u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
						redraw();
						on.onZoom(true);
					},
				],
			},
		},
		view(width()),
		element,
	);

	let pressedAt = 0;
	const startDrag = (event: MouseEvent) => {
		dragging = true;
		pressedAt = event.clientX;
		on.onHover(undefined, 0);
	};
	const click = (event: MouseEvent) => {
		if (
			Math.abs(event.clientX - pressedAt) < MIN_DRAG &&
			pointed !== undefined
		) {
			on.onStepClick(pointed);
		}
	};
	plot.over.addEventListener("click", click);
	const endDrag = () => {
		dragging = false;
	};
	plot.over.addEventListener("mousedown", startDrag);
	document.addEventListener("mouseup", endDrag);
	const box = plot.over.querySelector<HTMLElement>(".u-select");
	if (box !== null) {
		box.style.background =
			"color-mix(in oklab, var(--chart-2) 30%, transparent)";
		box.style.borderInline = "1px solid var(--chart-2)";
	}

	const plotWidth = () =>
		Math.max(1, Math.round(plot.bbox.width / uPlot.pxRatio));
	function redraw() {
		plot.setData(view(plotWidth()), true);
		element.dataset.points = String(kept.length);
	}
	function reset() {
		zoom = undefined;
		redraw();
		on.onZoom(false);
	}
	redraw();
	if (zoom !== undefined) {
		on.onZoom(true);
	}

	const observer = new ResizeObserver(() => {
		plot.setSize({ width: width(), height });
		redraw();
	});
	observer.observe(element);

	return {
		reset,
		repaintBand: redraw,
		destroy() {
			observer.disconnect();
			document.removeEventListener("mouseup", endDrag);
			plot.destroy();
		},
	};
}

// The band's x range: its first step to the step after its last, which for the last
// step of the axis is one step on from it.
function bandOf(
	xs: ArrayLike<number>,
	from: number | undefined,
	to: number | undefined,
): [number, number] | undefined {
	if (from === undefined || to === undefined || xs.length === 0) {
		return undefined;
	}
	const first = Math.max(0, from);
	const last = Math.min(xs.length - 1, to);
	if (first > last) {
		return undefined;
	}
	const start = xs[first] as number;
	const after =
		last + 1 < xs.length
			? (xs[last + 1] as number)
			: (xs[last] as number) +
				(xs.length > 1 ? (xs[last] as number) - (xs[last - 1] as number) : 1);
	return [start, after];
}

// The y extent of the points inside the x window, as drawPoints shows them.
function extent(
	points: ChartPoints | undefined,
	[from, to]: [number, number],
): [number, number] {
	let low = Number.POSITIVE_INFINITY;
	let high = Number.NEGATIVE_INFINITY;
	for (let index = 0; index < (points?.ys.length ?? 0); index += 1) {
		const x = points?.xs[index] as number;
		const y = points?.ys[index] as number;
		if (x >= from && x <= to && Number.isFinite(y)) {
			low = Math.min(low, y);
			high = Math.max(high, y);
		}
	}
	return [low, high];
}

// The points inside the shown x range, as dots; returns how many it drew.
function drawPoints(u: uPlot, { xs, ys }: ChartPoints, fill: string): number {
	const { min = 0, max = 0 } = u.scales.x ?? {};
	const radius = 2.5 * uPlot.pxRatio;
	let drawn = 0;
	u.ctx.save();
	u.ctx.fillStyle = fill;
	for (let index = 0; index < xs.length; index += 1) {
		const x = xs[index] as number;
		const y = ys[index] as number;
		if (!(x >= min && x <= max) || !Number.isFinite(y)) {
			continue;
		}
		u.ctx.beginPath();
		u.ctx.arc(
			u.valToPos(x, "x", true),
			u.valToPos(y, "y", true),
			radius,
			0,
			2 * Math.PI,
		);
		u.ctx.fill();
		drawn += 1;
	}
	u.ctx.restore();
	return drawn;
}
