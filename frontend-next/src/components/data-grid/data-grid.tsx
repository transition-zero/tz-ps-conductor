import type {
	CellKeyDownEvent,
	GetRowIdParams,
	GridApi,
	ProcessCellForExportParams,
	RowClassParams,
	RowClickedEvent,
	SelectionChangedEvent,
	SortChangedEvent,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import {
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
} from "react";
import {
	columnId,
	type DataGridColumn,
	type DataGridColumnOrGroup,
	leafColumns,
	toColDefs,
} from "@/components/data-grid/columns";
import { useGridLocaleText } from "@/components/data-grid/locale-text";
import { gridEdition } from "@/components/data-grid/register";
import {
	gridTheme,
	noRowsGridTheme,
	sheetGridTheme,
} from "@/components/data-grid/theme";
import { cn } from "@/lib/utils";

export interface DataGridHandle {
	deselectAll: () => void;
	focus: () => void;
	// The rows the grid shows, in its order; every column, hidden or not, with
	// `allColumns`.
	exportCsv: (options: { fileName: string; allColumns: boolean }) => void;
	// Each column back to its definition's width, as before a person dragged it.
	resetColumnWidths: () => void;
}

const ROW_SELECTION = {
	mode: "multiRow",
	selectAll: "currentPage",
	enableClickSelection: false,
} as const;

export interface DataGridSort {
	colId: string;
	direction: "asc" | "desc";
}

interface DataGridProps<TRow> {
	"aria-label": string;
	columns: DataGridColumnOrGroup<TRow>[];
	rows: TRow[];
	rowId: (row: TRow) => string;
	empty?: ReactNode;
	fitRows?: boolean;
	// False draws no border of its own, for a grid that fills a card.
	framed?: boolean;
	// `sheet` is the dense look of a spreadsheet, with column borders and group bands.
	look?: "list" | "sheet";
	// Shows only the rows whose cells' text holds it, ignoring case.
	quickFilter?: string;
	// How many rows the grid shows, after each filter or change of rows.
	onShownChange?: (count: number) => void;
	// Shows only the rows it keeps, as a filter does, so none kept reads as no match.
	rowFilter?: (row: TRow) => boolean;
	// Class name -> whether a row has it, checked again whenever the row changes.
	rowClasses?: Record<string, (row: TRow) => boolean>;
	// A click on a row, or Enter on one of its cells, other than on a control inside
	// it, opens the row.
	onRowOpen?: (row: TRow) => void;
	sort?: DataGridSort | null;
	sortOnClient?: boolean;
	onSortChange?: (sort: DataGridSort | null) => void;
	noRows?: ReactNode;
	onSelectionChange?: (rows: TRow[]) => void;
	// Scrolled to and focused when it is set or changes. A row a column filter hides
	// is shown first; until its row and column show, it waits.
	focusCell?: { rowId: string; colId: string };
	// Called once `focusCell` has been focused.
	onFocusCellUsed?: () => void;
	ref?: Ref<DataGridHandle>;
}

type FocusTarget = { rowId: string; colId: string };

// True once the cell is focused.
function focusOn<TRow>(api: GridApi<TRow>, target: FocusTarget): boolean {
	const node = api.getRowNode(target.rowId);
	if (node === undefined) return false;
	if (node.rowIndex == null) {
		if (api.isColumnFilterPresent()) api.setFilterModel(null);
		return false;
	}
	if (api.getColumn(target.colId)?.isVisible() !== true) return false;
	api.ensureNodeVisible(node);
	api.ensureColumnVisible(target.colId);
	api.setFocusedCell(node.rowIndex, target.colId);
	return true;
}

const DEFAULT_COLUMN = { sortable: true, resizable: true, minWidth: 100 };

// A click on one of these does its own thing, and does not open the row.
const OWN_CLICK =
	"a, button, input, select, textarea, label, [role=button], [role=checkbox], [role=switch], [role=menuitem], [col-id=ag-Grid-SelectionColumn]";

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
	framed = true,
	look = "list",
	quickFilter,
	onShownChange,
	rowFilter,
	rowClasses,
	onRowOpen,
	sort,
	sortOnClient = false,
	onSortChange,
	noRows,
	onSelectionChange,
	focusCell,
	onFocusCellUsed,
	ref,
}: DataGridProps<TRow>) {
	const localeText = useGridLocaleText();
	const grid = useRef<AgGridReact<TRow>>(null);
	useImperativeHandle(ref, () => ({
		deselectAll: () => grid.current?.api?.deselectAll(),
		focus: () => {
			const api = grid.current?.api;
			const [column] = api?.getAllDisplayedColumns() ?? [];
			const last = (api?.getDisplayedRowCount() ?? 0) - 1;
			if (!api || !column || last < 0) return;
			const at = api.getFocusedCell();
			api.setFocusedCell(
				Math.min(at?.rowIndex ?? 0, last),
				at?.column ?? column,
			);
		},
		exportCsv: ({ fileName, allColumns }) => {
			const api = grid.current?.api;
			if (api) exportCsv(api, leafColumns(columns), fileName, allColumns);
		},
		resetColumnWidths: () => {
			grid.current?.api?.applyColumnState({
				state: leafColumns(columns).flatMap((column) => {
					const width = column.initialWidth ?? column.width;
					return width === undefined
						? []
						: [{ colId: columnId(column), width }];
				}),
			});
		},
	}));

	// The grid's api does not exist yet at the first effect, so onGridReady names it
	// at mount and this follows a later label.
	useEffect(() => {
		grid.current?.api?.setGridAriaProperty("label", label);
	}, [label]);

	const pendingFocus = useRef<FocusTarget>(undefined);
	const focusUsed = useRef(onFocusCellUsed);
	focusUsed.current = onFocusCellUsed;
	const tryFocus = useCallback((api: GridApi<TRow> | undefined) => {
		const target = pendingFocus.current;
		if (api === undefined || target === undefined || !focusOn(api, target))
			return;
		pendingFocus.current = undefined;
		focusUsed.current?.();
	}, []);
	useEffect(() => {
		pendingFocus.current = focusCell;
		tryFocus(grid.current?.api);
	}, [focusCell, tryFocus]);

	// The grid asks for the row filter again only when told the filters changed.
	const appliedFilter = useRef(rowFilter);
	useEffect(() => {
		if (appliedFilter.current === rowFilter) return;
		appliedFilter.current = rowFilter;
		grid.current?.api?.onFilterChanged();
	}, [rowFilter]);

	const edition = gridEdition();
	const controlled = sort !== undefined;
	const sortColId = sort?.colId;
	const sortDirection = sort?.direction;
	const columnDefs = useMemo(
		() =>
			toColDefs(columns, edition, (def) => {
				return controlled
					? {
							...def,
							sort:
								sortColId !== undefined &&
								(def.colId ?? def.field) === sortColId
									? sortDirection
									: null,
							...(sortOnClient ? {} : { comparator: () => 0 }),
						}
					: def;
			}),
		[columns, edition, controlled, sortOnClient, sortColId, sortDirection],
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
			className={cn(
				"overflow-hidden bg-card",
				!fitRows && "min-h-0 flex-1",
				framed && "rounded-xl border border-border",
			)}
		>
			<AgGridReact<TRow>
				ref={grid}
				theme={
					look === "sheet"
						? sheetGridTheme
						: rows.length === 0 && noRows !== undefined
							? noRowsGridTheme
							: gridTheme
				}
				groupHeaderHeight={look === "sheet" ? 40 : undefined}
				suppressMovableColumns={look === "sheet"}
				quickFilterText={quickFilter}
				isExternalFilterPresent={rowFilter && (() => true)}
				doesExternalFilterPass={
					rowFilter && (({ data }) => data !== undefined && rowFilter(data))
				}
				onModelUpdated={({ api }) => {
					onShownChange?.(api.getDisplayedRowCount());
					tryFocus(api);
				}}
				onDisplayedColumnsChanged={({ api }) => tryFocus(api)}
				columnDefs={columnDefs}
				defaultColDef={DEFAULT_COLUMN}
				stopEditingWhenCellsLoseFocus
				rowData={rows}
				getRowId={getRowId}
				rowClassRules={rowClassRules}
				domLayout={fitRows ? "autoHeight" : "normal"}
				localeText={localeText}
				noRowsOverlayComponent={noRows === undefined ? undefined : NoRows}
				noRowsOverlayComponentParams={{ children: noRows }}
				onGridReady={({ api }) => api.setGridAriaProperty("label", label)}
				onFirstDataRendered={({ api }) => tryFocus(api)}
				rowSelection={onSelectionChange && ROW_SELECTION}
				onRowDataUpdated={onSelectionChange && (({ api }) => api.deselectAll())}
				onSelectionChanged={
					onSelectionChange &&
					(({ api }: SelectionChangedEvent<TRow>) =>
						onSelectionChange(api.getSelectedRows()))
				}
				onSortChanged={
					controlled || onSelectionChange
						? ({ api, columns: changed, source }: SortChangedEvent<TRow>) => {
								if (onSelectionChange) api.deselectAll();
								if (!controlled || source !== "uiColumnSorted") return;
								const sorted = changed?.find((column) => column.getSort());
								const direction = sorted?.getSort();
								onSortChange?.(
									sorted && (direction === "asc" || direction === "desc")
										? { colId: sorted.getColId(), direction }
										: null,
								);
								api.applyColumnState({
									state: sortColId
										? [{ colId: sortColId, sort: sortDirection }]
										: [],
									defaultState: { sort: null },
								});
							}
						: undefined
				}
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

function NoRows({ children }: { children: ReactNode }) {
	return children;
}

// A spreadsheet runs a cell that opens with one of these as a formula, so such text
// gets a leading `'`, as `unguardFormula` in src/lib reads back.
const FORMULA_START = /^'*[=+\-@\t\r\n]/;

const guardFormula = (text: string) =>
	FORMULA_START.test(text) ? `'${text}` : text;

function exportCell<TRow>(
	{ value, node }: ProcessCellForExportParams<TRow>,
	own: DataGridColumn<TRow> | undefined,
) {
	const exported =
		own?.exportValue === undefined
			? value
			: node?.data === undefined
				? null
				: own.exportValue(node.data);
	if (exported === null || exported === undefined) return "";
	return typeof exported === "string"
		? guardFormula(exported)
		: String(exported);
}

function exportCsv<TRow>(
	api: GridApi<TRow>,
	columns: DataGridColumn<TRow>[],
	fileName: string,
	allColumns: boolean,
) {
	const byId = new Map(columns.map((column) => [columnId(column), column]));
	api.exportDataAsCsv({
		fileName: `${fileName}.csv`,
		allColumns,
		skipColumnGroupHeaders: true,
		processCellCallback: (params) =>
			exportCell(params, byId.get(params.column.getColId())),
	});
}
