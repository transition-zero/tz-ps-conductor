import { useLingui } from "@lingui/react/macro";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import type { SeriesStatistics } from "./series-read";

export function SeriesPanelStatistics({
	statistics,
	className,
}: {
	statistics: SeriesStatistics;
	className?: string;
}) {
	const { t, i18n } = useLingui();
	const figure = (value: number | undefined) =>
		value === undefined ? "—" : shownNumber(i18n, value);
	const tiles: [string, string][] = [
		[t`Length`, i18n.number(statistics.length)],
		[t`Min`, figure(statistics.min)],
		[t`Max`, figure(statistics.max)],
		[t`Mean`, figure(statistics.mean)],
		[t`NaN`, i18n.number(statistics.nan)],
		[t`±Infinity`, i18n.number(statistics.infinite)],
	];
	return (
		<dl
			className={cn(
				"m-0 grid shrink-0 grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border",
				className,
			)}
		>
			{tiles.map(([term, shown]) => (
				<div key={term} className="flex flex-col gap-px bg-card px-3 py-1.5">
					<dt className="text-foreground-secondary text-xs">{term}</dt>
					<dd className="m-0 text-sm tabular-nums">{shown}</dd>
				</div>
			))}
		</dl>
	);
}
