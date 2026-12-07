import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useContext, useMemo, useState } from "react";
import { PopupContainer } from "@/components/popup-container";
import { SeriesChart } from "@/features/series/series-chart";
import {
	measuresComputing,
	measuresQueryOptions,
	type StatisticsFilters,
} from "@/features/statistics/utils";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";
import { ChartLineIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const OPEN_DELAY = 350;

export interface MeasureSeriesCardProps {
	runId: string;
	measure: string;
	label: string;
	unit: string;
	keys: readonly string[];
	// The row's value under each of `keys`; none is null, as a filter cannot pick a gap.
	group: readonly string[];
	filters: StatisticsFilters;
	name: string;
}

export function MeasureSeriesCard(props: MeasureSeriesCardProps) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const [open, setOpen] = useState(false);
	return (
		<HoverCard open={open} onOpenChange={setOpen}>
			<HoverCardTrigger
				delay={OPEN_DELAY}
				// The grid's Enter on the cell clicks its control, which hover cannot answer;
				// a pointer's click only opens, as its hover may have opened the card already.
				onClick={(event) => setOpen(event.detail === 0 ? (was) => !was : true)}
				render={
					<button
						type="button"
						aria-label={t`${props.label} of ${props.name} over time`}
						className="-my-1.5 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
					/>
				}
			>
				<ChartLineIcon className="size-3.5" />
			</HoverCardTrigger>
			<HoverCardContent
				container={container}
				side="bottom"
				align="end"
				className="w-70 p-3"
			>
				{open && <SeriesBody {...props} />}
			</HoverCardContent>
		</HoverCard>
	);
}

function SeriesBody({
	runId,
	measure,
	label,
	unit,
	keys,
	group,
	filters,
	name,
}: MeasureSeriesCardProps) {
	const { t } = useLingui();
	const read = useQuery(
		measuresQueryOptions(runId, {
			measures: [measure],
			group_by: [...keys],
			filters: {
				...filters,
				...Object.fromEntries(keys.map((key, at) => [key, [group[at] ?? ""]])),
			},
			over_time: true,
		}),
	);
	const values = read.data?.measures[0]?.rows[0]?.values;
	const series = useMemo(
		() =>
			values == null
				? undefined
				: [{ label, saved: Float64Array.from(values, (each) => each ?? NaN) }],
		[values, label],
	);
	return (
		<div className="flex flex-col gap-2">
			<p className="flex items-baseline justify-between gap-2 text-sm">
				<span className="truncate font-medium">{name}</span>
				<span className="shrink-0 text-foreground-secondary text-xs">
					{unit === "" ? label : t`${label} (${unit})`}
				</span>
			</p>
			{read.isError ? (
				<p className="text-destructive text-xs">{t`Could not read the series.`}</p>
			) : series === undefined || read.data === undefined ? (
				read.isPending ||
				read.isFetching ||
				measuresComputing(read.data, read.error, measure) ? (
					<Skeleton shimmer className="h-34 w-63.5 bg-foreground/10" />
				) : (
					<p className="text-foreground-secondary text-xs">{t`No values over time.`}</p>
				)
			) : (
				<SeriesChart
					title={t`${label} of ${name}`}
					unit={unit === "" ? null : unit}
					labels={read.data.timesteps}
					series={series}
					width={254}
					height={136}
					compact
				/>
			)}
		</div>
	);
}
