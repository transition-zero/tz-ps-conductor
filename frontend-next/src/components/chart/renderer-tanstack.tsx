import { useLingui } from "@lingui/react";
import type { ChartScene } from "@tanstack/charts";
import { createChartCursor } from "@tanstack/charts/cursor";
import { Chart } from "@tanstack/charts/react";
import { useEffect, useMemo, useState } from "react";
import { formatTick, formatValue } from "@/components/chart/format";
import {
	areaDefinition,
	barDefinition,
	columnDefinition,
	lineDefinition,
	type PanelInput,
	pieDefinition,
	pieTotals,
	stackedAreaDefinition,
	stackedColumnDefinition,
	stackedLineDefinition,
} from "@/components/chart/renderer-tanstack-definitions";
import type { ChartPanelProps, ChartType } from "@/components/chart/types";

const HEIGHT = 280;
const READOUT_GAP = 12;
// The readout card's own width, `w-60`.
const READOUT_WIDTH = 240;
const DOT_RADIUS = 3.5;
const CROSSHAIR_TYPES = new Set<ChartType>([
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
}

// Each type's definition infers its own datum, so each is handed to <Chart> on its own.
function chartFor(
	type: ChartType,
	overTime: boolean,
	input: PanelInput,
	surface: Surface,
) {
	switch (type) {
		case "column":
			return <Chart definition={columnDefinition(input)} {...surface} />;
		case "stacked-column":
			return <Chart definition={stackedColumnDefinition(input)} {...surface} />;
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
			return <Chart definition={pieDefinition(input)} {...surface} />;
	}
}

export function ChartPanel({
	type,
	title,
	entries,
	positions,
	unit,
	yRange,
	width,
	height = HEIGHT,
	hovered = null,
	onHover,
	readout,
}: ChartPanelProps) {
	const { i18n } = useLingui();
	const [cursor] = useState(() => createChartCursor<number, number>());
	const [scene, setScene] = useState<ChartScene | null>(null);
	const horizontal = type === "bar" && positions.kind === "groups";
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

	const input = useMemo<PanelInput>(
		() => ({
			entries,
			labels:
				positions.kind === "time"
					? positions.snapshots.map((snapshot) => snapshot.label)
					: positions.names,
			unit,
			yRange,
			formatTick: (value, step) => formatTick(i18n, value, step),
			formatValue: (value) => formatValue(i18n, value),
			cursor,
		}),
		[entries, positions, unit, yRange, i18n, cursor],
	);
	const overTime = positions.kind === "time";
	const { chart, total } = useMemo(
		() => ({
			chart: chartFor(type, overTime, input, {
				ariaLabel: title,
				width,
				height,
				onRender: (context) => setScene(context.scene),
			}),
			total:
				type === "pie"
					? pieTotals(input).reduce((sum, slice) => sum + slice.value, 0)
					: 0,
		}),
		[type, overTime, input, title, width, height],
	);
	const anchor = readoutAnchor(scene, hovered, horizontal);
	const dots =
		CROSSHAIR_TYPES.has(type) && hovered !== null
			? hoverDots(scene, hovered)
			: [];

	return (
		<div className="relative text-muted-foreground text-xs" style={{ width }}>
			{chart}
			{type === "pie" ? (
				<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
					<span className="font-semibold text-base text-foreground">
						{formatTick(i18n, total)}
					</span>
					{unit && <span>{unit}</span>}
				</div>
			) : (
				unit &&
				!horizontal && <span className="absolute top-0 start-0">{unit}</span>
			)}
			{dots.length > 0 && (
				<svg
					aria-hidden
					className="pointer-events-none absolute inset-0 size-full"
				>
					{dots.map((point) => (
						<circle
							key={String(point.group)}
							cx={point.x}
							cy={point.y}
							r={DOT_RADIUS}
							fill={point.color}
						/>
					))}
				</svg>
			)}
			{readout && (
				<div className="pointer-events-none absolute z-10" style={anchor}>
					{readout}
				</div>
			)}
		</div>
	);
}

// Right of the hovered position, or left of it where the card would pass the edge,
// then kept inside the plot. On a bar chart, below the row, or above it in the lower
// half of the plot.
function readoutAnchor(
	scene: ChartScene | null,
	hovered: number | null,
	horizontal: boolean,
) {
	if (!scene || hovered === null) return undefined;
	const { chart, scales } = scene;
	const scale = horizontal ? scales.y : scales.x;
	if (!scale) return undefined;
	const at = scale.map(hovered);
	if (horizontal) {
		const left = chart.x + READOUT_GAP;
		return at > chart.y + chart.height / 2
			? { left, bottom: scene.height - at + READOUT_GAP }
			: { left, top: at + READOUT_GAP };
	}
	const side =
		at + READOUT_GAP + READOUT_WIDTH > chart.x + chart.width
			? at - READOUT_GAP - READOUT_WIDTH
			: at + READOUT_GAP;
	const left = Math.max(
		chart.x,
		Math.min(side, chart.x + chart.width - READOUT_WIDTH),
	);
	return { left, top: chart.y };
}

// One dot per entry on the crosshair, none for an entry at zero. The library's own
// focused dots would draw a hidden circle at every point, which a year of hours cannot
// afford. A stacked layer's dot sits on its far edge.
function hoverDots(scene: ChartScene | null, hovered: number) {
	const dots = new Map<unknown, { x: number; y: number; color: string }>();
	for (const point of scene?.points ?? []) {
		const { datum, y1Value: low, y2Value: high } = point;
		if (point.xValue !== hovered || dots.has(point.group)) continue;
		if (
			datum &&
			typeof datum === "object" &&
			"value" in datum &&
			datum.value === 0
		)
			continue;
		const edge =
			typeof low === "number" && typeof high === "number"
				? scene?.scales.y?.map(Math.abs(low) > Math.abs(high) ? low : high)
				: undefined;
		dots.set(point.group, { ...point, y: edge ?? point.y });
	}
	return [...dots.entries()].map(([group, dot]) => ({ group, ...dot }));
}
