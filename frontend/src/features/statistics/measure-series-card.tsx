import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useContext, useMemo, useRef, useState } from "react";
import { isOpeningClick } from "@/components/data-grid";
import { PopupContainer } from "@/components/popup-container";
import { track } from "@/features/product-tips/track";
import { SeriesCard } from "@/features/series/series-card";
import { seriesStatistics } from "@/features/series/series-read";
import {
	type MeasureSeries,
	measureSeriesQueryOptions,
	measuresComputing,
} from "@/features/statistics/utils";
import { columnNumber } from "@/lib/format-number";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";
import { ChartLineIcon } from "@/ui/icons";

const OPEN_DELAY = 350;

export interface MeasureSeriesCardProps {
	series: MeasureSeries;
	// `byKey` when Enter on the cell pressed the button rather than a pointer.
	onOpen?: (byKey: boolean) => void;
	// The value the button stands beside, which opens the card on hover too.
	children?: ReactNode;
	// Below this a total in the cell's column is solver noise.
	noise?: number;
	// Set when the grid opens the series from a click on the cell.
	opensOnCellClick?: boolean;
}

export function MeasureSeriesCard({
	series,
	onOpen,
	children,
	noise = 0,
	opensOnCellClick = false,
}: MeasureSeriesCardProps) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const [open, setOpen] = useState(false);
	// A click that opened the panel keeps the card shut, a pending hover included,
	// until the pointer comes back.
	const clicked = useRef(false);
	return (
		<HoverCard
			open={open}
			onOpenChange={(next) => {
				if (next && !clicked.current && !open)
					track("preview_opened", { what: "statistic_preview", from: "hover" });
				if (!next || !clicked.current) setOpen(next);
			}}
		>
			<HoverCardTrigger
				delay={OPEN_DELAY}
				onClick={(event) => {
					const onButton =
						event.target instanceof Element &&
						event.target.closest("button") !== null;
					const opensPanel = onButton
						? onOpen !== undefined
						: opensOnCellClick && isOpeningClick(event.nativeEvent);
					if (!opensPanel) return;
					if (event.detail > 0) clicked.current = true;
					setOpen(false);
				}}
				onPointerEnter={() => {
					clicked.current = false;
				}}
				render={<span className="inline-flex items-center gap-1" />}
			>
				{children}
				<button
					type="button"
					aria-label={t`${series.label} of ${series.name} over time`}
					className="-my-1.5 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
					onClick={(event) => {
						if (onOpen !== undefined) onOpen(event.detail === 0);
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
				{open && <SeriesBody source={series} noise={noise} />}
			</HoverCardContent>
		</HoverCard>
	);
}

function SeriesBody({
	source,
	noise,
}: {
	source: MeasureSeries;
	noise: number;
}) {
	const { measure, label, unit, name } = source;
	const { t, i18n } = useLingui();
	const read = useQuery(measureSeriesQueryOptions(source));
	const stored = read.data?.measures[0]?.rows[0]?.values;
	// A total sums the steps, so a step's noise is the total's shared among them.
	const values = useMemo(() => {
		const step = stored == null ? 0 : noise / Math.max(stored.length, 1);
		return stored?.map((value) =>
			value !== null && Math.abs(value) < step ? 0 : value,
		);
	}, [stored, noise]);
	const format = useMemo(
		() =>
			values === undefined ? undefined : columnNumber(i18n, values).format,
		[values, i18n],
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
			format={format}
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
