import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	CellKeyDownEvent,
	GetRowIdParams,
	GridApi,
	IRowNode,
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
	useId,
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
	withColumnIds,
} from "@/components/data-grid/columns";
import { guardFormula } from "@/components/data-grid/formula-guard";
import { useGridLocaleText } from "@/components/data-grid/locale-text";
import {
	type PastedCell,
	type PasteTarget,
	pastedCells,
} from "@/components/data-grid/paste";
import {
	type DataGridMenuItem,
	RangeMenu,
} from "@/components/data-grid/range-menu";
import { gridEdition } from "@/components/data-grid/register";
import {
	gridTheme,
	noRowsGridTheme,
	RANGE_HEAD_STYLE,
	sheetGridTheme,
} from "@/components/data-grid/theme";
import {
	type CellRange,
	inCell,
	typingIn,
	useCellRange,
} from "@/components/data-grid/use-cell-range";
import { cn } from "@/lib/utils";
import { toast } from "@/ui/toast";

export interface DataGridHandle {
	deselectAll: () => void;
	// Closes an open cell editor, which keeps what it held out of the row.
	cancelEdit: () => void;
	focus: () => void;
	scrollToRow: (id: string) => boolean;
	selectRow: (id: string | null) => void;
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

export interface DataGridProps<TRow> {
	"aria-label": string;
	className?: string;
	compact?: boolean;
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
	// How many rows the grid shows, and whether any filter is set, after each filter or
	// change of rows.
	onShownChange?: (count: number, filtered: boolean) => void;
	// Opens each column at its content's width, and Reset column widths fits them again.
	fitContent?: boolean;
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
	// Lets a person select a rectangle of cells, by drag, Shift+click, Shift+Arrow or
	// Ctrl/Cmd+A, and copy it. Columns that are not navigable, or hold no value, are
	// never in it. Escape, a sort, a filter and hiding a corner's column clear it.
	cellRange?: boolean;
	// Delete or Backspace on the range, or on the focused cell when there is none.
	onCellRangeClear?: (range: CellRange) => void;
	// Ctrl/Cmd+D on a range of two or more rows. The grid then keeps the key from the
	// browser, whose own use of it is to bookmark the page.
	onCellRangeFillDown?: (range: CellRange) => void;
	// Space on a range of two or more cells. Answers whether it took the key; if not,
	// Space goes on to the focused cell as usual.
	onCellRangeSpace?: (range: CellRange) => boolean;
	// The cells of a paste, by Ctrl/Cmd+V or the menu, laid out from the range's
	// top-left or the focused cell, and how many fell past the grid's edge.
	// Returns the cells it took, which the grid then selects, and whether any value
	// changed, which is when a model update follows.
	onPaste?: (
		cells: PastedCell[],
		dropped: number,
	) =>
		| {
				cells: readonly { rowId: string; colId: string }[];
				wrote: boolean;
		  }
		| undefined;
	// The page's groups of items in the range's right-click menu, after the grid's own.
	menuItems?: (range: CellRange) => DataGridMenuItem[][];
	onFocusCellUsed?: () => void;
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

// AG Grid's own width for a column that sets none, which Reset column widths restores.
const DEFAULT_WIDTH = 200;

type FocusTarget = { rowId: string; colId: string };

function focusOn<TRow>(
	api: GridApi<TRow>,
	target: FocusTarget,
): "focused" | "waiting" | "absent" {
	const node = api.getRowNode(target.rowId);
	if (node === undefined) return "absent";
	if (node.rowIndex == null) {
		if (api.isColumnFilterPresent()) api.setFilterModel(null);
		return "waiting";
	}
	if (api.getColumn(target.colId)?.isVisible() !== true) return "waiting";
	api.ensureNodeVisible(node);
	api.ensureColumnVisible(target.colId);
	api.setFocusedCell(node.rowIndex, target.colId);
	return "focused";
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
	framed = true,
	look = "list",
	quickFilter,
	onShownChange,
	fitContent = false,
	rowFilter,
	rowClasses,
	onRowOpen,
	sort,
	sortOnClient = false,
	onSortChange,
	noRows,
	onSelectionChange,
	focusCell,
	cellRange = false,
	onCellRangeClear,
	onCellRangeFillDown,
	onCellRangeSpace,
	onPaste,
	menuItems,
	onFocusCellUsed,
	selectOnArrival,
	scrollTo,
	onScrolledTo,
	ref,
}: DataGridProps<TRow>) {
	const { t } = useLingui();
	const localeText = useGridLocaleText();
	const scope = useId();
	const identified = useMemo(() => withColumnIds(columns), [columns]);
	const grid = useRef<AgGridReact<TRow>>(null);
	const gridApi = useCallback(() => grid.current?.api, []);
	const range = useCellRange({
		api: gridApi,
		enabled: cellRange,
		columns: leafColumns(identified),
		onCopied: (cells, copied) =>
			toast.add(
				copied
					? {
							title: plural(cells, {
								one: "Copied # cell",
								other: "Copied # cells",
							}),
						}
					: { title: t`Could not copy the cells.`, type: "error" },
			),
		onClear: onCellRangeClear,
		onFillDown: onCellRangeFillDown,
		onSpace: onCellRangeSpace,
	});
	// A menu Paste takes its target when the menu opens and lays out its cells once
	// the clipboard is read, by when a sort, filter or hidden column may have moved them.
	const paste =
		onPaste &&
		((text: string, target: PasteTarget) => {
			const { cells, dropped } = pastedCells(text, target);
			if (cells.length === 0) return;
			if (!range.shows(target, cells)) {
				toast.add({
					title: t`The cells shown changed before the clipboard was read. Paste again.`,
					type: "warning",
				});
				return;
			}
			const written = onPaste(cells, dropped);
			if (written !== undefined) range.select(written.cells, written.wrote);
		});
	const editorContext = useMemo(
		() => ({ selected: range.selected }),
		[range.selected],
	);
	const defaultColumn = useMemo(
		() =>
			range.cellClassRules === undefined
				? DEFAULT_COLUMN
				: { ...DEFAULT_COLUMN, cellClassRules: range.cellClassRules },
		[range.cellClassRules],
	);
	const arrived = (api: GridApi<TRow>) => {
		if (selectOnArrival !== undefined) choose(api, selectOnArrival);
		if (scrollTo === undefined || scrollTo === null) return;
		setTimeout(() => {
			if (!api.isDestroyed() && show(api, scrollTo)) onScrolledTo?.();
		});
	};
	// Fitting measures only the columns shown, so one hidden at the time is fitted
	// when it is next shown.
	const unfitted = useRef(new Set<string>());
	const fitColumns = (api: GridApi<TRow>) => {
		api.autoSizeAllColumns();
		unfitted.current = new Set(
			(api.getColumns() ?? [])
				.filter((column) => !column.isVisible())
				.map((column) => column.getColId()),
		);
	};
	const fitShown = ({ api }: { api: GridApi<TRow> }) => {
		const shown = [...unfitted.current].filter((id) =>
			api.getColumn(id)?.isVisible(),
		);
		if (shown.length === 0) return;
		for (const id of shown) unfitted.current.delete(id);
		api.autoSizeColumns(shown);
	};
	useImperativeHandle(ref, () => ({
		deselectAll: () => grid.current?.api?.deselectAll(),
		cancelEdit: () => grid.current?.api?.stopEditing(true),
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
		exportCsv: ({ fileName, allColumns }) => {
			const api = grid.current?.api;
			if (api) exportCsv(api, leafColumns(identified), fileName, allColumns);
		},
		resetColumnWidths: () => {
			if (fitContent) {
				const api = grid.current?.api;
				if (api) fitColumns(api);
				return;
			}
			grid.current?.api?.applyColumnState({
				state: leafColumns(identified).map((column) => ({
					colId: columnId(column),
					width: column.initialWidth ?? column.width ?? DEFAULT_WIDTH,
				})),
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
	// A row the grid does not hold, once it has its rows, is not waited for: a later row
	// of that name would otherwise take the focus.
	const rowsRead = useRef(false);
	const tryFocus = useCallback((api: GridApi<TRow> | undefined) => {
		const target = pendingFocus.current;
		if (api === undefined || target === undefined) return;
		const outcome = focusOn(api, target);
		if (outcome === "waiting" || (outcome === "absent" && !rowsRead.current))
			return;
		pendingFocus.current = undefined;
		focusUsed.current?.();
	}, []);
	useEffect(() => {
		pendingFocus.current = focusCell;
		tryFocus(grid.current?.api);
	}, [focusCell, tryFocus]);

	// New callbacks on every render would have the grid read the filter afresh each time.
	const externalFilter = useMemo(
		() =>
			rowFilter && {
				present: () => true,
				passes: ({ data }: IRowNode<TRow>) =>
					data !== undefined && rowFilter(data),
			},
		[rowFilter],
	);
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
			toColDefs(identified, edition, (def) => {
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
		[identified, edition, controlled, sortOnClient, sortColId, sortDirection],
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

	const area = (
		<div
			data-grid=""
			data-grid-scope={scope}
			ref={range.attach}
			onPaste={
				paste &&
				((event) => {
					const target = range.pasteTarget();
					if (
						target === undefined ||
						!inCell(event.target) ||
						typingIn(event.target) ||
						range.editing()
					) {
						return;
					}
					event.preventDefault();
					paste(event.clipboardData.getData("text/plain"), target);
				})
			}
			className={cn(
				"overflow-hidden bg-card",
				!fitRows && "min-h-0 flex-1",
				framed && "rounded-xl border border-border",
				className,
			)}
		>
			{range.heads.length > 0 && (
				<style>
					{`${range.heads
						.map(
							(colId) =>
								`[data-grid-scope="${quoted(scope)}"] .ag-header-cell[col-id="${quoted(colId)}"]`,
						)
						.join(", ")} { ${RANGE_HEAD_STYLE} }`}
				</style>
			)}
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
				// Only a rendered header can be measured to fit its column.
				suppressColumnVirtualisation={fitContent ? true : undefined}
				// Not autoSizeStrategy: it hides the body until it has sized the columns, and a
				// grid that renders no header in time is left hidden.
				onFirstDataRendered={({ api }) => {
					if (fitContent) fitColumns(api);
					rowsRead.current = true;
					tryFocus(api);
				}}
				quickFilterText={quickFilter}
				isExternalFilterPresent={externalFilter?.present}
				doesExternalFilterPass={externalFilter?.passes}
				onModelUpdated={({ api }) => {
					range.shownChanged();
					onShownChange?.(api.getDisplayedRowCount(), api.isAnyFilterPresent());
					rowsRead.current = true;
					tryFocus(api);
				}}
				onFilterChanged={range.clear}
				onCellFocused={range.focusMoved}
				onDisplayedColumnsChanged={({ api }) => {
					range.shownChanged();
					if (fitContent) fitShown({ api });
					tryFocus(api);
				}}
				columnDefs={columnDefs}
				context={editorContext}
				defaultColDef={defaultColumn}
				stopEditingWhenCellsLoseFocus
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
					controlled || onSelectionChange || cellRange
						? ({ api, columns: changed, source }: SortChangedEvent<TRow>) => {
								range.clear();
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
				// or moves focus into its other control, before it opens the row. A
				// control taken out of the tab order is not the cell's to press.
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
					// The keyboard's right-click opens a menu a cell holds.
					if (
						event instanceof KeyboardEvent &&
						target instanceof HTMLElement &&
						(event.key === "ContextMenu" ||
							(event.key === "F10" && event.shiftKey))
					) {
						const menu = target.querySelector("[aria-haspopup=menu]");
						if (menu instanceof HTMLElement) {
							event.preventDefault();
							menu.click();
						}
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
					const control = [...target.querySelectorAll(OWN_CLICK)].find(
						(each) => each.getAttribute("tabindex") !== "-1",
					);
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

	return cellRange ? (
		<RangeMenu
			area={area}
			current={range.current}
			press={range.press}
			pasteTarget={range.pasteTarget}
			onCopy={() => range.copy(false)}
			onPaste={paste}
			onClear={onCellRangeClear}
			onFillDown={onCellRangeFillDown}
			groups={menuItems}
		/>
	) : (
		area
	);
}

// Inside a quoted CSS attribute value.
const quoted = (text: string) => text.replace(/["\\]/g, "\\$&");

function NoRows({ children }: { children: ReactNode }) {
	return children;
}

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
