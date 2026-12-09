import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useRef, useState } from "react";
import { type ChartReading, formatValue } from "@/components/chart";
import {
	SeriesChart,
	type SeriesChartProps,
} from "@/features/series/series-chart";
import type { SeriesStatistics } from "@/features/series/series-read";
import { Skeleton } from "@/ui/skeleton";

export interface SeriesCardProps {
	heading: ReactNode;
	statistics: SeriesStatistics | undefined;
	// Prints the figures and the chart's reading in place of the card's own format.
	format?: (value: number) => string;
	loading: boolean;
	failed: boolean;
	// Shown in place of the figures and the chart.
	notice?: string;
	chart: Pick<SeriesChartProps, "title" | "unit" | "labels" | "series"> | null;
}

export function SeriesCard({
	heading,
	statistics,
	format,
	loading,
	failed,
	notice,
	chart,
}: SeriesCardProps) {
	const { t, i18n } = useLingui();
	const [reading, setReading] = useState<ChartReading | null>(null);
	// The figures' height, which the reading keeps: figures that wrap onto a second line
	// would otherwise pull the chart up from under the pointer reading it.
	const figures = useRef<HTMLDivElement>(null);
	const [held, setHeld] = useState<number>();
	const read = (next: ChartReading | null) => {
		if (reading === null && next !== null)
			setHeld(figures.current?.offsetHeight);
		setReading(next);
	};
	const figure = (value: number | undefined) =>
		value === undefined
			? "—"
			: (format?.(value) ??
				i18n.number(value, { maximumSignificantDigits: 3 }));
	const low = figure(statistics?.min);
	const high = figure(statistics?.max);

	return (
		<div
			data-slot="series-card"
			aria-busy={loading || undefined}
			className="flex flex-col"
		>
			{heading}
			{!failed && notice === undefined && (
				<div
					ref={figures}
					aria-live="polite"
					aria-atomic
					style={reading === null ? undefined : { minHeight: held }}
				>
					{reading !== null ? (
						<p className="m-0 mt-0.5 flex items-center gap-3 text-xs">
							<span className="min-w-0 truncate text-foreground-secondary">
								{reading.title}
							</span>
							<span className="shrink-0 whitespace-nowrap tabular-nums">
								{reading.value === undefined
									? "—"
									: (format?.(reading.value) ??
										formatValue(i18n, reading.value))}
							</span>
						</p>
					) : (
						<dl className="m-0 mt-0.5 flex flex-wrap items-center gap-x-3 text-xs">
							<div className="flex min-w-0 items-center gap-1">
								<dt className="text-foreground-secondary">{t`Mean`}</dt>
								<dd className="m-0 break-all tabular-nums">
									{loading ? (
										<Skeleton shimmer className="h-3 w-8 bg-foreground/10" />
									) : (
										figure(statistics?.mean)
									)}
								</dd>
							</div>
							<div className="flex min-w-0 items-center gap-1">
								<dt className="text-foreground-secondary">{t`Range`}</dt>
								<dd className="m-0 break-all tabular-nums">
									{loading ? (
										<Skeleton shimmer className="h-3 w-12 bg-foreground/10" />
									) : statistics?.min === undefined ? (
										"—"
									) : (
										t`${low} – ${high}`
									)}
								</dd>
							</div>
						</dl>
					)}
				</div>
			)}
			{failed ? (
				<div className="mt-3 text-destructive text-xs">
					{t`Could not read the series.`}
				</div>
			) : notice !== undefined ? (
				<p className="mt-3 text-foreground-secondary text-xs">{notice}</p>
			) : loading ? (
				<Skeleton shimmer className="mt-2 h-34 w-63.5 bg-foreground/10" />
			) : (
				chart !== null && (
					<div className="mt-2">
						<SeriesChart
							{...chart}
							width={254}
							height={136}
							compact
							onReading={read}
						/>
					</div>
				)
			)}
		</div>
	);
}
