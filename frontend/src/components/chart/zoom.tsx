import { type PointerEvent, useEffect, useRef, useState } from "react";
import {
	ChartPanel,
	CROSSHAIR_TYPES,
} from "@/components/chart/renderer-tanstack";
import { BAND_PADDING } from "@/components/chart/renderer-tanstack-definitions";
import type {
	ChartPanelProps,
	ChartPositions,
	PlotRect,
} from "@/components/chart/types";

// The platform's own double-click interval and distance are not exposed; these are
// Windows' defaults.
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 4;

/** The double-click is read from pointer events because `onDoubleClick` on a plain element breaks a lint rule. */
export function ChartZoom({
	onZoom,
	onReset,
	onPlot,
	shade,
	...panel
}: Omit<ChartPanelProps, "positions"> & {
	positions: Extract<ChartPositions, { kind: "time" }>;
	/** Positions, fractional within a bucket, to shade behind the lines. */
	shade?: readonly [number, number];
	onZoom: (from: number, to: number) => void;
	onReset: () => void;
}) {
	const [plot, setPlot] = useState<PlotRect | null>(null);
	// Reports each new rectangle, and the last one once when onPlot arrives.
	const told = useRef<PlotRect>(null);
	useEffect(() => {
		if (!onPlot) {
			told.current = null;
			return;
		}
		if (plot && plot !== told.current) {
			told.current = plot;
			onPlot(plot);
		}
	}, [onPlot, plot]);
	const [span, setSpan] = useState<{
		start: { position: number; x: number };
		position: number;
		x: number;
	} | null>(null);
	const pressed = useRef<{
		x: number;
		y: number;
		position: number;
		pointer: number;
	}>(null);
	const clicked = useRef({ at: Number.NEGATIVE_INFINITY, x: 0, y: 0 });
	const count = panel.positions.snapshots.length;
	// A point scale puts the first and last positions on the plot's edges; a band scale
	// gives each position an equal slot.
	const point = CROSSHAIR_TYPES.has(panel.type);

	const offsetOf = (event: PointerEvent<HTMLDivElement>) => {
		const { left, top } = event.currentTarget.getBoundingClientRect();
		return { x: event.clientX - left, y: event.clientY - top };
	};
	const step = plot
		? plot.width / (point ? Math.max(1, count - 1) : count + BAND_PADDING)
		: 0;
	const positionAt = (x: number) => {
		if (!plot || step <= 0) return 0;
		const steps = (x - plot.x) / step;
		const position = point
			? Math.round(steps)
			: Math.floor(steps - BAND_PADDING / 2);
		return Math.max(0, Math.min(count - 1, position));
	};
	const startOf = (position: number) =>
		(plot?.x ?? 0) + step * (point ? position : position + BAND_PADDING);
	const endOf = (position: number) =>
		(plot?.x ?? 0) + step * (point ? position : position + 1);
	const cancel = () => {
		pressed.current = null;
		setSpan(null);
	};
	const owns = (event: PointerEvent) =>
		event.pointerId === pressed.current?.pointer;

	const [from = 0, to = 0] = span
		? [span.start.position, span.position].sort((a, b) => a - b)
		: [];
	// Both ends on one point of a point scale: the pointer's own span, inside the plot.
	const [left, right] =
		point && from === to && span && plot
			? [Math.min(span.start.x, span.x), Math.max(span.start.x, span.x)].map(
					(x) => Math.max(plot.x, Math.min(plot.x + plot.width, x)),
				)
			: [startOf(from), endOf(to)];

	const shadeBox = (() => {
		if (!shade || !plot) return undefined;
		const last = point ? Math.max(0, count - 1) : count;
		// A point scale's last position sits on the plot's edge, so a shade that runs past
		// it moves back to end there, keeping its width, or the last step would have none.
		const to = Math.min(shade[1], last);
		const from = Math.max(0, shade[0] - (shade[1] - to));
		const at = (position: number) =>
			plot.x + step * (point ? position : position + BAND_PADDING / 2);
		return { left: at(from), width: Math.max(1, at(to) - at(from)) };
	})();

	return (
		<div
			data-slot="chart-zoom-layer"
			className="relative cursor-crosshair touch-pan-y select-none"
			onPointerDown={(event) => {
				const { x, y } = offsetOf(event);
				const inside =
					plot &&
					x >= plot.x &&
					x <= plot.x + plot.width &&
					y >= plot.y &&
					y <= plot.y + plot.height;
				if (event.button !== 0 || !inside || pressed.current) return;
				event.currentTarget.setPointerCapture?.(event.pointerId);
				const start = { position: positionAt(x), x };
				pressed.current = { ...start, y, pointer: event.pointerId };
				setSpan({ start, ...start });
			}}
			onPointerMove={(event) => {
				const start = pressed.current;
				if (!start || !owns(event)) return;
				const { x } = offsetOf(event);
				setSpan({ start, position: positionAt(x), x });
			}}
			onPointerUp={(event) => {
				const down = pressed.current;
				if (!down || !owns(event)) return;
				const { x, y } = offsetOf(event);
				const previous = clicked.current;
				const across = Math.abs(x - down.x) > DOUBLE_CLICK_PX;
				const moved = across || Math.abs(y - down.y) > DOUBLE_CLICK_PX;
				const position = positionAt(x);
				if (moved) {
					clicked.current = { at: Number.NEGATIVE_INFINITY, x: 0, y: 0 };
					if (across)
						onZoom(
							Math.min(down.position, position),
							Math.max(down.position, position),
						);
				} else if (
					event.timeStamp - previous.at < DOUBLE_CLICK_MS &&
					Math.abs(x - previous.x) <= DOUBLE_CLICK_PX &&
					Math.abs(y - previous.y) <= DOUBLE_CLICK_PX
				) {
					clicked.current = { at: Number.NEGATIVE_INFINITY, x: 0, y: 0 };
					onReset();
				} else clicked.current = { at: event.timeStamp, x, y };
				cancel();
			}}
			onPointerCancel={(event) => owns(event) && cancel()}
			onLostPointerCapture={(event) => owns(event) && cancel()}
		>
			{shadeBox && plot && (
				<div
					aria-hidden
					data-slot="chart-shade"
					className="pointer-events-none absolute bg-brand/8"
					style={{
						top: plot.y,
						height: plot.height,
						left: shadeBox.left,
						width: shadeBox.width,
					}}
				/>
			)}
			<ChartPanel {...panel} onPlot={setPlot} />
			{span && plot && (
				<div
					aria-hidden
					data-slot="chart-zoom"
					className="pointer-events-none absolute border border-brand bg-brand/14"
					style={{
						top: plot.y,
						height: plot.height,
						left,
						width: (right ?? 0) - (left ?? 0),
					}}
				/>
			)}
		</div>
	);
}
