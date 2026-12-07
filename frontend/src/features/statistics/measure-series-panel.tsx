import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo, useRef } from "react";
import type { DataGridHandle } from "@/components/data-grid";
import { TooltipButton } from "@/components/tooltip-button";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { track } from "@/features/product-tips/track";
import { NARROW_FOOTER } from "@/features/series/constants";
import {
	SeriesPanelContent,
	SeriesPanelFailed,
	SeriesPanelLoading,
} from "@/features/series/series-panel";
import { seriesStatistics } from "@/features/series/series-read";
import { useNarrow } from "@/features/series/use-narrow";
import {
	type MeasureSeries,
	measureSeriesQueryOptions,
	measuresComputing,
} from "@/features/statistics/utils";
import { cn } from "@/lib/utils";
import { Download } from "@/ui/icons";

export interface MeasureSeriesPanelProps {
	series: MeasureSeries;
	// The table is read again under new filters, which the series will follow.
	stale?: boolean;
	headingId: string;
	onClose: () => void;
}

export function MeasureSeriesPanel({
	series,
	stale = false,
	headingId,
	onClose,
}: MeasureSeriesPanelProps) {
	const { t } = useLingui();
	const { measure, label, unit, name } = series;
	const read = useQuery({
		...measureSeriesQueryOptions(series),
		placeholderData: keepPreviousData,
	});
	const labels = read.data?.timesteps;
	const held = read.data?.measures[0]?.rows[0]?.values;
	const values = useMemo(
		() =>
			held?.map((each): ExtendedFloat | undefined =>
				each === null ? undefined : each,
			),
		[held],
	);
	const statistics = useMemo(
		() => (values === undefined ? undefined : seriesStatistics(values)),
		[values],
	);
	const chartSeries = useMemo(
		() =>
			held == null
				? undefined
				: [{ label, saved: Float64Array.from(held, (each) => each ?? NaN) }],
		[held, label],
	);
	const field = useMemo(
		() => ({ name: measure, unit: unit === "" ? null : unit }),
		[measure, unit],
	);
	const grid = useRef<DataGridHandle>(null);
	const root = useRef<HTMLDivElement>(null);
	const narrow = useNarrow(root, NARROW_FOOTER);
	const shown =
		labels !== undefined &&
		values !== undefined &&
		statistics !== undefined &&
		chartSeries !== undefined;
	const busy = stale || read.isPlaceholderData;
	const computing =
		read.isPending ||
		busy ||
		(!shown && measuresComputing(read.data, read.error, measure));
	const download = () => {
		grid.current?.exportCsv({
			fileName: `${name}-${measure}`,
			allColumns: true,
		});
		track("results_exported", {
			what: "series",
			table: `statistics.${measure}`,
		});
	};

	return (
		<div ref={root} className="flex min-h-0 flex-1 flex-col">
			<PanelHeader
				title={name}
				subtitle={[measure, ...(unit === "" ? [] : [unit])].join(" · ")}
				subtitleEnd={
					values === undefined || busy || read.isError
						? undefined
						: plural(values.length, { one: "# step", other: "# steps" })
				}
				headingId={headingId}
				onClose={onClose}
				actions={
					shown &&
					!busy &&
					!read.isError && (
						<TooltipButton
							type="button"
							variant="ghost"
							size="icon-sm"
							label={t`Download CSV`}
							side="bottom"
							onClick={download}
						>
							<Download />
						</TooltipButton>
					)
				}
			/>
			<span role="status" className="sr-only">
				{computing ? t`Reading the series…` : ""}
			</span>
			<div
				aria-busy={busy}
				className={cn(
					"flex min-h-0 flex-1 flex-col transition-opacity",
					busy && "opacity-60",
				)}
			>
				{read.isError ? (
					<div className="px-4 py-3.5">
						<SeriesPanelFailed
							error={read.error}
							onRetry={() => void read.refetch()}
						/>
					</div>
				) : shown ? (
					<SeriesPanelContent
						title={t`${label} of ${name}`}
						field={field}
						labels={labels}
						values={values}
						statistics={statistics}
						chartSeries={chartSeries}
						grid={grid}
						narrow={narrow}
					/>
				) : computing ? (
					<SeriesPanelLoading />
				) : (
					<p className="px-4 py-3.5 text-foreground-secondary text-sm">
						{t`No values over time.`}
					</p>
				)}
			</div>
		</div>
	);
}
