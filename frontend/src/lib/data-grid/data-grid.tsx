import { DownloadSimpleIcon } from "@phosphor-icons/react";
import type {
	GetRowIdParams,
	GridApi,
	ProcessCellForExportParams,
	RowClassParams,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import { type DataGridColumn, toColDef } from "./columns";
import { gridEdition } from "./register";
import { gridTheme } from "./theme";

export interface DataGridProps<TRow> {
	columns: DataGridColumn<TRow>[];
	rows: TRow[];
	rowId: (row: TRow) => string;
	empty?: ReactNode;
	filterPlaceholder?: string;
	summary?: ReactNode;
	actions?: ReactNode;
	exportFileName?: string;
	fitRows?: boolean;
	rowClass?: (row: TRow) => string | undefined;
	// Scrolled to and focused when it is set or changes, and once the rows render.
	focusCell?: { rowId: string; colId: string };
}

function focusOn(
	api: GridApi | undefined,
	target: { rowId: string; colId: string } | undefined,
) {
	const node = target === undefined ? undefined : api?.getRowNode(target.rowId);
	if (api === undefined || target === undefined || node?.rowIndex == null) {
		return;
	}
	api.ensureNodeVisible(node);
	api.ensureColumnVisible(target.colId);
	api.setFocusedCell(node.rowIndex, target.colId);
}

const DEFAULT_COLUMN = { sortable: true, resizable: true, minWidth: 100 };

// A spreadsheet runs a cell that opens with one of these as a formula.
const FORMULA_START = /^[=+\-@\t\r]/;

// A processCellCallback replaces the export's own use of a column's valueFormatter.
function exportCell({
	value,
	column,
	formatValue,
}: ProcessCellForExportParams) {
	const text =
		column.getColDef().valueFormatter === undefined
			? value
			: formatValue(value);
	return typeof value === "string" && FORMULA_START.test(text)
		? `'${text}`
		: text;
}

// Pass `columns` as a module constant or a memoised array: a new array on every
// render re-applies the column definitions and resets sort and width.
// `fitRows` renders every row with no scroll of its own, so keep it to short lists.
export function DataGrid<TRow>({
	columns,
	rows,
	rowId,
	empty,
	filterPlaceholder,
	summary,
	actions,
	exportFileName,
	fitRows = false,
	rowClass,
	focusCell,
}: DataGridProps<TRow>) {
	const grid = useRef<AgGridReact<TRow>>(null);
	const [quickFilter, setQuickFilter] = useState("");
	const edition = gridEdition();
	const columnDefs = useMemo(
		() => columns.map((column) => toColDef(column, edition)),
		[columns, edition],
	);
	const getRowId = useCallback(
		({ data }: GetRowIdParams<TRow>) => rowId(data),
		[rowId],
	);
	const getRowClass = useMemo(
		() =>
			rowClass === undefined
				? undefined
				: ({ data }: RowClassParams<TRow>) =>
						data === undefined ? undefined : rowClass(data),
		[rowClass],
	);

	useEffect(() => {
		focusOn(grid.current?.api, focusCell);
	}, [focusCell]);

	if (rows.length === 0 && empty !== undefined) {
		return <>{empty}</>;
	}

	const toolbar =
		filterPlaceholder !== undefined ||
		summary !== undefined ||
		actions !== undefined ||
		exportFileName !== undefined;

	return (
		<div
			className={
				fitRows
					? "flex flex-col overflow-hidden rounded-md border bg-background"
					: "flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-background"
			}
		>
			{toolbar && (
				<div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
					{filterPlaceholder !== undefined && (
						<Input
							value={quickFilter}
							onChange={(event) => setQuickFilter(event.target.value)}
							placeholder={filterPlaceholder}
							aria-label={filterPlaceholder}
							className="h-7 w-56 text-xs"
						/>
					)}
					{summary !== undefined && (
						<span className="text-muted-foreground text-xs">{summary}</span>
					)}
					<div className="ms-auto flex items-center gap-2">
						{actions}
						{exportFileName !== undefined && (
							<Button
								variant="outline"
								size="sm"
								onClick={() =>
									grid.current?.api.exportDataAsCsv({
										fileName: exportFileName,
										processCellCallback: exportCell,
									})
								}
							>
								<DownloadSimpleIcon data-icon="inline-start" />
								Export CSV
							</Button>
						)}
					</div>
				</div>
			)}
			<div className={fitRows ? undefined : "min-h-0 flex-1"}>
				<AgGridReact<TRow>
					ref={grid}
					theme={gridTheme}
					columnDefs={columnDefs}
					defaultColDef={DEFAULT_COLUMN}
					rowData={rows}
					getRowId={getRowId}
					getRowClass={getRowClass}
					onFirstDataRendered={({ api }) => focusOn(api, focusCell)}
					quickFilterText={quickFilter}
					domLayout={fitRows ? "autoHeight" : "normal"}
				/>
			</div>
		</div>
	);
}
