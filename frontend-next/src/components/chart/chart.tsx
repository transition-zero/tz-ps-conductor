import { useMemo, useState } from "react";
import { ChartLegend } from "@/components/chart/legend";
import { ChartReadout } from "@/components/chart/readout";
import { ChartPanel } from "@/components/chart/renderer-tanstack";
import {
	ChartStoreContext,
	createChartStore,
	useChartStore,
} from "@/components/chart/store";
import type { ChartProps } from "@/components/chart/types";
import { cn } from "@/lib/utils";

const STACKED = new Set(["stacked-column", "stacked-area", "stacked-line"]);

export function Chart(props: ChartProps) {
	const [store] = useState(createChartStore);
	return (
		<ChartStoreContext value={store}>
			<ChartLayout {...props} />
		</ChartStoreContext>
	);
}

function ChartLayout({ entries, ...panel }: ChartProps) {
	const { type, positions, unit } = panel;
	const hidden = useChartStore((state) => state.hidden);
	const hovered = useChartStore((state) => state.hovered);
	const hover = useChartStore((state) => state.hover);
	const visible = useMemo(
		() => entries.filter((entry) => !hidden.has(entry.label)),
		[entries, hidden],
	);
	const pie = type === "pie";

	return (
		<div className={cn("flex flex-col gap-2", pie && "flex-row items-center")}>
			{pie ? (
				<ChartPanel {...panel} entries={visible} />
			) : (
				<ChartPanel
					{...panel}
					entries={visible}
					hovered={hovered}
					onHover={hover}
					readout={
						<ChartReadout
							entries={visible}
							positions={positions}
							unit={unit}
							total={STACKED.has(type)}
						/>
					}
				/>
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
