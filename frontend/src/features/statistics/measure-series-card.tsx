import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useContext, useMemo, useState } from "react";
import { PopupContainer } from "@/components/popup-container";
import { SeriesCard } from "@/features/series/series-card";
import { seriesStatistics } from "@/features/series/series-read";
import {
	type MeasureSeries,
	measureSeriesQueryOptions,
	measuresComputing,
} from "@/features/statistics/utils";
import type { ColumnNumber } from "@/lib/format-number";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";
import { ChartLineIcon } from "@/ui/icons";

const OPEN_DELAY = 350;

export interface MeasureSeriesCardProps {
	series: MeasureSeries;
	// `byKey` when Enter on the cell pressed the button rather than a pointer.
	onOpen?: (byKey: boolean) => void;
	// The value the button stands beside, which opens the card on hover too.
	children?: ReactNode;
	// The cell's column's, so the card reads as the cell does.
	number?: ColumnNumber;
}

export function MeasureSeriesCard({
	series,
	onOpen,
	children,
	number,
}: MeasureSeriesCardProps) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const [open, setOpen] = useState(false);
	return (
		<HoverCard open={open} onOpenChange={setOpen}>
			<HoverCardTrigger
				delay={OPEN_DELAY}
				render={<span className="flex items-center justify-end gap-1" />}
			>
				{children}
				<button
					type="button"
					aria-label={t`${series.label} of ${series.name} over time`}
					className="-my-1.5 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
					onClick={(event) => {
						if (onOpen !== undefined) {
							setOpen(false);
							onOpen(event.detail === 0);
						}
						// The grid's Enter on the cell clicks its control, which hover cannot
						// answer; a pointer's click only opens, as its hover may have opened the
						// card already.
						else setOpen(event.detail === 0 ? (was) => !was : true);
					}}
				>
					<ChartLineIcon className="size-3.5" />
				</button>
			</HoverCardTrigger>
			<HoverCardContent
				container={container}
				side="bottom"
				align="end"
				className="w-70 p-3"
			>
				{open && <SeriesBody source={series} number={number} />}
			</HoverCardContent>
		</HoverCard>
	);
}

function SeriesBody({
	source,
	number,
}: {
	source: MeasureSeries;
	number: ColumnNumber | undefined;
}) {
	const { measure, label, unit, name } = source;
	const { t } = useLingui();
	const read = useQuery(measureSeriesQueryOptions(source));
	const stored = read.data?.measures[0]?.rows[0]?.values;
	const noise = number?.noise ?? 0;
	const values = useMemo(
		() =>
			stored?.map((value) =>
				value !== null && Math.abs(value) < noise ? 0 : value,
			),
		[stored, noise],
	);
	const series = useMemo(
		() =>
			values == null
				? undefined
				: [{ label, saved: Float64Array.from(values, (each) => each ?? NaN) }],
		[values, label],
	);
	const statistics = useMemo(
		() =>
			values == null
				? undefined
				: seriesStatistics(values.map((value) => value ?? undefined)),
		[values],
	);
	const ready = series !== undefined && read.data !== undefined;
	const loading =
		!ready &&
		(read.isPending ||
			read.isFetching ||
			measuresComputing(read.data, read.error, measure));
	return (
		<SeriesCard
			heading={
				<p className="flex items-baseline justify-between gap-2 text-sm">
					<span className="truncate font-medium">{name}</span>
					<span className="shrink-0 text-foreground-secondary text-xs">
						{unit === "" ? label : t`${label} (${unit})`}
					</span>
				</p>
			}
			statistics={statistics}
			format={number?.format}
			loading={loading}
			failed={read.isError}
			notice={ready || loading ? undefined : t`No values over time.`}
			chart={
				series === undefined || read.data === undefined
					? null
					: {
							title: t`${label} of ${name}`,
							unit: unit === "" ? null : unit,
							labels: read.data.timesteps,
							series,
						}
			}
		/>
	);
}
