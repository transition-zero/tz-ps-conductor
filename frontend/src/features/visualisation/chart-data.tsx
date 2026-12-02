import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Network, ValueQuery } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import type { ChartWindow } from "@/components/chart";
import { DataGrid, type DataGridColumn } from "@/components/data-grid";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import { isFilterable } from "@/features/visualisation/filters";
import {
	type ChartSettings,
	type DataTable,
	dataTable,
} from "@/features/visualisation/utils";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import { Skeleton } from "@/ui/skeleton";

export interface ChartDataProps {
	project: string;
	name: string;
	network: Network;
	current: boolean;
	/** The chart's own request; the table drops its limits. */
	request: ValueQuery;
	settings: ChartSettings;
	window: ChartWindow | null;
	period: readonly string[];
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	label: string;
	fullView?: boolean;
}

type Row = DataTable["rows"][number];

const rowId = (row: Row) => row.labels.join("\u0000");

export function ChartData({
	project,
	name,
	network,
	current,
	request,
	settings,
	window,
	period,
	carriers,
	label,
	fullView = false,
}: ChartDataProps) {
	const { t, i18n } = useLingui();
	const query = useQuery(
		valuesQueryOptions(project, name, network, { ...request, limits: {} }),
	);
	const table = useMemo(
		() =>
			query.data &&
			dataTable(i18n, query.data, settings, period, carriers, window),
		[i18n, query.data, settings, period, carriers, window],
	);

	const columns = useMemo((): DataGridColumn<Row>[] => {
		if (!table) return [];
		const leading = table.rows[0]?.labels.length ?? 0;
		return table.columns.map((column, index) =>
			index < leading
				? {
						colId: `label-${index}`,
						headerName: column,
						// Labels such as "2 Jan" and "bus 10" sort wrongly as text.
						sortable: false,
						valueGetter: ({ data }) => data?.labels[index],
					}
				: {
						colId: `value-${index}`,
						headerName: column,
						numeric: true,
						valueGetter: ({ data }) => data?.values[index - leading] ?? null,
						valueFormatter: ({ value }) =>
							value === null
								? "—"
								: i18n.number(
										value,
										// Up to 3 decimals, as the design prints them; below 1, digits that count.
										Math.abs(value) < 1
											? { maximumSignificantDigits: 6 }
											: undefined,
									),
					},
		);
	}, [table, i18n]);

	const refreshing = useRefreshRetired(project, name, current, query.error);
	const error = refreshing ? null : query.error;
	const problem = problemOf(error);
	if (problem?.type === "/problems/query-too-large")
		return (
			<ChartCardState role="alert" title={t`Too much data`}>
				<p>{problem.detail}</p>
				{isFilterable(settings, network.framework) && current && (
					<p>{t`Narrow it with a filter.`}</p>
				)}
			</ChartCardState>
		);
	if (problem?.type === "/problems/invalid-derived-values")
		return (
			<ChartCardState
				role="alert"
				title={t`This formula could not be worked out`}
			>
				{problem.detail}
			</ChartCardState>
		);
	if (error !== null)
		return (
			<ReadFailed
				error={error}
				onRetry={() => void query.refetch()}
				className="items-center py-8 text-center"
			/>
		);
	if (!table)
		return (
			<div role="status" aria-label={t`Loading data`}>
				<Skeleton className="h-40 w-full bg-foreground/8" />
			</div>
		);
	if (table.rows.length === 0)
		return (
			<ChartCardState title={t`Nothing to chart`}>
				{t`No component gives this formula a value.`}
			</ChartCardState>
		);
	return (
		<div className={fullView ? "flex h-160 flex-col" : "flex h-90 flex-col"}>
			<DataGrid<Row>
				aria-label={label}
				look="sheet"
				fitContent
				columns={columns}
				rows={table.rows}
				rowId={rowId}
				cellRange
			/>
		</div>
	);
}
