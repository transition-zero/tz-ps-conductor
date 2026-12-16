import { useLingui } from "@lingui/react/macro";
import { type KeyboardEvent, type PointerEvent, useMemo, useRef } from "react";
import { useChartStore } from "@/components/chart/store";
import {
	DAY,
	dayAway,
	formatLabel,
	MIN_ZOOM,
	snapshotStep,
	spanWindow,
	windowBounds,
} from "@/components/chart/time";
import { cn } from "@/lib/utils";

type Edge = "start" | "end" | "both";

const clamp = (value: number, low: number, high: number) =>
	Math.max(low, Math.min(high, value));

export function ChartOverviewStrip({
	labels,
	silhouette,
	minLength = MIN_ZOOM,
}: {
	labels: readonly string[];
	silhouette: readonly number[];
	minLength?: number;
}) {
	const { t, i18n } = useLingui();
	const timeWindow = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const strip = useRef<HTMLDivElement>(null);
	const drag = useRef<{
		pointer: number;
		edge: Edge;
		x: number;
		from: number;
		to: number;
	}>(null);
	const count = labels.length;
	const [start, end] = windowBounds(timeWindow, count);
	const last = end - 1;
	const hour = (snapshotStep(labels) ?? DAY) < DAY;
	const startMax = Math.max(0, last - minLength + 1);
	const endMin = Math.min(count - 1, start + minLength - 1);

	const path = useMemo(() => {
		const high = silhouette.reduce((top, value) => Math.max(top, value), 0);
		const low = silhouette.reduce(
			(bottom, value) => Math.min(bottom, value),
			0,
		);
		const range = high - low || 1;
		const y = (value: number) => (high - value) / range;
		const scale = count / Math.max(1, silhouette.length);
		const points = silhouette.map(
			(value, position) => `L${(position + 0.5) * scale},${y(value)}`,
		);
		return `M0,${y(0)}${points.join("")}L${count},${y(0)}Z`;
	}, [silhouette, count]);

	const set = (first: number, final: number) =>
		zoom(spanWindow(first, final + 1, count));
	const move = (edge: Edge, by: number, from: number, to: number) => {
		if (edge === "both") {
			const first = clamp(from + by, 0, count - 1 - (to - from));
			set(first, first + (to - from));
		} else if (edge === "start") {
			set(clamp(from + by, 0, Math.max(0, to - minLength + 1)), to);
		} else {
			set(
				from,
				clamp(to + by, Math.min(count - 1, from + minLength - 1), count - 1),
			);
		}
	};
	const press = (edge: Edge) => (event: PointerEvent<HTMLElement>) => {
		if (event.button !== 0 || drag.current) return;
		event.stopPropagation();
		event.currentTarget.setPointerCapture?.(event.pointerId);
		drag.current = {
			pointer: event.pointerId,
			edge,
			x: event.clientX,
			from: start,
			to: last,
		};
	};
	const pointTo = (event: PointerEvent<HTMLElement>) => {
		const current = drag.current;
		const width = strip.current?.getBoundingClientRect().width ?? 0;
		if (current?.pointer !== event.pointerId || width <= 0) return;
		const by = Math.round(((event.clientX - current.x) / width) * count);
		move(current.edge, by, current.from, current.to);
	};
	const release = (event: PointerEvent<HTMLElement>) => {
		if (drag.current?.pointer === event.pointerId) drag.current = null;
	};
	const step =
		(edge: "start" | "end") => (event: KeyboardEvent<HTMLElement>) => {
			const at = edge === "start" ? start : last;
			const [low, high] =
				edge === "start" ? [0, startMax] : [endMin, count - 1];
			const target =
				event.key === "Home"
					? low
					: event.key === "End"
						? high
						: event.key === "ArrowLeft" || event.key === "ArrowDown"
							? dayAway(labels, at, -1)
							: event.key === "ArrowRight" || event.key === "ArrowUp"
								? dayAway(labels, at, 1)
								: undefined;
			if (target === undefined) return;
			event.preventDefault();
			if (edge === "start") set(clamp(target, 0, startMax), last);
			else set(start, clamp(target, endMin, count - 1));
		};
	const percent = (position: number) => `${(position / count) * 100}%`;
	const handle = (edge: "start" | "end") => {
		const position = edge === "start" ? start : last;
		return (
			<span
				role="slider"
				tabIndex={0}
				aria-label={
					edge === "start"
						? t`Start of the time window`
						: t`End of the time window`
				}
				aria-valuemin={edge === "start" ? 0 : endMin}
				aria-valuemax={edge === "start" ? startMax : count - 1}
				aria-valuenow={position}
				aria-valuetext={formatLabel(i18n, labels[position] ?? "", { hour })}
				onPointerDown={press(edge)}
				onKeyDown={step(edge)}
				className={cn(
					"group absolute inset-y-0 w-4 cursor-ew-resize outline-none",
					edge === "start" ? "end-full -me-1" : "start-full -ms-1",
				)}
			>
				<span
					data-slot="chart-overview-grip"
					className={cn(
						"absolute top-1/2 h-4 w-2 -translate-y-1/2 rounded-xs bg-brand group-focus-visible:ring-3 group-focus-visible:ring-ring/50",
						edge === "start" ? "end-0" : "start-0",
					)}
				/>
			</span>
		);
	};

	if (count === 0) return null;
	return (
		<div
			ref={strip}
			data-slot="chart-overview"
			className="relative h-8.5 min-w-0 flex-1 touch-none select-none"
			onPointerMove={pointTo}
			onPointerUp={(event) => {
				pointTo(event);
				release(event);
			}}
			onPointerCancel={release}
			onLostPointerCapture={release}
		>
			<svg
				aria-hidden
				className="size-full fill-foreground/12"
				viewBox={`0 0 ${count} 1`}
				preserveAspectRatio="none"
			>
				<path d={path} />
			</svg>
			<div
				data-slot="chart-overview-window"
				className="absolute inset-y-0 rounded-sm border border-brand bg-brand-soft"
				style={{
					insetInlineStart: percent(start),
					width: percent(end - start),
				}}
			>
				{handle("start")}
				{handle("end")}
				{/* Each handle's hit area holds its grip, 4px either side of the box's edge,
				    and reaches 12px outward. The grab area clears the grips, and is at least
				    8px wide however narrow the window, on top of the grips' inner halves. */}
				<div
					data-slot="chart-overview-grab"
					className="absolute inset-y-0 start-1/2 min-w-2 -translate-x-1/2 cursor-grab active:cursor-grabbing"
					style={{ width: "calc(100% - 8px)" }}
					onPointerDown={press("both")}
				/>
			</div>
		</div>
	);
}
