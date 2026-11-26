import { useLingui } from "@lingui/react/macro";
import { type KeyboardEvent, type PointerEvent, useMemo, useRef } from "react";
import { useChartStore } from "@/components/chart/store";
import {
	formatLabel,
	MIN_ZOOM,
	positionRange,
	positionsPerDay,
	snapshotStep,
	windowFor,
} from "@/components/chart/time";

type Edge = "start" | "end" | "both";

const DAY = 86_400_000;

const clamp = (value: number, low: number, high: number) =>
	Math.max(low, Math.min(high, value));

/** The whole period's silhouette under a chart, with the time window as a box and two handles. */
export function ChartOverviewStrip({
	snapshots,
	silhouette,
}: {
	snapshots: readonly { index: number; label: string }[];
	silhouette: readonly number[];
}) {
	const { t, i18n } = useLingui();
	const window = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const strip = useRef<HTMLDivElement>(null);
	const drag = useRef<{ edge: Edge; x: number; from: number; to: number }>(
		null,
	);
	const count = snapshots.length;
	const [start, end] = positionRange(snapshots, window);
	const last = end - 1;
	const day = positionsPerDay(snapshots);
	const hour = (snapshotStep(snapshots) ?? DAY) < DAY;

	const path = useMemo(() => {
		const top = silhouette.reduce((high, value) => Math.max(high, value), 0);
		const points = silhouette.map(
			(value, position) =>
				`L${position + 0.5},${1 - (top > 0 ? Math.max(0, value) / top : 0)}`,
		);
		return `M0,1${points.join("")}L${silhouette.length},1Z`;
	}, [silhouette]);

	const move = (edge: Edge, by: number, from = start, to = last) => {
		if (edge === "both") {
			const first = clamp(from + by, 0, count - 1 - (to - from));
			zoom(windowFor(snapshots, first, first + (to - from)));
		} else if (edge === "start") {
			zoom(windowFor(snapshots, clamp(from + by, 0, to - MIN_ZOOM + 1), to));
		} else {
			zoom(
				windowFor(
					snapshots,
					from,
					clamp(to + by, from + MIN_ZOOM - 1, count - 1),
				),
			);
		}
	};
	const press = (edge: Edge) => (event: PointerEvent<HTMLElement>) => {
		if (event.button !== 0) return;
		event.stopPropagation();
		event.currentTarget.setPointerCapture?.(event.pointerId);
		drag.current = { edge, x: event.clientX, from: start, to: last };
	};
	const step = (edge: Edge) => (event: KeyboardEvent<HTMLElement>) => {
		const by = { ArrowLeft: -day, ArrowRight: day }[event.key];
		if (by === undefined) return;
		event.preventDefault();
		move(edge, by);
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
				aria-valuemin={0}
				aria-valuemax={count - 1}
				aria-valuenow={position}
				aria-valuetext={formatLabel(i18n, snapshots[position]?.label ?? "", {
					hour,
				})}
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
			className="relative h-8.5 min-w-0 flex-1 select-none"
			onPointerMove={(event) => {
				const current = drag.current;
				const width = strip.current?.getBoundingClientRect().width ?? 0;
				if (!current || width <= 0) return;
				const by = Math.round(((event.clientX - current.x) / width) * count);
				move(current.edge, by, current.from, current.to);
			}}
			onPointerUp={() => {
				drag.current = null;
			}}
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
