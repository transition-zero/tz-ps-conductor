import type {
	CellKeyDownEvent,
	GetRowIdParams,
	RowClassParams,
	RowClickedEvent,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import { type DataGridColumn, toColDef } from "@/components/data-grid/columns";
import { useGridLocaleText } from "@/components/data-grid/locale-text";
import { gridEdition } from "@/components/data-grid/register";
import { gridTheme } from "@/components/data-grid/theme";

interface DataGridProps<TRow> {
	"aria-label": string;
	columns: DataGridColumn<TRow>[];
	rows: TRow[];
	rowId: (row: TRow) => string;
	empty?: ReactNode;
	fitRows?: boolean;
	// Class name -> whether a row has it, checked again whenever the row changes.
	rowClasses?: Record<string, (row: TRow) => boolean>;
	// A click on a row, or Enter on one of its cells, other than on a control inside
	// it, opens the row.
	onRowOpen?: (row: TRow) => void;
}

const DEFAULT_COLUMN = { sortable: true, resizable: true, minWidth: 100 };

// A click on one of these does its own thing, and does not open the row.
const OWN_CLICK =
	"a, button, input, select, textarea, label, [role=button], [role=checkbox], [role=switch], [role=menuitem]";

// Pass `columns` as a module constant or a memoised array: a new array on every
// render re-applies the column definitions and resets sort and width.
// `fitRows` renders every row with no scroll of its own, so keep it to short lists.
export function DataGrid<TRow>({
	"aria-label": label,
	columns,
	rows,
	rowId,
	empty,
	fitRows = false,
	rowClasses,
	onRowOpen,
}: DataGridProps<TRow>) {
	const localeText = useGridLocaleText();
	const grid = useRef<AgGridReact<TRow>>(null);

	// The grid's api does not exist yet at the first effect, so onGridReady names it
	// at mount and this follows a later label.
	useEffect(() => {
		grid.current?.api?.setGridAriaProperty("label", label);
	}, [label]);

	const edition = gridEdition();
	const columnDefs = useMemo(
		() => columns.map((column) => toColDef(column, edition)),
		[columns, edition],
	);
	const getRowId = useCallback(
		({ data }: GetRowIdParams<TRow>) => rowId(data),
		[rowId],
	);
	// Not getRowClass: the grid never removes a class that callback stops returning.
	const rowClassRules = useMemo(
		() =>
			rowClasses === undefined
				? undefined
				: Object.fromEntries(
						Object.entries(rowClasses).map(([name, applies]) => [
							name,
							({ data }: RowClassParams<TRow>) =>
								data !== undefined && applies(data),
						]),
					),
		[rowClasses],
	);

	if (rows.length === 0 && empty !== undefined) {
		return <>{empty}</>;
	}

	return (
		<div
			data-grid=""
			className={
				fitRows
					? "overflow-hidden rounded-xl border border-border bg-card"
					: "min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-card"
			}
		>
			<AgGridReact<TRow>
				ref={grid}
				theme={gridTheme}
				columnDefs={columnDefs}
				defaultColDef={DEFAULT_COLUMN}
				rowData={rows}
				getRowId={getRowId}
				rowClassRules={rowClassRules}
				domLayout={fitRows ? "autoHeight" : "normal"}
				localeText={localeText}
				onGridReady={({ api }) => api.setGridAriaProperty("label", label)}
				rowClass={onRowOpen && "cursor-pointer"}
				onRowClicked={
					onRowOpen &&
					(({ data, event }: RowClickedEvent<TRow>) => {
						const target = event?.target;
						if (
							data !== undefined &&
							!(target instanceof Element && target.closest(OWN_CLICK))
						) {
							onRowOpen(data);
						}
					})
				}
				// The keyboard's row click: Enter on a cell follows its link or button,
				// or moves focus into its other control, before it opens the row.
				onCellKeyDown={({ data, event }: CellKeyDownEvent<TRow>) => {
					const target = event?.target;
					if (
						!(event instanceof KeyboardEvent) ||
						event.key !== "Enter" ||
						!(target instanceof Element) ||
						target.closest(OWN_CLICK)
					) {
						return;
					}
					const control = target.querySelector(OWN_CLICK);
					if (control instanceof HTMLElement) {
						if (control.matches("a, button")) {
							control.click();
						} else {
							control.focus();
						}
					} else if (data !== undefined) {
						onRowOpen?.(data);
					}
				}}
			/>
		</div>
	);
}
