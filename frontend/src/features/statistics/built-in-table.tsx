import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { RunMeasures } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { createContext, type Ref, useContext, useMemo } from "react";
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

const MEASURE_COLUMN = "measure:";

interface SeriesSource {
	runId: string;
	keys: readonly string[];
	filters: StatisticsFilters | null;
	measures: ReadonlyMap<string, { at: number; label: string; unit: string }>;
}

const SeriesSourceContext = createContext<SeriesSource | null>(null);

// One renderer for every over-time column, reading its measure from the column and the
// rest from context: a renderer made per render would remount each cell whenever the
// columns are rebuilt, closing an open series card.
function MeasureCell({
	data,
	valueFormatted,
	column,
}: DataGridCellProps<StatisticsRow>) {
	const { t } = useLingui();
	const source = useContext(SeriesSourceContext);
	const name = column?.getColId().slice(MEASURE_COLUMN.length) ?? "";
	const measure = source?.measures.get(name);
	const group = data?.group ?? [];
	const filters = source?.filters ?? null;
	const offered =
		source !== null &&
		filters !== null &&
		measure !== undefined &&
		data?.totals[measure.at] != null &&
		group.every((each) => each !== null);
	return (
		<span className="flex items-center justify-end gap-1">
			{valueFormatted}
			{offered && (
				<MeasureSeriesCard
					runId={source.runId}
					measure={name}
					label={measure.label}
					unit={measure.unit}
					keys={source.keys}
					group={group as string[]}
					filters={filters}
					name={group
						.map((each) => (each === "" ? t`Not set` : each))
						.join(" · ")}
				/>
			)}
		</span>
	);
}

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
					exportValue: (row) => row.group[at] ?? null,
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
						colId: `${MEASURE_COLUMN}${name}`,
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
						...(dimensions.includes("time") && { cellRenderer: MeasureCell }),
					};
				},
			),
		],
		[table, i18n, descriptions],
	);
	const source = useMemo(
		(): SeriesSource => ({
			runId,
			keys: table.keys,
			filters,
			measures: new Map(
				table.measures.map(({ name, unit }, at) => [
					name,
					{ at, label: measureLabel(i18n, name), unit },
				]),
			),
		}),
		[runId, table, filters, i18n],
	);
	// The grid fills a flex column; a height on the grid alone loses to its flex basis.
	return (
		<SeriesSourceContext value={source}>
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
		</SeriesSourceContext>
	);
}
