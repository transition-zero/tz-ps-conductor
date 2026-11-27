import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Network, ValueQuery } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChartWindow } from "@/components/chart";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import {
	type ChartSettings,
	type DataTable,
	dataTable,
} from "@/features/visualisation/utils";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

export interface ChartDataProps {
	project: string;
	name: string;
	network: Network;
	current: boolean;
	/** The chart's own request; the table keeps only its limit on the colour. */
	request: ValueQuery;
	settings: ChartSettings;
	window: ChartWindow | null;
	period: readonly string[];
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	labelledBy: string;
	/** In full view the page scrolls the table, not a viewport of its own. */
	fullView?: boolean;
}

// Rows mounted per page; a year of hourly rows is 8,760.
const PAGE = 500;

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
	labelledBy,
	fullView = false,
}: ChartDataProps) {
	const { t, i18n } = useLingui();
	const limits = Object.fromEntries(
		Object.entries(request.limits ?? {}).filter(
			([key]) => key === settings.colour,
		),
	);
	const query = useQuery(
		valuesQueryOptions(project, name, network, { ...request, limits }),
	);
	const table = useMemo(
		() =>
			query.data &&
			dataTable(i18n, query.data, settings, period, carriers, window),
		[i18n, query.data, settings, period, carriers, window],
	);

	const [page, setPage] = useState<{
		of?: DataTable;
		count: number;
		revealed?: number;
	}>({ count: PAGE });
	// A new table starts again at its first page.
	const { count, revealed } = page.of === table ? page : { count: PAGE };
	const revealedRow = useRef<HTMLTableRowElement>(null);
	// The last Show more leaves no button to hold focus, so it goes to the first new row.
	useEffect(() => {
		if (revealed !== undefined) revealedRow.current?.focus();
	}, [revealed]);

	const refreshing = useRefreshRetired(project, name, current, query.error);
	const error = refreshing ? null : query.error;
	const problem = problemOf(error);
	if (problem?.type === "/problems/query-too-large")
		return (
			<ChartCardState role="alert" title={t`Too much data`}>
				<p>{problem.detail}</p>
				<p>{t`Narrow the formula with a selection.`}</p>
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
	const leading = table.rows[0]?.labels.length ?? 0;
	return (
		<div className="flex flex-col items-start gap-2">
			<ScrollArea
				orientation="both"
				className="w-full rounded-lg border"
				viewportClassName={fullView ? undefined : "max-h-90"}
			>
				<table
					aria-labelledby={labelledBy}
					className="w-full text-sm tabular-nums"
				>
					<thead className="sticky top-0 bg-muted">
						<tr>
							{table.columns.map((column, index) => (
								<th
									key={column}
									scope="col"
									className={
										index < leading
											? "px-3 py-2 text-start font-medium"
											: "px-3 py-2 text-end font-medium"
									}
								>
									{column}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{table.rows.slice(0, count).map(({ labels, values }, index) => (
							<tr
								key={labels.join("\u0000")}
								ref={index === revealed ? revealedRow : undefined}
								tabIndex={index === revealed ? -1 : undefined}
								className="border-t"
							>
								{labels.map((label, index) => (
									<th
										key={table.columns[index]}
										scope="row"
										className="px-3 py-1.5 text-start font-normal"
									>
										{label}
									</th>
								))}
								{values.map((value, index) => (
									<td
										key={table.columns[leading + index]}
										className="px-3 py-1.5 text-end"
									>
										{value === null
											? "—"
											: i18n.number(
													value,
													// Up to 3 decimals, as the design prints them; below 1, digits that count.
													Math.abs(value) < 1
														? { maximumSignificantDigits: 6 }
														: undefined,
												)}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</ScrollArea>
			{table.rows.length > count && (
				<Button
					variant="ghost"
					size="sm"
					onClick={() =>
						setPage({
							of: table,
							count: count + PAGE,
							revealed: count + PAGE >= table.rows.length ? count : undefined,
						})
					}
				>
					{t`Show more`}
				</Button>
			)}
		</div>
	);
}
