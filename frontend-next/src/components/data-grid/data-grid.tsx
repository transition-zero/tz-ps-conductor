import type {
	CellKeyDownEvent,
	GetRowIdParams,
	GridApi,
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
import { type DataGridColumn, toColDef } from "@/components/data-grid/columns";
import { useGridLocaleText } from "@/components/data-grid/locale-text";
import { gridEdition } from "@/components/data-grid/register";
import { gridTheme, noRowsGridTheme } from "@/components/data-grid/theme";
import { cn } from "@/lib/utils";

export interface DataGridHandle {
	deselectAll: () => void;
	focus: () => void;
	scrollToRow: (id: string) => boolean;
	selectRow: (id: string | null) => void;
}

const ROW_SELECTION = {
	mode: "multiRow",
	selectAll: "currentPage",
	enableClickSelection: false,
} as const;

const ONE_ROW = {
	mode: "singleRow",
	checkboxes: false,
	enableClickSelection: false,
} as const;

export interface DataGridSort {
	colId: string;
	direction: "asc" | "desc";
}

export const toGridSort = (sort: string | undefined): DataGridSort | null =>
	sort
		? sort.startsWith("-")
			? { colId: sort.slice(1), direction: "desc" }
			: { colId: sort, direction: "asc" }
		: null;

export const fromGridSort = <T extends string>(
	sort: DataGridSort | null,
	allowed: readonly T[],
): T | undefined =>
	allowed.find(
		(value) =>
			sort && value === `${sort.direction === "desc" ? "-" : ""}${sort.colId}`,
	);

interface DataGridProps<TRow> {
	"aria-label": string;
	className?: string;
	compact?: boolean;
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
	sort?: DataGridSort | null;
	sortOnClient?: boolean;
	onSortChange?: (sort: DataGridSort | null) => void;
	noRows?: ReactNode;
	onSelectionChange?: (rows: TRow[]) => void;
	selectOnArrival?: string | null;
	scrollTo?: string | null;
	onScrolledTo?: () => void;
	ref?: Ref<DataGridHandle>;
}

const COMPACT = { row: 34, header: 36 };

function show<TRow>(api: GridApi<TRow>, id: string) {
	const node = api.getRowNode(id);
	if (node) api.ensureNodeVisible(node);
	return node?.displayed === true;
}

function choose<TRow>(api: GridApi<TRow>, id: string | null) {
	const node = id === null ? undefined : api.getRowNode(id);
	if (node) node.setSelected(true, true);
	else api.deselectAll();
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
	className,
	compact = false,
	columns,
	rows,
	rowId,
	empty,
	fitRows = false,
	rowClasses,
	onRowOpen,
	sort,
	sortOnClient = false,
	onSortChange,
	noRows,
	onSelectionChange,
	selectOnArrival,
	scrollTo,
	onScrolledTo,
	ref,
}: DataGridProps<TRow>) {
	const localeText = useGridLocaleText();
	const grid = useRef<AgGridReact<TRow>>(null);
	const arrived = (api: GridApi<TRow>) => {
		if (selectOnArrival !== undefined) choose(api, selectOnArrival);
		if (scrollTo === undefined || scrollTo === null) return;
		setTimeout(() => {
			if (!api.isDestroyed() && show(api, scrollTo)) onScrolledTo?.();
		});
	};
	useImperativeHandle(
		ref,
		() => ({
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
			scrollToRow: (id) => {
				const api = grid.current?.api;
				return api ? show(api, id) : false;
			},
			selectRow: (id) => {
				const api = grid.current?.api;
				if (api) choose(api, id);
			},
		}),
		[],
	);

	// The grid's api does not exist yet at the first effect, so onGridReady names it
	// at mount and this follows a later label.
	useEffect(() => {
		grid.current?.api?.setGridAriaProperty("label", label);
	}, [label]);

	const edition = gridEdition();
	const controlled = sort !== undefined;
	const sortColId = sort?.colId;
	const sortDirection = sort?.direction;
	const columnDefs = useMemo(
		() =>
			columns.map((column) => {
				const def = toColDef(column, edition);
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
				"overflow-hidden rounded-xl border border-border bg-card",
				!fitRows && "min-h-0 flex-1",
				className,
			)}
		>
			<AgGridReact<TRow>
				ref={grid}
				theme={
					rows.length === 0 && noRows !== undefined
						? noRowsGridTheme
						: gridTheme
				}
				columnDefs={columnDefs}
				defaultColDef={DEFAULT_COLUMN}
				rowData={rows}
				rowHeight={compact ? COMPACT.row : undefined}
				headerHeight={compact ? COMPACT.header : undefined}
				getRowId={getRowId}
				rowClassRules={rowClassRules}
				domLayout={fitRows ? "autoHeight" : "normal"}
				localeText={localeText}
				noRowsOverlayComponent={noRows === undefined ? undefined : NoRows}
				noRowsOverlayComponentParams={{ children: noRows }}
				onGridReady={({ api }) => api.setGridAriaProperty("label", label)}
				rowSelection={
					onSelectionChange
						? ROW_SELECTION
						: selectOnArrival === undefined
							? undefined
							: ONE_ROW
				}
				onFirstDataRendered={({ api }) => arrived(api)}
				onRowDataUpdated={({ api }) => {
					if (onSelectionChange) api.deselectAll();
					arrived(api);
				}}
				onGridPreDestroyed={onSelectionChange && (() => onSelectionChange([]))}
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
				onCellKeyDown={({ api, data, event }: CellKeyDownEvent<TRow>) => {
					const target = event?.target;
					if (
						onSelectionChange &&
						event instanceof KeyboardEvent &&
						event.key === "Escape"
					) {
						api.deselectAll();
						return;
					}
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
