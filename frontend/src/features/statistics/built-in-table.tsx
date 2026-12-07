import { useLingui } from "@lingui/react/macro";
import type { RunMeasures } from "@tz-ps-conductor/sdk/generated/model";
import { type Ref, useMemo } from "react";
import {
	DataGrid,
	type DataGridColumn,
	type DataGridHandle,
} from "@/components/data-grid";
import { seriesHeader } from "@/features/series/csv";
import {
	keyLabel,
	measureLabel,
	type StatisticsRow,
	tabulate,
} from "@/features/statistics/utils";
import { cn } from "@/lib/utils";

const rowId = (row: StatisticsRow) => row.id;

export interface BuiltInTableProps {
	measures: RunMeasures;
	className?: string;
	ref?: Ref<DataGridHandle>;
}

export function BuiltInTable({ measures, className, ref }: BuiltInTableProps) {
	const { t, i18n } = useLingui();
	const table = useMemo(() => tabulate(measures), [measures]);
	const columns = useMemo(
		(): DataGridColumn<StatisticsRow>[] => [
			...table.keys.map(
				(key, at): DataGridColumn<StatisticsRow> => ({
					colId: `key:${key}`,
					headerName: keyLabel(i18n, key),
					exportHeader: key,
					filter: "text",
					minWidth: 140,
					valueGetter: ({ data }) => data?.group[at] ?? null,
					// A key no component holds, and one held blank, both read as unset.
					valueFormatter: ({ value }) =>
						value === null || value === "" ? "—" : value,
				}),
			),
			...table.measures.map(
				({ name, unit }, at): DataGridColumn<StatisticsRow> => {
					const label = measureLabel(i18n, name);
					return {
						colId: `measure:${name}`,
						headerName: unit === "" ? label : t`${label} (${unit})`,
						exportHeader: seriesHeader(name, unit === "" ? null : unit),
						numeric: true,
						filter: "number",
						minWidth: 160,
						sortingOrder: ["desc", "asc", null],
						valueGetter: ({ data }) => data?.totals[at] ?? null,
						valueFormatter: ({ value }) =>
							value === null
								? "—"
								: i18n.number(
										value,
										Math.abs(value) < 1
											? { maximumSignificantDigits: 6 }
											: { maximumFractionDigits: 3 },
									),
					};
				},
			),
		],
		[table, t, i18n],
	);
	// The grid fills a flex column; a height on the grid alone loses to its flex basis.
	return (
		<div className={cn("flex flex-col", className)}>
			<DataGrid
				ref={ref}
				aria-label={t`Built-in statistics`}
				look="sheet"
				compact
				fitContent
				columns={columns}
				rows={table.rows}
				rowId={rowId}
			/>
		</div>
	);
}
