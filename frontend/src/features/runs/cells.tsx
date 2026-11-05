import { cn } from "cn";
import Papa from "papaparse";
import type { ReactNode } from "react";
import { DataGrid, type DataGridColumn } from "#/lib/data-grid";
import { formatNumber } from "#/lib/format-number";
import { guardFormula } from "#/lib/formula-guard";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";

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
	exportHeader,
	divisor,
	cell,
}: {
	colId: string;
	headerName: string;
	headerSubtitle?: string;
	exportHeader: string;
	divisor: number;
	cell: (row: TRow) => ExtendedFloat | null | undefined;
}): DataGridColumn<TRow> {
	return {
		colId,
		headerName,
		headerSubtitle,
		exportHeader,
		numeric: true,
		flex: 1,
		minWidth: 170,
		valueGetter: ({ data }) => (data === undefined ? null : cell(data)),
		valueFormatter: ({ value }) => formatCell(value, divisor),
	};
}

export function keyColumn<TRow>({
	colId,
	headerName,
	key,
}: {
	colId: string;
	headerName: string;
	key: (row: TRow) => string | null;
}): DataGridColumn<TRow> {
	return {
		colId,
		headerName,
		pinned: "left",
		width: 180,
		valueGetter: ({ data }) => (data === undefined ? null : key(data)),
		valueFormatter: ({ value }) => value ?? "—",
	};
}

// Up to this many rows the grid is as tall as they are; beyond it, it scrolls in a box
// of `height`.
const FIT_ROWS = 10;

export function ValuesGrid<TRow>({
	columns,
	rows,
	rowId,
	height = "h-96",
}: {
	columns: DataGridColumn<TRow>[];
	rows: TRow[];
	rowId: (row: TRow) => string;
	height?: string;
}) {
	const fit = rows.length <= FIT_ROWS;
	const grid = (
		<DataGrid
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
