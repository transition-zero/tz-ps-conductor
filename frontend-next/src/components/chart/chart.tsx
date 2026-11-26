import { useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useState } from "react";
import { ChartLegend } from "@/components/chart/legend";
import { ChartOverviewStrip } from "@/components/chart/overview-strip";
import { sharedRange } from "@/components/chart/range";
import { ChartReadout } from "@/components/chart/readout";
import { ChartPanel } from "@/components/chart/renderer-tanstack";
import { ChartShareYAxis } from "@/components/chart/share-y-axis";
import {
	ChartStoreContext,
	createChartStore,
	useChartStore,
} from "@/components/chart/store";
import {
	MIN_ZOOM,
	positionEnd,
	positionRange,
	spanWindow,
	windowBounds,
} from "@/components/chart/time";
import { ChartTimeWindow } from "@/components/chart/time-window";
import type {
	ChartFacet,
	ChartPositions,
	ChartProps,
} from "@/components/chart/types";
import { ChartZoom } from "@/components/chart/zoom";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";

const STACKED = new Set(["stacked-column", "stacked-area", "stacked-line"]);

export function Chart({ onWindowChange, ...props }: ChartProps) {
	const [store] = useState(createChartStore);
	useEffect(
		() =>
			store.subscribe((state, previous) => {
				if (state.window !== previous.window) onWindowChange?.(state.window);
			}),
		[store, onWindowChange],
	);
	return (
		<ChartStoreContext value={store}>
			<ChartLayout {...props} />
		</ChartStoreContext>
	);
}

const FACET_HEIGHT = 180;

function ChartLayout({
	entries,
	silhouette,
	period,
	facets,
	...panel
}: ChartProps) {
	const { t, i18n } = useLingui();
	const { type, positions, unit, title } = panel;
	const hidden = useChartStore((state) => state.hidden);
	const hovered = useChartStore((state) => state.hovered);
	const hover = useChartStore((state) => state.hover);
	const timeWindow = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const shareY = useChartStore((state) => state.shareY);
	const pie = type === "pie";
	const snapshots =
		positions.kind === "time" && !pie ? positions.snapshots : undefined;
	// Without the period, a snapshot no position starts is labelled "".
	const labels = useMemo(() => {
		if (period || !snapshots) return period ?? [];
		const named = new Map(snapshots.map(({ index, label }) => [index, label]));
		const count = (snapshots.at(-1)?.index ?? -1) + 1;
		return Array.from({ length: count }, (_, index) => named.get(index) ?? "");
	}, [period, snapshots]);
	const [start, end] = snapshots
		? positionRange(snapshots, timeWindow, labels.length)
		: [0, Number.POSITIVE_INFINITY];
	const shownTime = useMemo(
		() =>
			snapshots
				? { kind: "time" as const, snapshots: snapshots.slice(start, end) }
				: undefined,
		[snapshots, start, end],
	);
	const shownPositions: ChartPositions = shownTime ?? positions;
	const panels = useMemo(
		() => facets?.panels ?? [{ title, entries }],
		[facets, title, entries],
	);
	const shown = useMemo(
		() =>
			panels.map((facet) => ({
				title: facet.title,
				entries: facet.entries
					.filter((entry) => !hidden.has(entry.label))
					.map((entry) =>
						snapshots
							? {
									...entry,
									values: entry.values.slice(start, end),
									negative: entry.negative.slice(start, end),
								}
							: entry,
					),
			})),
		[panels, hidden, snapshots, start, end],
	);
	// Each panel's own range is ours too: the library's domain for a stack split by sign
	// runs as far below zero as above.
	const ranges = useMemo(() => {
		if (!facets || pie) return undefined;
		if (!shareY)
			return shown.map((facet) => sharedRange(type, [facet.entries]));
		const range = sharedRange(
			type,
			shown.map((facet) => facet.entries),
		);
		return shown.map(() => range);
	}, [facets, pie, shareY, type, shown]);

	const zoomTo = (from: number, to: number) => {
		const index = snapshots?.[start + from]?.index;
		if (!snapshots || index === undefined) return;
		const [low, high] = windowBounds(timeWindow, labels.length);
		const first = Math.max(low, index);
		const last = Math.min(
			high,
			positionEnd(snapshots, start + to, labels.length),
		);
		if (last - first >= MIN_ZOOM) zoom(spanWindow(first, last, labels.length));
	};

	const shownCount = i18n.number(facets?.panels.length ?? 1);
	const totalCount = i18n.number(facets?.total ?? 1);
	const draw = (facet: ChartFacet, index: number) => {
		const props = {
			...panel,
			title: facet.title,
			entries: facet.entries,
			yRange: ranges ? ranges[index] : panel.yRange,
			height: facets ? (panel.height ?? FACET_HEIGHT) : panel.height,
		};
		const readout = (
			<ChartReadout
				entries={facet.entries}
				positions={shownPositions}
				unit={unit}
				total={STACKED.has(type)}
			/>
		);
		return pie ? (
			<ChartPanel {...props} />
		) : shownTime ? (
			<ChartZoom
				{...props}
				positions={shownTime}
				hovered={hovered}
				onHover={hover}
				readout={readout}
				onZoom={zoomTo}
				onReset={() => zoom(null)}
			/>
		) : (
			<ChartPanel
				{...props}
				hovered={hovered}
				onHover={hover}
				readout={readout}
			/>
		);
	};

	return (
		<div className={cn("flex flex-col gap-2", pie && "flex-row items-center")}>
			{(snapshots || (facets && !pie)) && (
				<div className="flex items-center justify-end gap-3 empty:hidden">
					{facets && !pie && <ChartShareYAxis />}
					{snapshots && <ChartTimeWindow labels={labels} />}
				</div>
			)}
			{facets ? (
				<div
					className="grid gap-4"
					style={{
						gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
					}}
				>
					{shown.map((facet, index) => (
						<div key={facet.title} className="flex min-w-0 flex-col gap-1">
							<span className="truncate font-medium text-sm">
								{facet.title}
							</span>
							{draw(facet, index)}
						</div>
					))}
				</div>
			) : (
				shown[0] && draw(shown[0], 0)
			)}
			{facets && facets.total > facets.panels.length && (
				<span className="text-muted-foreground text-xs">
					{t`Showing ${shownCount} of ${totalCount} · open full view for all`}
				</span>
			)}
			{snapshots && (silhouette || timeWindow) && (
				<div className="flex items-center gap-3">
					{silhouette && (
						<ChartOverviewStrip labels={labels} silhouette={silhouette} />
					)}
					{/* A fixed slot, so Reset zoom appearing mid-drag cannot narrow the strip. */}
					<div
						data-slot="chart-reset-zoom"
						className="ms-auto flex w-22 shrink-0 justify-end"
					>
						{timeWindow && (
							<Button variant="link" size="xs" onClick={() => zoom(null)}>
								{t`Reset zoom`}
							</Button>
						)}
					</div>
				</div>
			)}
			{(entries.length > 1 ||
				entries.some((entry) => hidden.has(entry.label))) &&
				(pie ? (
					<div className="@container min-w-0 flex-1">
						<ChartLegend entries={entries} pie />
					</div>
				) : (
					<ChartLegend entries={entries} pie={false} />
				))}
		</div>
	);
}
