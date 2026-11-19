import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { cn } from "cn";
import Papa from "papaparse";
import { type ReactNode, useMemo, useState } from "react";
import { timestepLabel } from "#/features/networks/timesteps";
import { DataGrid, type DataGridColumn } from "#/lib/data-grid";
import { formatNumber } from "#/lib/format-number";
import { guardFormula } from "#/lib/formula-guard";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";

const SPECIAL: Record<string, string> = {
	Infinity: "∞",
	"-Infinity": "−∞",
	NaN: "NaN",
};

export function formatCell(
	cell: ExtendedFloat | null | undefined,
	divisor = 1,
): string {
	if (cell === null || cell === undefined) {
		return "—";
	}
	return typeof cell === "number"
		? formatNumber(cell / divisor)
		: (SPECIAL[cell] ?? cell);
}

export interface Scale {
	unit: string;
	divisor: number;
}

const PREFIXES = ["", "k", "M", "G", "T"];
const POWER_OR_ENERGY = /^([kMGT]?)(Wh|W)$/;

function prefixedUnit(unit: string) {
	if (unit === "currency") {
		return {
			from: 0,
			write: (index: number) =>
				index === 0 ? unit : `${PREFIXES[index]} ${unit}`,
		};
	}
	const named = POWER_OR_ENERGY.exec(unit);
	if (named === null) {
		return undefined;
	}
	const [, prefix = "", base] = named;
	return {
		from: PREFIXES.indexOf(prefix),
		write: (index: number) => `${PREFIXES[index]}${base}`,
	};
}

// Only a unit whose scaled name is known scales. Any other, such as a Calliope word
// unit, a price or a free-text label, is shown as it is.
export function scaleFor(
	unit: string,
	cells: Iterable<ExtendedFloat | null>,
): Scale {
	const prefixed = prefixedUnit(unit);
	if (prefixed === undefined) {
		return { unit, divisor: 1 };
	}
	let largest = 0;
	for (const cell of cells) {
		if (typeof cell === "number" && Number.isFinite(cell)) {
			largest = Math.max(largest, Math.abs(cell));
		}
	}
	const steps =
		largest < 1000
			? 0
			: Math.min(
					PREFIXES.length - 1 - prefixed.from,
					Math.floor(Math.log10(largest) / 3),
				);
	return {
		unit: prefixed.write(prefixed.from + steps),
		divisor: 1000 ** steps,
	};
}

export function writeCsv(
	fields: readonly string[],
	rows: readonly (readonly (string | ExtendedFloat | null)[])[],
): string {
	return Papa.unparse({
		fields: fields.map(guardFormula),
		data: rows.map((row) =>
			row.map((cell) =>
				cell === null
					? ""
					: typeof cell === "number" || cell === "-Infinity"
						? String(cell)
						: guardFormula(cell),
			),
		),
	});
}

export function valueColumn<TRow>({
	colId,
	headerName,
	headerSubtitle,
	headerHint,
	headerEnd,
	exportHeader,
	divisor = 1,
	compact = false,
	format,
	cell,
}: {
	colId: string;
	headerName: string;
	headerSubtitle?: string;
	headerHint?: string;
	headerEnd?: ReactNode;
	compact?: boolean;
	exportHeader: string;
	divisor?: number;
	// In place of formatCell scaled by `divisor`.
	format?: (cell: ExtendedFloat | null | undefined, row: TRow) => string;
	cell: (row: TRow) => ExtendedFloat | null | undefined;
}): DataGridColumn<TRow> {
	return {
		colId,
		headerName,
		headerSubtitle,
		headerHint,
		headerEnd,
		exportHeader,
		numeric: true,
		flex: 1,
		minWidth: compact ? 80 : 170,
		...(compact && { wrapHeaderText: true, autoHeaderHeight: true }),
		valueGetter: ({ data }) => (data === undefined ? null : cell(data)),
		valueFormatter: ({ value, data }) =>
			format === undefined || data === undefined
				? formatCell(value, divisor)
				: format(value, data),
	};
}

export function keyColumn<TRow>({
	colId,
	headerName,
	key,
	compact = false,
}: {
	colId: string;
	headerName: string;
	key: (row: TRow) => string | null;
	compact?: boolean;
}): DataGridColumn<TRow> {
	return {
		colId,
		headerName,
		pinned: "left",
		width: compact ? 120 : 180,
		valueGetter: ({ data }) => (data === undefined ? null : key(data)),
		valueFormatter: ({ value }) => value ?? "—",
	};
}

// Up to this many rows the grid is as tall as they are; beyond it, it scrolls in a box
// of `height`.
const FIT_ROWS = 10;

export function ValuesGrid<TRow>({
	"aria-label": label,
	columns,
	rows,
	rowId,
	height = "h-96",
}: {
	"aria-label": string;
	columns: DataGridColumn<TRow>[];
	rows: TRow[];
	rowId: (row: TRow) => string;
	height?: string;
}) {
	const fit = rows.length <= FIT_ROWS;
	const grid = (
		<DataGrid
			aria-label={label}
			columns={columns}
			rows={rows}
			rowId={rowId}
			fitRows={fit}
			cellRange
		/>
	);
	return fit ? grid : <div className={cn("flex flex-col", height)}>{grid}</div>;
}

export interface CellsColumn {
	key: string;
	header: ReactNode;
}

export interface CellsRow {
	key: string;
	head: ReactNode;
	cells: readonly ReactNode[];
}

export function CellsTable({
	label,
	corner,
	columns,
	rows,
}: {
	label: string;
	corner: string;
	columns: readonly CellsColumn[];
	rows: readonly CellsRow[];
}) {
	return (
		<div className="overflow-auto">
			<table aria-label={label} className="whitespace-nowrap text-xs">
				<thead>
					<tr>
						<th className="pe-3 text-start font-medium">{corner}</th>
						{columns.map((column) => (
							<th key={column.key} className="pe-3 text-end font-medium">
								{column.header}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="font-mono tabular-nums">
					{rows.map((row) => (
						<tr key={row.key}>
							<th scope="row" className="pe-3 text-start font-normal">
								{row.head}
							</th>
							{row.cells.map((value, index) => (
								<td
									key={columns[index]?.key ?? index}
									className="pe-3 text-end"
								>
									{value}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

type Cell = ExtendedFloat | null;

export interface ShapedRow {
	component: string | null;
	total: Cell;
	values: readonly Cell[] | null;
}

export interface ShapedColumn {
	key: string;
	headerName: string;
	headerSubtitle?: string;
	headerEnd?: ReactNode;
	exportHeader: string;
	rows: readonly ShapedRow[];
	format: (cell: Cell | undefined) => string;
}

export type Dimension = "components" | "time";

interface ShapedGridRow {
	key: string;
	cells: (Cell | undefined)[];
}

const shapedRowId = (row: ShapedGridRow) => row.key;

// Rows by component, or by timestep; a value over both shows one chosen component's
// timesteps. Pass `columns` memoised, as DataGrid's own columns are.
export function ShapedGrid({
	"aria-label": label,
	dimensions,
	timesteps,
	columns,
}: {
	"aria-label": string;
	dimensions: readonly Dimension[];
	timesteps: readonly string[];
	columns: readonly ShapedColumn[];
}) {
	const byComponent = dimensions.includes("components");
	const overTime = dimensions.includes("time");
	const components = useMemo(
		() => [
			...new Set(
				columns.flatMap((column) =>
					column.rows.map((row) => row.component ?? ""),
				),
			),
		],
		[columns],
	);
	const [picked, setPicked] = useState("");
	const chosen = components.includes(picked) ? picked : (components[0] ?? "");
	const rows = useMemo((): ShapedGridRow[] => {
		const rowOf = (column: ShapedColumn) =>
			byComponent
				? column.rows.find((row) => (row.component ?? "") === chosen)
				: column.rows[0];
		return overTime
			? timesteps.map((timestep, index) => ({
					key: timestep,
					cells: columns.map((column) => rowOf(column)?.values?.[index]),
				}))
			: components.map((component) => ({
					key: component,
					cells: columns.map(
						(column) =>
							column.rows.find((row) => (row.component ?? "") === component)
								?.total,
					),
				}));
	}, [columns, components, timesteps, overTime, byComponent, chosen]);
	const gridColumns = useMemo(
		() => [
			keyColumn<ShapedGridRow>({
				colId: overTime ? "timestep" : "component",
				headerName: overTime ? "Timestep" : "Component",
				key: (row) =>
					row.key === "" ? null : overTime ? timestepLabel(row.key) : row.key,
			}),
			...columns.map((column, index) =>
				valueColumn<ShapedGridRow>({
					colId: column.key,
					headerName: column.headerName,
					headerSubtitle: column.headerSubtitle,
					headerEnd: column.headerEnd,
					exportHeader: column.exportHeader,
					format: (cell) => column.format(cell),
					cell: (row) => row.cells[index],
				}),
			),
		],
		[columns, overTime],
	);
	const grid = (
		<ValuesGrid
			aria-label={label}
			columns={gridColumns}
			rows={rows}
			rowId={shapedRowId}
		/>
	);
	if (!(byComponent && overTime)) {
		return grid;
	}
	return (
		<div className="flex flex-col gap-2">
			<Select
				value={chosen}
				items={components.map((component) => ({
					value: component,
					label: component,
				}))}
				onValueChange={(next) => next !== null && setPicked(next)}
			>
				<SelectTrigger aria-label="Component" className="w-fit min-w-48">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{components.map((component) => (
						<SelectItem key={component} value={component}>
							{component}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{grid}
		</div>
	);
}
