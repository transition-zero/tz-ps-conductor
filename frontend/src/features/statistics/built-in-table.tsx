import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { NetworkMeasures } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	createContext,
	type Ref,
	useContext,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
} from "@/components/data-grid";
import { FieldHelp } from "@/features/forms/field-help";
import { trackGrid } from "@/features/product-tips/grid-usage";
import { seriesHeader } from "@/features/series/csv";
import { MeasureSeriesCard } from "@/features/statistics/measure-series-card";
import {
	keyLabel,
	MEASURE_COLUMN,
	type MeasureSeries,
	type MeasuresTarget,
	measureColumnId,
	measureLabel,
	type StatisticsFilters,
	type StatisticsRow,
	tabulate,
} from "@/features/statistics/utils";
import { type ColumnNumber, columnNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";

const rowId = (row: StatisticsRow) => row.id;

const NO_FILTERS: StatisticsFilters = {};

interface SeriesSource {
	target: MeasuresTarget;
	keys: readonly string[];
	filters: StatisticsFilters | null;
	measures: ReadonlyMap<string, { at: number; label: string; unit: string }>;
}

// The series a row offers under a measure: none while the table is read again, for a
// row with no value, or one grouped under a gap, which no filter can pick.
function seriesOf(
	source: SeriesSource | null,
	measure: string,
	row: StatisticsRow | undefined,
	notSet: string,
): MeasureSeries | undefined {
	const held = source?.measures.get(measure);
	const filters = source?.filters ?? null;
	const group = row?.group ?? [];
	if (
		source === null ||
		filters === null ||
		held === undefined ||
		row?.totals[held.at] == null ||
		!group.every((each) => each !== null)
	)
		return undefined;
	const named = group as string[];
	return {
		target: source.target,
		measure,
		label: held.label,
		unit: held.unit,
		keys: source.keys,
		group: named,
		filters,
		name: named.map((each) => (each === "" ? notSet : each)).join(" · "),
	};
}

const SeriesSourceContext = createContext<SeriesSource | null>(null);
const ColumnNumbersContext = createContext<ReadonlyMap<string, ColumnNumber>>(
	new Map(),
);
const SeriesOnCellClickContext = createContext(false);
const SeriesOpenContext = createContext<
	((series: MeasureSeries, byKey: boolean) => void) | undefined
>(undefined);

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
	const series = seriesOf(source, name, data, t`Not set`);
	const opens = useContext(SeriesOpenContext);
	const noise = useContext(ColumnNumbersContext).get(name)?.noise;
	const opensOnCellClick = useContext(SeriesOnCellClickContext);
	const onOpen = series && opens;
	// The gap holds the button's place, so the column's figures line up.
	if (series === undefined)
		return (
			<span className="flex items-center justify-end gap-1">
				{valueFormatted}
				<span aria-hidden className="size-6 shrink-0" />
			</span>
		);
	return (
		<span className="flex justify-end">
			<MeasureSeriesCard
				series={series}
				noise={noise}
				opensOnCellClick={opensOnCellClick}
				onOpen={onOpen && ((byKey) => onOpen(series, byKey))}
			>
				{valueFormatted}
			</MeasureSeriesCard>
		</span>
	);
}

export interface BuiltInTableProps {
	measures: NetworkMeasures;
	target: MeasuresTarget;
	// The filters the rows shown were read with, which a row's series is read with too;
	// null while the table is read again, when they may not be, and rows offer no series.
	filters?: StatisticsFilters | null;
	framework: string;
	// Opens a row's measure over time in full from its chart button; without it, a click
	// opens the button's card.
	onSeriesOpen?: (series: MeasureSeries, byKey: boolean) => void;
	seriesOnCellClick?: boolean;
	focusCell?: { rowId: string; colId: string };
	onFocusCellUsed?: () => void;
	className?: string;
	ref?: Ref<DataGridHandle>;
}

export function BuiltInTable({
	measures,
	target,
	filters = NO_FILTERS,
	framework,
	onSeriesOpen,
	seriesOnCellClick = false,
	focusCell,
	onFocusCellUsed,
	className,
	ref,
}: BuiltInTableProps) {
	const { t, i18n } = useLingui();
	const table = useMemo(() => tabulate(measures), [measures]);
	const opensOnCellClick = onSeriesOpen !== undefined && seriesOnCellClick;
	const numbers = useMemo(
		() =>
			new Map(
				table.measures.map(({ name }, at) => [
					name,
					columnNumber(
						i18n,
						table.rows.map(({ totals }) => totals[at]),
					),
				]),
			),
		[table, i18n],
	);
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
	// The source a click reads its row's series from, without rebuilding the columns.
	const current = useRef<SeriesSource | null>(null);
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
					const shown = numbers.get(name);
					if (shown === undefined) throw new Error(`no format for ${name}`);
					return {
						colId: measureColumnId(name),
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
						nameAtStart: true,
						filter: "number",
						minWidth: 160,
						sortingOrder: ["desc", "asc", null],
						valueGetter: ({ data }) => data?.totals[at] ?? null,
						// A copy, as the CSV does, takes the value rather than its rounding.
						exportValue: (row) => row.totals[at] ?? null,
						valueFormatter: ({ value }) =>
							value === null ? "—" : shown.format(value),
						...(dimensions.includes("time") && {
							cellRenderer: MeasureCell,
							...(onSeriesOpen &&
								opensOnCellClick && {
									openOnClick: true,
									onOpen: (row: StatisticsRow) => {
										const series = seriesOf(
											current.current,
											name,
											row,
											t`Not set`,
										);
										if (series !== undefined) onSeriesOpen(series, false);
									},
								}),
						}),
					};
				},
			),
		],
		[table, numbers, i18n, t, descriptions, onSeriesOpen, opensOnCellClick],
	);
	const source = useMemo(
		(): SeriesSource => ({
			target,
			keys: table.keys,
			filters,
			measures: new Map(
				table.measures.map(({ name, unit }, at) => [
					name,
					{ at, label: measureLabel(i18n, name), unit },
				]),
			),
		}),
		[target, table, filters, i18n],
	);
	useLayoutEffect(() => {
		current.current = source;
	}, [source]);
	// The grid fills a flex column; a height on the grid alone loses to its flex basis.
	return (
		<SeriesSourceContext value={source}>
			<ColumnNumbersContext value={numbers}>
				<SeriesOnCellClickContext value={opensOnCellClick}>
					<SeriesOpenContext value={onSeriesOpen}>
						<div className={cn("flex flex-col", className)}>
							<DataGrid
								onUsage={trackGrid("statistics")}
								ref={ref}
								aria-label={t`Built-in statistics`}
								look="sheet"
								compact
								cellRange
								fitContent
								columns={columns}
								rows={table.rows}
								rowId={rowId}
								focusCell={focusCell}
								onFocusCellUsed={onFocusCellUsed}
							/>
						</div>
					</SeriesOpenContext>
				</SeriesOnCellClickContext>
			</ColumnNumbersContext>
		</SeriesSourceContext>
	);
}
