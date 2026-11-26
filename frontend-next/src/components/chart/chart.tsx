import { useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useState } from "react";
import { ChartLegend } from "@/components/chart/legend";
import { ChartOverviewStrip } from "@/components/chart/overview-strip";
import { ChartReadout } from "@/components/chart/readout";
import { ChartPanel } from "@/components/chart/renderer-tanstack";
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
} from "@/components/chart/time";
import { ChartTimeWindow } from "@/components/chart/time-window";
import type { ChartPositions, ChartProps } from "@/components/chart/types";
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

function ChartLayout({ entries, silhouette, period, ...panel }: ChartProps) {
	const { t } = useLingui();
	const { type, positions, unit } = panel;
	const hidden = useChartStore((state) => state.hidden);
	const hovered = useChartStore((state) => state.hovered);
	const hover = useChartStore((state) => state.hover);
	const window = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const pie = type === "pie";
	const snapshots =
		positions.kind === "time" && !pie ? positions.snapshots : undefined;
	const labels = useMemo(
		() => period ?? snapshots?.map(({ label }) => label) ?? [],
		[period, snapshots],
	);
	const [start, end] = snapshots
		? positionRange(snapshots, window)
		: [0, Number.POSITIVE_INFINITY];
	const shownPositions = useMemo<ChartPositions>(
		() =>
			snapshots
				? { kind: "time", snapshots: snapshots.slice(start, end) }
				: positions,
		[snapshots, positions, start, end],
	);
	const visible = useMemo(
		() =>
			entries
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
		[entries, hidden, snapshots, start, end],
	);

	const zoomTo = (from: number, to: number) => {
		const first = snapshots?.[start + from]?.index;
		if (!snapshots || first === undefined) return;
		const last = positionEnd(snapshots, start + to, labels.length);
		if (last - first >= MIN_ZOOM) zoom(spanWindow(first, last, labels.length));
	};
	const readout = (
		<ChartReadout
			entries={visible}
			positions={shownPositions}
			unit={unit}
			total={STACKED.has(type)}
		/>
	);

	return (
		<div className={cn("flex flex-col gap-2", pie && "flex-row items-center")}>
			{snapshots && (
				<div className="flex justify-end empty:hidden">
					<ChartTimeWindow labels={labels} />
				</div>
			)}
			{pie ? (
				<ChartPanel {...panel} entries={visible} />
			) : snapshots ? (
				<ChartZoom
					{...panel}
					entries={visible}
					positions={shownPositions}
					hovered={hovered}
					onHover={hover}
					readout={readout}
					onZoom={zoomTo}
					onReset={() => zoom(null)}
				/>
			) : (
				<ChartPanel
					{...panel}
					entries={visible}
					hovered={hovered}
					onHover={hover}
					readout={readout}
				/>
			)}
			{snapshots && (silhouette || window) && (
				<div className="flex items-center gap-3">
					{silhouette && (
						<ChartOverviewStrip labels={labels} silhouette={silhouette} />
					)}
					{window && (
						<Button
							variant="link"
							size="xs"
							className="ms-auto"
							onClick={() => zoom(null)}
						>
							{t`Reset zoom`}
						</Button>
					)}
				</div>
			)}
			{(entries.length > 1 || visible.length < entries.length) &&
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
