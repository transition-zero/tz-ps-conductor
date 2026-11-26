import { type PointerEvent, useCallback, useRef, useState } from "react";
import { ChartPanel } from "@/components/chart/renderer-tanstack";
import type {
	ChartPanelProps,
	ChartType,
	PlotRect,
} from "@/components/chart/types";

// A point scale puts the first and last positions on the plot's edges; a band scale
// gives each position an equal slot.
const POINT_TYPES = new Set<ChartType>([
	"line",
	"area",
	"stacked-area",
	"stacked-line",
]);

// The platform's own double-click interval is not exposed; 500ms is Windows' default.
const DOUBLE_CLICK_MS = 500;

/**
 * A panel over time that zooms to the positions a drag across it covers, and resets on
 * a double-click. The double-click is read from pointer events because `onDoubleClick`
 * on a plain element breaks a lint rule.
 */
export function ChartZoom({
	onZoom,
	onReset,
	...panel
}: ChartPanelProps & {
	onZoom: (from: number, to: number) => void;
	onReset: () => void;
}) {
	const plot = useRef<PlotRect>({ x: 0, y: 0, width: 0, height: 0 });
	const onPlot = useCallback((next: PlotRect) => {
		plot.current = next;
	}, []);
	const [span, setSpan] = useState<[number, number] | null>(null);
	const clicked = useRef(Number.NEGATIVE_INFINITY);
	const count =
		panel.positions.kind === "time"
			? panel.positions.snapshots.length
			: panel.positions.names.length;
	const point = POINT_TYPES.has(panel.type);

	const positionAt = (event: PointerEvent<HTMLDivElement>) => {
		const { x, width } = plot.current;
		const left = event.currentTarget.getBoundingClientRect().left;
		const ratio = width > 0 ? (event.clientX - left - x) / width : 0;
		const position = point
			? Math.round(ratio * (count - 1))
			: Math.floor(ratio * count);
		return Math.max(0, Math.min(count - 1, position));
	};
	const edgeOf = (position: number) =>
		plot.current.x +
		plot.current.width *
			(point ? position / Math.max(1, count - 1) : position / count);

	const [from = 0, to = 0] = span ? [...span].sort((a, b) => a - b) : [];

	return (
		<div
			className="relative cursor-crosshair select-none"
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture?.(event.pointerId);
				const position = positionAt(event);
				setSpan([position, position]);
			}}
			onPointerMove={(event) => {
				if (!span) return;
				const position = positionAt(event);
				if (position !== span[1]) setSpan([span[0], position]);
			}}
			onPointerUp={(event) => {
				if (span && to > from) onZoom(from, to);
				else if (span && event.timeStamp - clicked.current < DOUBLE_CLICK_MS) {
					clicked.current = Number.NEGATIVE_INFINITY;
					onReset();
				} else if (span) clicked.current = event.timeStamp;
				setSpan(null);
			}}
		>
			<ChartPanel {...panel} onPlot={onPlot} />
			{span && (
				<div
					aria-hidden
					data-slot="chart-zoom"
					className="pointer-events-none absolute border border-brand bg-brand/14"
					style={{
						top: plot.current.y,
						height: plot.current.height,
						left: edgeOf(from),
						width: edgeOf(to + (point ? 0 : 1)) - edgeOf(from),
					}}
				/>
			)}
		</div>
	);
}
