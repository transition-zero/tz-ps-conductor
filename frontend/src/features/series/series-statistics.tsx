import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { formatCount, formatNumber } from "#/lib/format-number";
import { seriesStatistics } from "./series-read";

function shownStatistic(value: number | undefined): string {
	return value === undefined ? "—" : formatNumber(value);
}

export function Statistics({ values }: { values: readonly ExtendedFloat[] }) {
	const statistics = seriesStatistics(values);
	const tiles: [string, string][] = [
		["Length", formatCount(statistics.length)],
		["Min", shownStatistic(statistics.min)],
		["Max", shownStatistic(statistics.max)],
		["Mean", shownStatistic(statistics.mean)],
		["NaN", formatCount(statistics.nan)],
		["±Infinity", formatCount(statistics.infinite)],
	];
	return (
		<dl className="grid grid-cols-3 divide-x divide-y rounded-lg border sm:grid-cols-6 sm:divide-y-0">
			{tiles.map(([label, shown]) => (
				<div key={label} className="flex flex-col gap-0.5 px-3 py-2">
					<dt className="text-muted-foreground text-xs">{label}</dt>
					<dd className="text-sm tabular-nums">{shown}</dd>
				</div>
			))}
		</dl>
	);
}
