import { useLingui } from "@lingui/react";
import { Chart } from "@tanstack/charts/react";
import { useMemo } from "react";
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

interface Surface {
	ariaLabel: string;
	width?: number;
	height: number;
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
}: ChartPanelProps) {
	const { i18n } = useLingui();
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
		}),
		[entries, positions, unit, yRange, i18n],
	);
	const overTime = positions.kind === "time";
	const { chart, total } = useMemo(
		() => ({
			chart: chartFor(type, overTime, input, {
				ariaLabel: title,
				width,
				height,
			}),
			total:
				type === "pie"
					? pieTotals(input).reduce((sum, slice) => sum + slice.value, 0)
					: 0,
		}),
		[type, overTime, input, title, width, height],
	);
	const horizontal = type === "bar" && !overTime;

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
		</div>
	);
}
