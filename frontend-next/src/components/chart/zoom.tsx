import { type PointerEvent, useCallback, useRef, useState } from "react";
import {
	ChartPanel,
	CROSSHAIR_TYPES,
} from "@/components/chart/renderer-tanstack";
import type { ChartPanelProps, PlotRect } from "@/components/chart/types";

// The platform's own double-click interval and distance are not exposed; these are
// Windows' defaults.
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 4;

/**
 * A panel over time that zooms to the positions a drag across its plot covers, and
 * resets on a double-click there. The double-click is read from pointer events
 * because `onDoubleClick` on a plain element breaks a lint rule.
 */
export function ChartZoom({
	onZoom,
	onReset,
	onPlot,
	...panel
}: ChartPanelProps & {
	onZoom: (from: number, to: number) => void;
	onReset: () => void;
}) {
	const [plot, setPlot] = useState<PlotRect | null>(null);
	const handlePlot = useCallback(
		(next: PlotRect) => {
			setPlot((current) =>
				current &&
				current.x === next.x &&
				current.y === next.y &&
				current.width === next.width &&
				current.height === next.height
					? current
					: next,
			);
			onPlot?.(next);
		},
		[onPlot],
	);
	const [span, setSpan] = useState<[number, number] | null>(null);
	const clicked = useRef({ at: Number.NEGATIVE_INFINITY, x: 0 });
	const count =
		panel.positions.kind === "time"
			? panel.positions.snapshots.length
			: panel.positions.names.length;
	// A point scale puts the first and last positions on the plot's edges; a band scale
	// gives each position an equal slot.
	const point = CROSSHAIR_TYPES.has(panel.type);

	const offsetOf = (event: PointerEvent<HTMLDivElement>) => {
		const { left, top } = event.currentTarget.getBoundingClientRect();
		return { x: event.clientX - left, y: event.clientY - top };
	};
	const positionAt = (x: number) => {
		if (!plot || plot.width <= 0) return 0;
		const ratio = (x - plot.x) / plot.width;
		const position = point
			? Math.round(ratio * (count - 1))
			: Math.floor(ratio * count);
		return Math.max(0, Math.min(count - 1, position));
	};
	const edgeOf = (position: number) =>
		plot
			? plot.x +
				plot.width *
					(point ? position / Math.max(1, count - 1) : position / count)
			: 0;
	const cancel = () => setSpan(null);

	const [from = 0, to = 0] = span ? [...span].sort((a, b) => a - b) : [];

	return (
		<div
			className="relative cursor-crosshair touch-none select-none"
			onPointerDown={(event) => {
				const { x, y } = offsetOf(event);
				const inside =
					plot &&
					x >= plot.x &&
					x <= plot.x + plot.width &&
					y >= plot.y &&
					y <= plot.y + plot.height;
				if (event.button !== 0 || !inside) return;
				event.currentTarget.setPointerCapture?.(event.pointerId);
				setSpan([positionAt(x), positionAt(x)]);
			}}
			onPointerMove={(event) => {
				if (!span) return;
				const position = positionAt(offsetOf(event).x);
				if (position !== span[1]) setSpan([span[0], position]);
			}}
			onPointerUp={(event) => {
				if (!span) return;
				const { x } = offsetOf(event);
				const previous = clicked.current;
				if (to > from) onZoom(from, to);
				else if (
					event.timeStamp - previous.at < DOUBLE_CLICK_MS &&
					Math.abs(x - previous.x) <= DOUBLE_CLICK_PX
				) {
					clicked.current = { at: Number.NEGATIVE_INFINITY, x: 0 };
					onReset();
				} else clicked.current = { at: event.timeStamp, x };
				setSpan(null);
			}}
			onPointerCancel={cancel}
			onLostPointerCapture={cancel}
		>
			<ChartPanel {...panel} onPlot={handlePlot} />
			{span && plot && (
				<div
					aria-hidden
					data-slot="chart-zoom"
					className="pointer-events-none absolute border border-brand bg-brand/14"
					style={{
						top: plot.y,
						height: plot.height,
						left: edgeOf(from),
						width: edgeOf(to + (point ? 0 : 1)) - edgeOf(from),
					}}
				/>
			)}
		</div>
	);
}
