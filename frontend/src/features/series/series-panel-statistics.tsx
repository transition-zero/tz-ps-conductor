import { useLingui } from "@lingui/react/macro";
import { cn } from "@/lib/utils";
import type { SeriesStatistics } from "./series-read";

// A value this many times smaller than the series' largest magnitude is solver noise.
const NOISE = 1e-9;

export function SeriesPanelStatistics({
	statistics,
	withLength = false,
	narrow = false,
	className,
}: {
	statistics: SeriesStatistics;
	withLength?: boolean;
	// Two tiles, Mean and Range, in place of Min, Max and NaN / ±∞.
	narrow?: boolean;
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
			i18n.number(value, { maximumFractionDigits: 100 }),
		];
	};
	const min = figure(statistics.min);
	const max = figure(statistics.max);
	const tiles: [string, [string, string?]][] = [
		...(withLength
			? [[t`Length`, [i18n.number(statistics.length)]] as [string, [string]]]
			: []),
		[t`Mean`, figure(statistics.mean)],
		...(narrow
			? [
					[
						t`Range`,
						min[1] === undefined
							? ["—"]
							: [`${min[0]} – ${max[0]}`, `${min[1]} – ${max[1]}`],
					] as [string, [string, string?]],
				]
			: [
					[t`Min`, min] as [string, [string, string?]],
					[t`Max`, max] as [string, [string, string?]],
					[
						t`NaN / ±∞`,
						[
							`${i18n.number(statistics.nan)} / ${i18n.number(statistics.infinite)}`,
						],
					] as [string, [string, string?]],
				]),
	];
	return (
		<dl
			className={cn(
				"m-0 grid shrink-0 gap-px overflow-hidden rounded-lg border bg-border",
				COLUMNS[tiles.length],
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
						title={full}
					>
						{shown}
					</dd>
				</div>
			))}
		</dl>
	);
}

// Tailwind finds only whole class names, so each count names its own.
const COLUMNS: Record<number, string> = {
	2: "grid-cols-2",
	3: "grid-cols-3",
	4: "grid-cols-4",
	5: "grid-cols-5",
};
