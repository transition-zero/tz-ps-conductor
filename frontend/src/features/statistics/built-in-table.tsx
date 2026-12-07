import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { RunMeasures } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type Ref, useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
} from "@/components/data-grid";
import { FieldHelp } from "@/features/forms/field-help";
import { seriesHeader } from "@/features/series/csv";
import { MeasureSeriesCard } from "@/features/statistics/measure-series-card";
import {
	keyLabel,
	measureLabel,
	type StatisticsFilters,
	type StatisticsRow,
	tabulate,
} from "@/features/statistics/utils";
import { columnNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";

const rowId = (row: StatisticsRow) => row.id;

const NO_FILTERS: StatisticsFilters = {};

export interface BuiltInTableProps {
	measures: RunMeasures;
	runId: string;
	// The filters the rows shown were read with, which a row's series is read with too;
	// null while the table is read again, when they may not be, and rows offer no series.
	filters?: StatisticsFilters | null;
	framework: string;
	className?: string;
	ref?: Ref<DataGridHandle>;
}

export function BuiltInTable({
	measures,
	runId,
	filters = NO_FILTERS,
	framework,
	className,
	ref,
}: BuiltInTableProps) {
	const { t, i18n } = useLingui();
	const table = useMemo(() => tabulate(measures), [measures]);
	const described = useQuery(getGetFrameworkMeasuresQueryOptions(framework));
	const descriptions = useMemo(
		() =>
			new Map(
				[
					...(described.data?.measures ?? []),
					...(described.data?.built_ins ?? []),
				].map(({ name, description }) => [name, description]),
			),
		[described.data],
	);
	const columns = useMemo(
		(): DataGridColumn<StatisticsRow>[] => [
			...table.keys.map(
				(key, at): DataGridColumn<StatisticsRow> => ({
					colId: `key:${key}`,
					headerName: key,
					headerHint: keyLabel(i18n, key),
					exportHeader: key,
					filter: "text",
					pinned: "left",
					minWidth: 140,
					valueGetter: ({ data }) => data?.group[at] ?? null,
					// A key no component holds, and one held blank, both read as unset.
					valueFormatter: ({ value }) =>
						value === null || value === "" ? "—" : value,
				}),
			),
			...table.measures.map(
				({ name, unit, dimensions }, at): DataGridColumn<StatisticsRow> => {
					const label = measureLabel(i18n, name);
					const shown = columnNumber(
						i18n,
						table.rows.map(({ totals }) => totals[at]),
					);
					return {
						colId: `measure:${name}`,
						headerName: name,
						headerHint: label,
						headerEnd: (
							<FieldHelp
								label={label}
								attribute={name}
								unit={unit === "" ? null : unit}
								description={descriptions.get(name)}
							/>
						),
						exportHeader: seriesHeader(name, unit === "" ? null : unit),
						numeric: true,
						filter: "number",
						minWidth: 160,
						sortingOrder: ["desc", "asc", null],
						valueGetter: ({ data }) => data?.totals[at] ?? null,
						// A copy, as the CSV does, takes the value rather than its rounding.
						exportValue: (row) => row.totals[at] ?? null,
						valueFormatter: ({ value }) =>
							value === null ? "—" : shown(value),
						...(dimensions.includes("time") && {
							cellRenderer: ({
								data,
								valueFormatted,
							}: DataGridCellProps<StatisticsRow>) => {
								const group = data?.group ?? [];
								const named =
									filters !== null && group.every((each) => each !== null);
								return (
									<span className="flex items-center justify-end gap-1">
										{valueFormatted}
										{named && data?.totals[at] != null && (
											<MeasureSeriesCard
												runId={runId}
												measure={name}
												label={label}
												unit={unit}
												keys={table.keys}
												group={group as string[]}
												filters={filters ?? {}}
												name={group
													.map((each) => (each === "" ? t`Not set` : each))
													.join(" · ")}
											/>
										)}
									</span>
								);
							},
						}),
					};
				},
			),
		],
		[table, t, i18n, descriptions, runId, filters],
	);
	// The grid fills a flex column; a height on the grid alone loses to its flex basis.
	return (
		<div className={cn("flex flex-col", className)}>
			<DataGrid
				ref={ref}
				aria-label={t`Built-in statistics`}
				look="sheet"
				compact
				cellRange
				fitContent
				columns={columns}
				rows={table.rows}
				rowId={rowId}
			/>
		</div>
	);
}
