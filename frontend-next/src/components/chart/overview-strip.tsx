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

type Edge = "start" | "end" | "both";

const clamp = (value: number, low: number, high: number) =>
	Math.max(low, Math.min(high, value));

/** The whole period's silhouette under a chart, with the time window as a box and two handles. */
export function ChartOverviewStrip({
	labels,
	silhouette,
}: {
	labels: readonly string[];
	silhouette: readonly number[];
}) {
	const { t, i18n } = useLingui();
	const window = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const strip = useRef<HTMLDivElement>(null);
	const drag = useRef<{ edge: Edge; x: number; from: number; to: number }>(
		null,
	);
	const count = labels.length;
	const [start, end] = windowBounds(window, count);
	const last = end - 1;
	const hour = (snapshotStep(labels) ?? DAY) < DAY;
	const startMax = Math.max(0, last - MIN_ZOOM + 1);
	const endMin = Math.min(count - 1, start + MIN_ZOOM - 1);

	const path = useMemo(() => {
		const high = silhouette.reduce((top, value) => Math.max(top, value), 0);
		const low = silhouette.reduce(
			(bottom, value) => Math.min(bottom, value),
			0,
		);
		const range = high - low || 1;
		const y = (value: number) => (high - value) / range;
		const points = silhouette.map(
			(value, position) => `L${position + 0.5},${y(value)}`,
		);
		return `M0,${y(0)}${points.join("")}L${silhouette.length},${y(0)}Z`;
	}, [silhouette]);

	const set = (first: number, final: number) =>
		zoom(spanWindow(first, final + 1, count));
	const move = (edge: Edge, by: number, from: number, to: number) => {
		if (edge === "both") {
			const first = clamp(from + by, 0, count - 1 - (to - from));
			set(first, first + (to - from));
		} else if (edge === "start") {
			set(clamp(from + by, 0, Math.max(0, to - MIN_ZOOM + 1)), to);
		} else {
			set(
				from,
				clamp(to + by, Math.min(count - 1, from + MIN_ZOOM - 1), count - 1),
			);
		}
	};
	const press = (edge: Edge) => (event: PointerEvent<HTMLElement>) => {
		if (event.button !== 0) return;
		event.stopPropagation();
		event.currentTarget.setPointerCapture?.(event.pointerId);
		drag.current = { edge, x: event.clientX, from: start, to: last };
	};
	const release = () => {
		drag.current = null;
	};
	const step =
		(edge: "start" | "end") => (event: KeyboardEvent<HTMLElement>) => {
			const direction = { ArrowLeft: -1, ArrowRight: 1 } as const;
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			event.preventDefault();
			const at = edge === "start" ? start : last;
			const target = dayAway(labels, at, direction[event.key]);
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
				className={
					edge === "start"
						? "-start-1 absolute top-1/2 h-4 w-2 -translate-y-1/2 cursor-ew-resize rounded-xs bg-brand outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
						: "-end-1 absolute top-1/2 h-4 w-2 -translate-y-1/2 cursor-ew-resize rounded-xs bg-brand outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
				}
			/>
		);
	};

	return (
		<div
			ref={strip}
			data-slot="chart-overview"
			className="relative h-8.5 min-w-0 flex-1 touch-none select-none"
			onPointerMove={(event) => {
				const current = drag.current;
				const width = strip.current?.getBoundingClientRect().width ?? 0;
				if (!current || width <= 0) return;
				const by = Math.round(((event.clientX - current.x) / width) * count);
				move(current.edge, by, current.from, current.to);
			}}
			onPointerUp={release}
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
				className="absolute inset-y-0 cursor-grab rounded-sm border border-brand bg-brand-soft active:cursor-grabbing"
				style={{
					insetInlineStart: percent(start),
					width: percent(end - start),
				}}
				onPointerDown={press("both")}
			>
				{handle("start")}
				{handle("end")}
			</div>
		</div>
	);
}
