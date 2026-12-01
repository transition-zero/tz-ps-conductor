import { useLingui } from "@lingui/react/macro";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import type { SeriesStatistics } from "./series-read";

// A value this many times smaller than the series' largest magnitude is solver noise.
const NOISE = 1e-9;

export function SeriesPanelStatistics({
	statistics,
	className,
}: {
	statistics: SeriesStatistics;
	className?: string;
}) {
	const { t, i18n } = useLingui();
	const scale = Math.max(
		Math.abs(statistics.min ?? 0),
		Math.abs(statistics.max ?? 0),
	);
	const figure = (value: number | undefined): [string, string?] => {
		if (value === undefined) return ["—"];
		const kept = Math.abs(value) < scale * NOISE ? 0 : value;
		return [
			// Whole numbers from 1,000, four significant digits below. Not compact notation:
			// en-GB writes a million as "m", which reads as milli beside a unit.
			i18n.number(
				kept,
				Math.abs(kept) >= 1000
					? { maximumFractionDigits: 0 }
					: { maximumSignificantDigits: 4 },
			),
			shownNumber(i18n, value),
		];
	};
	const tiles: [string, [string, string?]][] = [
		[t`Length`, [i18n.number(statistics.length)]],
		[t`Min`, figure(statistics.min)],
		[t`Max`, figure(statistics.max)],
		[t`Mean`, figure(statistics.mean)],
		[t`NaN count`, [i18n.number(statistics.nan)]],
		[t`±Infinity count`, [i18n.number(statistics.infinite)]],
	];
	return (
		<dl
			className={cn(
				"m-0 grid shrink-0 grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border",
				className,
			)}
		>
			{tiles.map(([term, [shown, full]]) => (
				<div
					key={term}
					className="flex min-w-0 flex-col gap-px bg-card px-3 py-1.5"
				>
					<dt className="truncate text-end text-foreground-secondary text-xs">
						{term}
					</dt>
					<dd
						className="m-0 truncate text-end text-sm tabular-nums"
						title={full !== shown ? full : undefined}
					>
						{shown}
					</dd>
				</div>
			))}
		</dl>
	);
}
