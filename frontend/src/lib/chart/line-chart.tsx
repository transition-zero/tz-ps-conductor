import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { formatNumber } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import { Button } from "#/ui/components/button";
import { type ChartSeries, chartSeries, firstIndex } from "./chart-series";
import { reduceMinMax } from "./reduce";

interface Hover {
	left: number;
	label: string;
	value: string;
}

const MIN_DRAG = 4;

// In the chart's x units: seconds since the epoch on a date axis, else the position.
// A point whose x or y is NaN is not drawn.
export interface ChartPoints {
	xs: ArrayLike<number>;
	ys: ArrayLike<number>;
}

interface LineChartProps {
	labels: readonly string[];
	values: readonly ExtendedFloat[];
	label: string;
	height?: number;
	points?: ChartPoints;
	// Opens zoomed to this many leading steps.
	initialSteps?: number;
}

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
	values,
	label,
	height = 160,
	points,
	initialSteps,
}: LineChartProps) {
	const series = useMemo(() => chartSeries(labels, values), [labels, values]);
	const host = useRef<HTMLDivElement>(null);
	const reset = useRef<() => void>(() => {});
	const colours = useColours();
	const [hover, setHover] = useState<Hover>();
	const [zoomed, setZoomed] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `colours` re-reads the theme's tokens.
	useEffect(() => {
		const element = host.current;
		if (element === null || series.xs.length === 0) {
			return;
		}
		setZoomed(false);
		setHover(undefined);
		const chart = drawChart(element, series, height, points, initialSteps, {
			onHover: (index, left) =>
				setHover(
					index === undefined
						? undefined
						: {
								left,
								label: labels[index] ?? "",
								value: shown(values[index]),
							},
				),
			onZoom: setZoomed,
		});
		reset.current = chart.reset;
		return chart.destroy;
	}, [series, labels, values, height, points, initialSteps, colours]);

	return (
		<div className="relative">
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
					className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-popover-foreground text-xs shadow-md"
					style={{ left: hover.left }}
				>
					<span className="text-muted-foreground">{hover.label}</span>
					{" · "}
					<span className="font-medium tabular-nums">{hover.value}</span>
				</div>
			)}
			{zoomed && (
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

function drawChart(
	element: HTMLDivElement,
	{ xs, ys, dated }: ChartSeries,
	height: number,
	points: ChartPoints | undefined,
	initialSteps: number | undefined,
	on: {
		onHover: (index: number | undefined, left: number) => void;
		onZoom: (zoomed: boolean) => void;
	},
) {
	const style = getComputedStyle(element);
	const token = (name: string) => style.getPropertyValue(name).trim();
	const font = `12px ${style.fontFamily}`;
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

	const view = (buckets: number): uPlot.AlignedData => {
		const from =
			zoom === undefined ? 0 : Math.max(0, firstIndex(xs, zoom[0]) - 1);
		const to =
			zoom === undefined ? last : Math.min(last, firstIndex(xs, zoom[1], true));
		kept = reduceMinMax(ys, from, to, buckets);
		return [
			Float64Array.from(kept, (index) => xs[index] as number),
			kept.map((index) => {
				const value = ys[index] as number;
				return Number.isNaN(value) ? null : value;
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
					time: dated,
					range: (_u, min, max) => zoom ?? [min, max],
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
			axes: [axis, { ...axis, size: 56 }],
			series: [
				{},
				{
					stroke: token("--chart-2"),
					width: 1.3,
					points: { show: false },
					spanGaps: false,
				},
			],
			cursor: {
				drag: { x: true, y: false, setScale: false },
				points: { size: 7, fill: token("--chart-2") },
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
						on.onHover(
							index === null || index === undefined ? undefined : kept[index],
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
		destroy() {
			observer.disconnect();
			plot.destroy();
		},
	};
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
