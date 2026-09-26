import type { GetRowIdParams } from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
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
}

const DEFAULT_COLUMN = { sortable: true, resizable: true, minWidth: 100 };

// Pass `columns` as a module constant or a memoised array: a new array on every
// render re-applies the column definitions and resets sort and width.
export function DataGrid<TRow>({
	columns,
	rows,
	rowId,
	empty,
	filterPlaceholder,
	summary,
}: DataGridProps<TRow>) {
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

	if (rows.length === 0 && empty !== undefined) {
		return <>{empty}</>;
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-background">
			{(filterPlaceholder !== undefined || summary !== undefined) && (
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
				</div>
			)}
			<div className="min-h-0 flex-1">
				<AgGridReact<TRow>
					theme={gridTheme}
					columnDefs={columnDefs}
					defaultColDef={DEFAULT_COLUMN}
					rowData={rows}
					getRowId={getRowId}
					quickFilterText={quickFilter}
				/>
			</div>
		</div>
	);
}
