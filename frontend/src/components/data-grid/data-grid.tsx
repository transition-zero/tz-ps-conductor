import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	CellClassParams,
	CellKeyDownEvent,
	ColDef,
	Column,
	GetRowIdParams,
	GridApi,
	IOverlayParams,
	IRowNode,
	OverlayType,
	ProcessCellForExportParams,
	RowClassParams,
	RowClickedEvent,
	SelectionChangedEvent,
	SortChangedEvent,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import {
	createContext,
	type ReactNode,
	type Ref,
	use,
	useCallback,
	useContext,
	useDeferredValue,
	useEffect,
	useId,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	cellControl,
	isOpeningClick,
	OWN_CLICK,
} from "@/components/data-grid/cell-control";
import {
	colIdOf,
	onCellItself,
	TICKED_CELL_CLASS,
} from "@/components/data-grid/cell-range";
import {
	columnId,
	type DataGridColumn,
	type DataGridColumnOrGroup,
	leafColumns,
	toColDefs,
	withColumnIds,
} from "@/components/data-grid/columns";
import { focusEditedCell } from "@/components/data-grid/editor";
import { guardFormula } from "@/components/data-grid/formula-guard";
import { useGridLocaleText } from "@/components/data-grid/locale-text";
import {
	type PastedCell,
	type PasteTarget,
	pastedCells,
} from "@/components/data-grid/paste";
import {
	type DataGridMenuItem,
	type DataGridOwnMenuItems,
	RangeMenu,
} from "@/components/data-grid/range-menu";
import { gridEdition } from "@/components/data-grid/register";
import {
	gridTheme,
	HEADER_END_ON_HOVER_CLASS,
	noRowsGridTheme,
	RANGE_HEAD_STYLE,
	sheetGridTheme,
} from "@/components/data-grid/theme";
import {
	type CellRange,
	inCell,
	takesRange,
	typingIn,
	useCellRange,
} from "@/components/data-grid/use-cell-range";
import { PopupContainer } from "@/components/popup-container";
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
	exportCsv: (options: {
		fileName: string;
		allColumns: boolean;
		onlySelected?: boolean;
	}) => void;
	// Each column back to its definition's width, as before a person dragged it.
	resetColumnWidths: () => void;
	isShown: (rowId: string) => boolean;
	hasShownRows: () => boolean;
}

const ROW_SELECTION = {
	mode: "multiRow",
	selectAll: "currentPage",
	enableClickSelection: false,
} as const;

export const SHEET_SELECTION_COLUMN = {
	pinned: "left",
	width: 44,
	minWidth: 44,
	resizable: false,
	suppressSizeToFit: true,
	lockPinned: true,
	suppressSpanHeaderHeight: true,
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

export type DataGridUsage =
	| { event: "sorted"; direction: "asc" | "desc" | "none" }
	| {
			event: "filtered";
			kind: "search" | "values" | "number";
			// The quick filter, if set, and the grid's own column filters.
			filters: number;
			shown: number;
			cleared: boolean;
	  }
	| { event: "resized" }
	| { event: "moved" };

export interface DataGridProps<TRow> {
	"aria-label": string;
	className?: string;
	compact?: boolean;
	columns: DataGridColumnOrGroup<TRow>[];
	rows: TRow[];
	rowId: (row: TRow) => string;
	empty?: ReactNode;
	fitRows?: boolean;
	// Shrinks to its rows, up to the space it has, rather than filling it, as a `foot`
	// or pinned rows make it do.
	shrinkToRows?: boolean;
	// Each header's `headerEnd` takes no room and shows only while the header is
	// hovered, holds focus or has the end's popup open.
	headerEndOnHover?: boolean;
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
	// Stretches the columns to fill the grid's width, never narrower than their own width.
	fillWidth?: boolean;
	// Shows only the rows it keeps, as a filter does, so none kept reads as no match. A
	// row whose cell is being edited stays, whatever filter leaves it out, until its
	// editor closes. `null` keeps every row, for a grid that filters only some of the
	// time: a grid mounted without either ends an open edit when a row filter first comes
	// or the last one goes.
	rowFilter?: ((row: TRow) => boolean) | null;
	// The ids of the rows the quick filter keeps, whatever the other filters leave out, after
	// each filter or change of rows; undefined while it is empty.
	onQuickFiltered?: (rowIds: ReadonlySet<string> | undefined) => void;
	// The column filters, by column id. Set, they replace those the grid holds.
	filters?: DataGridFilters | null;
	// The column filters as a whole, each time a person sets or clears one.
	onFiltersChange?: (filters: DataGridFilters) => void;
	// Class name -> whether a row has it, checked again whenever the row changes.
	rowClasses?: Record<string, (row: TRow) => boolean>;
	// A row shown but left out of `onShownChange`'s count and out of every export.
	uncounted?: (row: TRow) => boolean;
	// A click on a row, or Enter on one of its cells, other than on a control inside
	// it, opens the row.
	onRowOpen?: (row: TRow) => void;
	sort?: DataGridSort | null;
	sortOnClient?: boolean;
	// Held under the other rows whatever the sort or filter, as a total is, and left out
	// of the count. The grid shrinks to its rows and these, up to the space it has, so
	// they follow the last row, and stay in view while the rows scroll.
	pinnedBottomRows?: TRow[];
	// Every column's id in its new order, once a header has been dragged to a new place.
	// Columns move only with it.
	onColumnOrderChange?: (colIds: string[]) => void;
	onSortChange?: (sort: DataGridSort | null) => void;
	// Each sort, filter, column drag and column resize a person makes. A filter is told
	// once the rows it leaves show, and each change of the quick filter is a filter.
	onUsage?: (usage: DataGridUsage) => void;
	// Null says nothing when there are no rows, in place of the grid's own message.
	noRows?: ReactNode;
	// Shown when filters leave none of the rows, in place of the grid's own message.
	noMatch?: ReactNode;
	// Drawn under the last row: the grid shrinks to its rows, up to the space it has,
	// so the foot follows them rather than the bottom of the space, and with no rows and
	// no `noRows`, the header. A `fitRows` grid already ends at its last row.
	foot?: ReactNode;
	// Something floating over the grid, such as a selection bar: while the rows reach
	// under it, the grid gets scroll room enough to scroll the last row clear of it.
	clearOf?: HTMLElement | null;
	onSelectionChange?: (rows: TRow[]) => void;
	// A row that details the one above it, such as one of its cells: it has no tick box,
	// ticking every row passes it by, and a paste, fill or clear writes past it. Pass a
	// module constant or a memoised function.
	detailRow?: (row: TRow) => boolean;
	// The ticked rows the grid shows, after each tick, filter or change of rows.
	onShownSelectionChange?: (rows: TRow[]) => void;
	// The ids of the ticked rows, held by the page. New rows and a sort then keep their
	// ticks rather than clear them.
	selected?: readonly string[];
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
	// The range, or else the focused cell, each time that changes; undefined once
	// neither is held, or after Escape until the focus or the range moves.
	onCellRangeChange?: (range: CellRange | undefined) => void;
	// The cells of a paste, by Ctrl/Cmd+V or the menu, laid out from the range's
	// top-left or the focused cell, and how many fell past the grid's edge.
	// Returns the cells it took, which the grid then selects, and whether any value
	// changed, which is when a model update follows. A write still in flight answers
	// with a promise, which may name the cells the write kept in place of `cells`; the
	// grid selects once it settles, unless the range or focus has moved on.
	onPaste?: (
		cells: PastedCell[],
		dropped: number,
	) =>
		| {
				cells: readonly { rowId: string; colId: string }[];
				wrote:
					| boolean
					| Promise<boolean | readonly { rowId: string; colId: string }[]>;
		  }
		| undefined;
	// A paste on one cell, by key or menu, with no block selected, that the page takes
	// whole; true where it took it, so the grid lays out no cells.
	takePaste?: (text: string) => boolean;
	// The page's groups of items in the range's right-click menu, after the grid's own.
	menuItems?: (range: CellRange) => DataGridMenuItem[][];
	// The range's whole right-click menu, in place of the grid's own items and
	// `menuItems`; `range` is what a write reaches of the range.
	menu?: (
		own: DataGridOwnMenuItems,
		range: CellRange | undefined,
	) => DataGridMenuItem[][];
	onFocusCellUsed?: () => void;
	// The grid holds `focusCell`'s row but does not show it. The grid clears its own column
	// filters; the page clears what else hides the row. It may be told more than once.
	onFocusCellHidden?: (rowId: string) => void;
	selectOnArrival?: string | null;
	scrollTo?: string | null;
	onScrolledTo?: () => void;
	ref?: Ref<DataGridHandle>;
}

const COMPACT = { row: 34, header: 36 };

// Stable, so the grid does not see a new list each render.
const NO_ROWS_OVERLAY: OverlayType[] = ["noRows"];
const NO_OVERLAYS: OverlayType[] = [];

// The body a grid with a foot keeps for its no-rows overlay, as `noRowsGridTheme` does.
const EMPTY_BODY = 240;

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

// Pixels between the last row and what floats over the grid once scrolled clear. It
// covers the 8px a selection bar is still sliding in when it is first measured.
const CLEAR_GAP = 16;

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

const MAX_DEFAULT_WIDTH_SHARE = 0.85;

const DEFAULT_COLUMN = { sortable: true, resizable: true, minWidth: 100 };

/**
 * A column's filter in the grid's own model: `filterType` names the filter, `type` its
 * option, and `filter` and `filterTo` what was entered.
 */
export interface DataGridColumnFilter {
	filterType?: string;
	type?: string | null;
	filter?: string | number | null;
	filterTo?: string | number | null;
}

export type DataGridFilters = Record<string, DataGridColumnFilter>;

// Undefined leaves the grid's own filters alone.
function applyFilters<TRow>(
	api: GridApi<TRow>,
	filters: DataGridFilters | null | undefined,
) {
	if (filters === undefined) return;
	if (JSON.stringify(api.getFilterModel()) === JSON.stringify(filters ?? {}))
		return;
	api.setFilterModel(filters);
}

// How long a tap's click may follow its release.
const TAP_CLICK_MS = 500;

function rowOf(target: EventTarget | null) {
	return target instanceof Element
		? (target.closest(".ag-row[row-id]")?.getAttribute("row-id") ?? null)
		: null;
}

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
	shrinkToRows = false,
	headerEndOnHover = false,
	framed = true,
	look = "list",
	quickFilter,
	onShownChange,
	fitContent = false,
	fillWidth = false,
	rowFilter,
	onQuickFiltered,
	filters,
	onFiltersChange,
	rowClasses,
	uncounted,
	onRowOpen,
	sort,
	sortOnClient = false,
	onSortChange,
	pinnedBottomRows,
	onColumnOrderChange,
	onUsage,
	noRows,
	noMatch,
	foot,
	clearOf,
	onSelectionChange,
	detailRow,
	onShownSelectionChange,
	selected,
	focusCell,
	cellRange = false,
	onCellRangeClear,
	onCellRangeFillDown,
	onCellRangeSpace,
	onCellRangeChange,
	onPaste,
	takePaste,
	menuItems,
	menu,
	onFocusCellUsed,
	onFocusCellHidden,
	selectOnArrival,
	scrollTo,
	onScrolledTo,
	ref,
}: DataGridProps<TRow>) {
	const { t } = useLingui();
	const localeText = useGridLocaleText();
	const scope = useId();
	const identified = useMemo(() => withColumnIds(columns), [columns]);
	const leafOf = (colId: string) =>
		leafColumns(identified).find((column) => columnId(column) === colId);
	const openerOf = (colId: string) => leafOf(colId)?.onOpen;
	const grid = useRef<AgGridReact<TRow>>(null);
	const gridApi = useCallback(() => grid.current?.api, []);
	const range = useCellRange({
		api: gridApi,
		enabled: cellRange,
		columns: leafColumns(identified),
		detailRow,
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
		onChange: onCellRangeChange,
	});
	// Read when the clipboard answers, so a menu Paste offers the page as it then stands.
	const latestTakePaste = useRef(takePaste);
	useLayoutEffect(() => {
		latestTakePaste.current = takePaste;
	});
	// Counts the pastes, so one whose write settles after a later paste's selects nothing.
	const pastes = useRef(0);
	// A menu Paste takes its target when the menu opens and lays out its cells once
	// the clipboard is read, by when a sort, filter or hidden column may have moved them.
	const paste =
		onPaste &&
		((text: string, target: PasteTarget) => {
			const block =
				(target.range?.rowIds.length ?? 0) *
					(target.range?.colIds.length ?? 0) >
				1;
			if (!block && latestTakePaste.current?.(text) === true) return;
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
			if (written === undefined) return;
			const pasted = ++pastes.current;
			const { wrote } = written;
			if (typeof wrote === "boolean") {
				range.select(written.cells, wrote);
				return;
			}
			const before = JSON.stringify(range.current());
			void wrote.then((landed) => {
				if (
					pasted !== pastes.current ||
					JSON.stringify(range.current()) !== before ||
					root.current?.contains(document.activeElement) !== true
				)
					return;
				if (typeof landed === "boolean") range.select(written.cells, landed);
				else range.select(landed, landed.length > 0);
			});
		});
	const editorContext = useMemo(
		() => ({ selected: range.selected }),
		[range.selected],
	);
	const ticking = onSelectionChange !== undefined;
	const rowSelection = useMemo(
		() =>
			detailRow === undefined
				? ROW_SELECTION
				: {
						...ROW_SELECTION,
						isRowSelectable: ({ data }: IRowNode<TRow>) =>
							data !== undefined && !detailRow(data),
						hideDisabledCheckboxes: true,
					},
		[detailRow],
	);
	const tickOnlyInCell = ticking && (cellRange || look === "sheet");
	const defaultColumn = useMemo(
		() =>
			range.cellClassRules === undefined && !ticking
				? DEFAULT_COLUMN
				: {
						...DEFAULT_COLUMN,
						cellClassRules: {
							...range.cellClassRules,
							...(tickOnlyInCell && {
								[TICKED_CELL_CLASS]: ({ node, column, api }: CellClassParams) =>
									node.isSelected() === true && column === leadingColumn(api),
							}),
						},
					},
		[range.cellClassRules, ticking, tickOnlyInCell],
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
	// Applies to the grid's default widths only, never to a width a person dragged to.
	const capWidths = (api: GridApi<TRow>, columns = api.getColumns() ?? []) => {
		const cap = Math.floor(window.innerWidth * MAX_DEFAULT_WIDTH_SHARE);
		const wide = columns.filter((column) => column.getActualWidth() > cap);
		if (wide.length > 0)
			api.setColumnWidths(
				// One width outside its column's bounds makes AG Grid apply none of them.
				wide.map((column) => ({
					key: column.getColId(),
					newWidth: Math.max(cap, column.getMinWidth()),
				})),
			);
	};
	// Each column's width before filling: as fitted, or as a person last dragged it.
	const ownWidths = useRef(new Map<string, number>());
	const keepWidths = (columns: Column[]) => {
		for (const column of columns)
			ownWidths.current.set(column.getColId(), column.getActualWidth());
	};
	const fillColumns = (api: GridApi<TRow>) => {
		if (!fillWidth) return;
		const shown = api.getAllDisplayedColumns();
		keepWidths(
			shown.filter((column) => !ownWidths.current.has(column.getColId())),
		);
		api.sizeColumnsToFit({
			columnLimits: shown.map((column) => ({
				key: column,
				minWidth: ownWidths.current.get(column.getColId()),
			})),
		});
	};
	const fitColumns = (api: GridApi<TRow>) => {
		revealed.current = undefined;
		api.autoSizeAllColumns();
		unfitted.current = new Set(
			(api.getColumns() ?? [])
				.filter((column) => !column.isVisible())
				.map((column) => column.getColId()),
		);
		keepWidths(api.getAllDisplayedColumns());
		fillColumns(api);
	};
	const revealed = useRef<
		{ ids: Set<string>; widths: Map<string, number> } | undefined
	>(undefined);
	const restoreSiblings = (api: GridApi<TRow>) => {
		const moved = [...(revealed.current?.widths ?? [])].flatMap(
			([key, newWidth]) =>
				api.getColumn(key)?.getActualWidth() === newWidth
					? []
					: [{ key, newWidth }],
		);
		if (moved.length > 0) api.setColumnWidths(moved);
	};
	const fitShown = ({ api }: { api: GridApi<TRow> }) => {
		const shown = [...unfitted.current].filter((id) =>
			api.getColumn(id)?.isVisible(),
		);
		if (shown.length === 0) return;
		for (const id of shown) unfitted.current.delete(id);
		// Fitting a revealed column can widen a sibling to fit a group header, as the
		// grid may measure after this returns, so the widths wait for its resize event.
		const before = (api.getColumns() ?? []).filter(
			(column) => column.isVisible() && !shown.includes(column.getColId()),
		);
		revealed.current = {
			ids: new Set(shown),
			widths: new Map(
				before.map((column) => [column.getColId(), column.getActualWidth()]),
			),
		};
		api.autoSizeColumns(shown);
		restoreSiblings(api);
		keepWidths(
			api
				.getAllDisplayedColumns()
				.filter((column) => shown.includes(column.getColId())),
		);
	};
	useImperativeHandle(ref, () => ({
		deselectAll: () => grid.current?.api?.deselectAll(),
		cancelEdit: () => grid.current?.api?.stopEditing(true),
		focus: () => {
			const api = grid.current?.api;
			const columns = api?.getAllDisplayedColumns().filter(takesRange) ?? [];
			const count = api?.getDisplayedRowCount() ?? 0;
			const [first] = columns;
			if (!api || !first || count < 1) return;
			const at = api.getFocusedCell();
			const index = at && at.rowIndex < count ? at.rowIndex : 0;
			api.ensureIndexVisible(index);
			api.setFocusedCell(
				index,
				at && columns.includes(at.column) ? at.column : first,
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
		exportCsv: ({ fileName, allColumns, onlySelected = false }) => {
			const api = grid.current?.api;
			if (api) {
				exportCsv(api, leafColumns(identified), fileName, {
					allColumns,
					onlySelected,
					uncounted,
				});
			}
		},
		isShown: (rowId) =>
			grid.current?.api?.getRowNode(rowId)?.displayed === true,
		hasShownRows: () => (grid.current?.api?.getDisplayedRowCount() ?? 0) > 0,
		resetColumnWidths: () => {
			if (fitContent) {
				const api = grid.current?.api;
				if (api) fitColumns(api);
				return;
			}
			const api = grid.current?.api;
			api?.applyColumnState({
				state: leafColumns(identified).map((column) => ({
					colId: columnId(column),
					width: column.initialWidth ?? column.width ?? DEFAULT_WIDTH,
				})),
			});
			if (api) capWidths(api);
		},
	}));

	// A grid can be one row tall, inside a box that clips: a filter or editor popup
	// needs the page's room, or the room of the modal it sits in. A modal mounted with
	// the grid has no element until both commit, so the grid reads it again when ready.
	const popupHost = useContext(PopupContainer);
	const popupParent = () => popupHost?.current ?? document.body;

	// The grid's api does not exist yet at the first effect, so onGridReady names it
	// at mount and this follows a later label.
	useEffect(() => {
		grid.current?.api?.setGridAriaProperty("label", label);
	}, [label]);

	const pendingFocus = useRef<FocusTarget>(undefined);
	const focusUsed = useRef(onFocusCellUsed);
	focusUsed.current = onFocusCellUsed;
	const focusHidden = useRef(onFocusCellHidden);
	focusHidden.current = onFocusCellHidden;
	// A row the grid does not hold, once it has its rows, is not waited for: a later row
	// of that name would otherwise take the focus.
	const rowsRead = useRef(false);
	const tryFocus = useCallback((api: GridApi<TRow> | undefined) => {
		const target = pendingFocus.current;
		if (api === undefined || target === undefined) return;
		const outcome = focusOn(api, target);
		if (
			outcome === "waiting" &&
			pendingFocus.current === target &&
			api.getRowNode(target.rowId)?.rowIndex == null
		)
			focusHidden.current?.(target.rowId);
		if (outcome === "waiting" || (outcome === "absent" && !rowsRead.current))
			return;
		pendingFocus.current = undefined;
		// A target reached by a click elsewhere is not :focus-visible, which the theme
		// needs to draw the ring; a click in the grid, or focus leaving it, takes this off.
		if (outcome === "focused") root.current?.setAttribute("data-revealed", "");
		focusUsed.current?.();
	}, []);
	useEffect(() => {
		pendingFocus.current = focusCell;
		tryFocus(grid.current?.api);
	}, [focusCell, tryFocus]);

	useEffect(() => {
		if (selected !== undefined) selectOnly(grid.current?.api, selected);
	}, [selected]);

	// The callbacks never change: the grid ends an open edit when they do. The grid reads
	// whether the row filter is present only when told the filters changed, which also
	// ends an edit, so a grid that takes one keeps it present while it keeps every row.
	const latestFilter = useRef(rowFilter);
	latestFilter.current = rowFilter;
	const [takesRowFilter] = useState(() => rowFilter !== undefined);
	const filteredInEdit = useRef(false);
	const [rowFilters] = useState(() => ({
		isExternalFilterPresent: () =>
			takesRowFilter || latestFilter.current != null,
		doesExternalFilterPass: ({ data }: IRowNode<TRow>) =>
			data !== undefined && latestFilter.current?.(data) !== false,
		alwaysPassFilter: (node: IRowNode<TRow>) => {
			const api = grid.current?.api;
			if (api === undefined || !isEditing(api, node)) return false;
			// Only `rowFilter` can be asked here whether it keeps the row.
			filteredInEdit.current =
				(node.data !== undefined &&
					latestFilter.current?.(node.data) === false) ||
				api.isQuickFilterPresent() ||
				api.isColumnFilterPresent();
			return true;
		},
	}));
	useEffect(() => {
		const api = grid.current?.api;
		if (api) applyFilters(api, filters);
	}, [filters]);
	const clearRange = range.clear;
	// The grid asks for the row filter again only when told the filters changed, which
	// ends an open edit, so while one is open it refreshes the rows itself.
	const appliedFilter = useRef(rowFilter);
	useEffect(() => {
		const was = appliedFilter.current;
		if (was === rowFilter) return;
		appliedFilter.current = rowFilter;
		const api = grid.current?.api;
		if (
			api === undefined ||
			!isEditing(api) ||
			(!takesRowFilter && (was == null) !== (rowFilter == null))
		) {
			api?.onFilterChanged();
			return;
		}
		clearRange();
		api.refreshClientSideRowModel("filter");
	}, [rowFilter, clearRange, takesRowFilter]);
	// Drops a row only its editor kept. The grid's focus is an index, so it is set again
	// on its row, or on the row that takes the dropped one's place.
	const dropEdited = (api: GridApi<TRow>) => {
		if (!filteredInEdit.current) return;
		filteredInEdit.current = false;
		const focused = api.getFocusedCell();
		const inGrid =
			root.current
				?.querySelector(".ag-root")
				?.contains(document.activeElement) === true;
		const node =
			focused === null
				? undefined
				: api.getDisplayedRowAtIndex(focused.rowIndex);
		api.refreshClientSideRowModel("filter");
		const count = api.getDisplayedRowCount();
		if (
			focused === null ||
			focused.rowPinned ||
			!inGrid ||
			count === 0 ||
			isEditing(api)
		)
			return;
		const to = node?.rowIndex ?? Math.min(focused.rowIndex, count - 1);
		if (node?.rowIndex !== focused.rowIndex)
			api.setFocusedCell(to, focused.column);
	};

	const root = useRef<HTMLDivElement | null>(null);
	// A press on a cell's own control whose release lands elsewhere, such as when a
	// refetch re-renders the cell mid-click, is clicked on the cell, not the control. The
	// press waits for its click, which lands in the same row, until `end`.
	const press = useRef<{ row: string | null; end: () => void } | null>(null);
	useEffect(() => () => press.current?.end(), []);
	// Marked as they arrive, as AG Grid can hand a click on after the press has ended.
	const [fromOwnControl] = useState(() => new WeakSet<Event>());
	// A click with no press, such as a screen reader's, has no `detail` and is never marked.
	const markIfPressed = (event: {
		nativeEvent: MouseEvent;
		target: EventTarget;
	}) => {
		if (
			press.current !== null &&
			event.nativeEvent.detail > 0 &&
			rowOf(event.target) === press.current.row
		)
			fromOwnControl.add(event.nativeEvent);
	};
	const isFromOwnControl = (event: Event | null | undefined) =>
		event != null && fromOwnControl.has(event);
	const attach = range.attach;
	const attachRoot = useCallback(
		(element: HTMLDivElement | null) => {
			root.current = element;
			return attach(element);
		},
		[attach],
	);
	const pinned = pinnedBottomRows?.length ?? 0;
	const sizesToRows =
		(shrinkToRows || foot !== undefined || pinned > 0) && !fitRows;
	const [rowsHeight, setRowsHeight] = useState<number>();
	// The grid shows its horizontal scrollbar a while after the columns change, and
	// says nothing when it does.
	const resized = useRef<{ observer: ResizeObserver; header: HTMLElement }>(
		undefined,
	);
	useEffect(
		() => () => {
			resized.current?.observer.disconnect();
			resized.current = undefined;
		},
		[],
	);
	const fitToRows = (api: GridApi<TRow>) => {
		if (!sizesToRows) return;
		const header = root.current?.querySelector<HTMLElement>(".ag-header");
		// Unmeasured until laid out.
		if (!header?.offsetHeight) return;
		const scroll = root.current?.querySelector<HTMLElement>(
			".ag-body-horizontal-scroll",
		);
		// A grid that unmounts for `empty` and returns brings a new header.
		if (resized.current?.header !== header) {
			resized.current?.observer.disconnect();
			const observer = new ResizeObserver(() => latestFit.current(api));
			observer.observe(header);
			if (scroll) observer.observe(scroll);
			resized.current = { observer, header };
		}
		// An overlay scrollbar takes no room of its own, so it is given room under the last
		// row while the columns overflow, or it covers that row.
		const track = scroll?.querySelector<HTMLElement>(
			".ag-body-horizontal-scroll-viewport",
		);
		const overflows = track != null && track.scrollWidth > track.clientWidth;
		const count = api.getDisplayedRowCount();
		const scrollbar =
			scroll === null ||
			scroll === undefined ||
			(scroll.classList.contains("ag-scrollbar-invisible") &&
				(count === 0 || !overflows))
				? 0
				: scroll.offsetHeight;
		const body =
			count === 0
				? rows.length === 0 && noRows == null
					? 0
					: EMPTY_BODY
				: count * api.getSizesForCurrentTheme().rowHeight;
		const below =
			root.current?.querySelector<HTMLElement>(
				".ag-grid-pinned-bottom-rows-container",
			)?.offsetHeight ?? 0;
		setRowsHeight(header.offsetHeight + body + below + scrollbar);
	};
	const latestFit = useRef(fitToRows);
	latestFit.current = fitToRows;

	const floating = useRef(clearOf);
	floating.current = clearOf;
	// Clearing the padding clamps a view scrolled into it, so the scroll position is put
	// back.
	const fitRoom = useCallback(() => {
		const viewport =
			root.current?.querySelector<HTMLElement>(".ag-grid-viewport");
		if (!viewport) return;
		const top = viewport.scrollTop;
		viewport.style.paddingBottom = "";
		const over = floating.current?.getBoundingClientRect();
		const under = viewport.getBoundingClientRect();
		const reach =
			over && over.left < under.right && under.left < over.right
				? under.bottom - over.top
				: 0;
		if (reach > 0) viewport.style.paddingBottom = `${reach + CLEAR_GAP}px`;
		viewport.scrollTop = top;
	}, []);
	useEffect(() => {
		const element = root.current;
		if (!element || !clearOf) {
			fitRoom();
			return;
		}
		const observer = new ResizeObserver(fitRoom);
		observer.observe(element);
		fitRoom();
		return () => observer.disconnect();
	}, [clearOf, fitRoom]);

	const edition = gridEdition();
	const controlled = sort !== undefined;
	const sortColId = sort?.colId;
	const sortDirection = sort?.direction;
	const columnDefs = useMemo(
		() =>
			toColDefs(identified, edition, (own) => {
				const def = tickOnlyInCell ? withoutRowTick(own) : own;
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
		[
			identified,
			edition,
			tickOnlyInCell,
			controlled,
			sortOnClient,
			sortColId,
			sortDirection,
		],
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

	// The grid filters on the text of the last keystroke the browser has painted, and
	// leaves out the ones in between, so typing stays quick over many rows.
	const filterText = useDeferredValue(quickFilter);
	const quickSeen = useRef(quickFilter ?? "");

	if (rows.length === 0 && empty !== undefined) {
		return <>{empty}</>;
	}

	const at = `[data-grid-scope="${quoted(scope)}"]`;
	const rules = [
		// The foot continues the grid and draws the line above itself, so with no rows the
		// header's corners stay square, and the last row draws no line of its own.
		...(foot === undefined
			? []
			: [
					`${at} .ag-root-wrapper { border-end-start-radius: 0; border-end-end-radius: 0; }`,
					`${at} :is(.ag-row-last, .ag-grid-pinned-left-cells, .ag-grid-scrolling-cells) { border-bottom-color: transparent; }`,
				]),
		...(range.heads.length === 0
			? []
			: [
					`${range.heads
						.map((colId) => `${at} .ag-header-cell[col-id="${quoted(colId)}"]`)
						.join(", ")} { ${RANGE_HEAD_STYLE} }`,
				]),
	];
	const reportShownTicks =
		onShownSelectionChange &&
		((api: GridApi<TRow>) => {
			const shown: TRow[] = [];
			const count = api.getDisplayedRowCount();
			for (let index = 0; index < count; index++) {
				const node = api.getDisplayedRowAtIndex(index);
				if (node?.isSelected() && node.data !== undefined)
					shown.push(node.data);
			}
			onShownSelectionChange(shown);
		});

	const overlays = noMatch === undefined ? undefined : noMatchOverlay;
	const area = (
		<div
			data-grid=""
			data-grid-scope={scope}
			ref={attachRoot}
			onPointerDownCapture={(event) => {
				root.current?.removeAttribute("data-revealed");
				press.current?.end();
				if (
					event.button !== 0 ||
					!(event.target instanceof Element) ||
					event.target.closest(OWN_CLICK) === null
				)
					return;
				const owner = event.currentTarget.ownerDocument;
				const { pointerId, pointerType } = event;
				let timer: ReturnType<typeof setTimeout> | undefined;
				const pressed = {
					row: rowOf(event.target),
					end: () => {
						owner.removeEventListener("pointerup", release, true);
						owner.removeEventListener("pointercancel", release, true);
						clearTimeout(timer);
						if (press.current === pressed) press.current = null;
					},
				};
				// Only this pointer's release ends the press, after its click: a mouse's click
				// runs in the release's own task, a tap's comes later. A click with no press
				// after that, such as a screen reader's, is not marked.
				const release = (up: PointerEvent) => {
					if (up.pointerId !== pointerId) return;
					if (up.type === "pointercancel") return pressed.end();
					timer = setTimeout(
						pressed.end,
						pointerType === "mouse" ? 0 : TAP_CLICK_MS,
					);
				};
				press.current = pressed;
				owner.addEventListener("pointerup", release, true);
				owner.addEventListener("pointercancel", release, true);
			}}
			onClickCapture={markIfPressed}
			onDoubleClickCapture={markIfPressed}
			onBlurCapture={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget))
					event.currentTarget.removeAttribute("data-revealed");
			}}
			onPaste={
				paste &&
				((event) => {
					if (
						!inCell(event.target) ||
						typingIn(event.target) ||
						range.editing()
					) {
						return;
					}
					const target = range.pasteTarget();
					if (target === undefined) {
						if (range.anchoredOnDetail()) {
							event.preventDefault();
							toast.add({
								title: t`This row takes no paste.`,
								type: "warning",
							});
						}
						return;
					}
					event.preventDefault();
					paste(event.clipboardData.getData("text/plain"), target);
				})
			}
			className={cn(
				"overflow-hidden bg-card",
				!fitRows && "min-h-0 flex-1",
				sizesToRows && "flex flex-col",
				framed && "rounded-xl border border-transparent",
				headerEndOnHover && HEADER_END_ON_HOVER_CLASS,
				className,
			)}
		>
			{rules.length > 0 && <style>{rules.join("\n")}</style>}
			<AgGridReact<TRow>
				ref={grid}
				containerStyle={
					!sizesToRows
						? undefined
						: rowsHeight === undefined
							? { flex: "1 1 0", minHeight: 0 }
							: { flex: "0 1 auto", height: rowsHeight, minHeight: 0 }
				}
				theme={
					look === "sheet"
						? sheetGridTheme
						: rows.length === 0 && noRows !== undefined
							? noRowsGridTheme
							: gridTheme
				}
				groupHeaderHeight={look === "sheet" ? 40 : undefined}
				suppressMovableColumns={look === "sheet" && !onColumnOrderChange}
				// A header dragged out of the grid would otherwise hide its column for good.
				suppressDragLeaveHidesColumns
				onColumnMoved={
					(onColumnOrderChange || onUsage) &&
					(({ api, finished, source }) => {
						if (!finished) return;
						onColumnOrderChange?.(
							api.getAllGridColumns().map((column) => column.getColId()),
						);
						if (source === "uiColumnMoved") onUsage?.({ event: "moved" });
					})
				}
				pinnedBottomRowData={pinnedBottomRows}
				// Only a rendered header can be measured to fit its column.
				suppressColumnVirtualisation={fitContent ? true : undefined}
				// Not autoSizeStrategy: it hides the body until it has sized the columns, and a
				// grid that renders no header in time is left hidden.
				onFirstDataRendered={({ api }) => {
					if (fitContent) fitColumns(api);
					else capWidths(api);
					fitToRows(api);
					if (selected !== undefined) selectOnly(api, selected);
					rowsRead.current = true;
					tryFocus(api);
				}}
				quickFilterText={filterText}
				// The grid drops a row's text when its data or one of its cells changes, and
				// every row's when the columns change, so a column that reads a value from
				// outside both would match on its old text.
				cacheQuickFilter
				{...rowFilters}
				onCellEditingStopped={({ api }) => {
					dropEdited(api);
					markFocusedCell(api);
				}}
				onModelUpdated={({ api }) => {
					focusEditedCell(api);
					fitToRows(api);
					fitRoom();
					range.shownChanged();
					onShownChange?.(
						shownCount(api, uncounted),
						latestFilter.current != null ||
							api.isQuickFilterPresent() ||
							api.isColumnFilterPresent(),
					);
					onQuickFiltered?.(quickFiltered(api));
					const quick = api.getGridOption("quickFilterText") ?? "";
					if (quick !== quickSeen.current) {
						quickSeen.current = quick;
						onUsage?.(filtered(api, "search", uncounted, !quick));
					}
					reportShownTicks?.(api);
					rowsRead.current = true;
					tryFocus(api);
				}}
				onFilterChanged={(event) => {
					range.clear();
					if (event.source !== "columnFilter") return;
					onFiltersChange?.(event.api.getFilterModel() as DataGridFilters);
					const colId = event.columns.at(-1)?.getColId();
					onUsage?.(
						filtered(
							event.api,
							colId !== undefined && leafOf(colId)?.filter === "number"
								? "number"
								: "values",
							uncounted,
							colId === undefined ||
								event.api.getColumnFilterModel(colId) === null,
						),
					);
				}}
				onCellFocused={range.focusMoved}
				onDisplayedColumnsChanged={({ api }) => {
					range.shownChanged();
					if (fitContent) fitShown({ api });
					fillColumns(api);
					tryFocus(api);
					fitToRows(api);
				}}
				onColumnResized={({ api, finished, source, columns }) => {
					if (source === "autosizeColumns" && columns) {
						capWidths(api, columns);
						restoreSiblings(api);
						revealed.current = undefined;
					}
					if (finished && source === "uiColumnResized") {
						keepWidths(columns ?? []);
						onUsage?.({ event: "resized" });
					}
					if (finished && source === "autosizeColumns") {
						keepWidths(columns ?? []);
						fillColumns(api);
					}
					if (finished) fitToRows(api);
				}}
				onGridSizeChanged={({ api }) => {
					fillColumns(api);
					fitToRows(api);
				}}
				onBodyScroll={({ left }) => {
					root.current?.toggleAttribute("data-scrolled-x", left > 0);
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
				noRowsOverlayComponent={noRows == null ? undefined : NoRows}
				suppressOverlays={
					noRows === null || (noRows === undefined && sizesToRows)
						? NO_ROWS_OVERLAY
						: NO_OVERLAYS
				}
				noRowsOverlayComponentParams={{ children: noRows }}
				overlayComponentSelector={overlays}
				popupParent={popupParent()}
				onGridReady={({ api }) => {
					api.setGridAriaProperty("label", label);
					api.setGridOption("popupParent", popupParent());
					applyFilters(api, filters);
				}}
				rowSelection={
					onSelectionChange
						? rowSelection
						: selectOnArrival === undefined
							? undefined
							: ONE_ROW
				}
				selectionColumnDef={
					onSelectionChange && look === "sheet"
						? SHEET_SELECTION_COLUMN
						: undefined
				}
				// A controlled selection is not reapplied here: it would overwrite a tick clicked
				// since the props last rendered, and the grid keeps the selection of a row id that
				// survives the update.
				onRowDataUpdated={({ api }) => {
					if (onSelectionChange && selected === undefined) api.deselectAll();
					arrived(api);
				}}
				onGridPreDestroyed={onSelectionChange && (() => onSelectionChange([]))}
				onSelectionChanged={
					onSelectionChange &&
					(({ api, source }: SelectionChangedEvent<TRow>) => {
						// A controlled selection is kept by its owner across a row update, which
						// follows a row that is renamed, so a row going is not reported as an untick.
						if (source !== "rowDataChanged" || selected === undefined)
							onSelectionChange(api.getSelectedRows());
						reportShownTicks?.(api);
						api.refreshCells({
							columns: [leadingColumn(api)].filter(
								(column) => column !== undefined,
							),
							force: true,
						});
					})
				}
				onSortChanged={
					controlled || onSelectionChange || cellRange || onUsage
						? ({ api, columns: changed, source }: SortChangedEvent<TRow>) => {
								range.clear();
								if (onSelectionChange && selected === undefined)
									api.deselectAll();
								if (source !== "uiColumnSorted") return;
								const sorted = changed?.find((column) => column.getSort());
								const direction = sorted?.getSort();
								const next =
									sorted && (direction === "asc" || direction === "desc")
										? { colId: sorted.getColId(), direction }
										: null;
								onUsage?.({
									event: "sorted",
									direction: next?.direction ?? "none",
								});
								if (!controlled) return;
								onSortChange?.(next);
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
						const colId =
							target instanceof Element
								? colIdOf(target.closest("[col-id]"))
								: undefined;
						if (
							data !== undefined &&
							!isFromOwnControl(event) &&
							!(target instanceof Element && target.closest(OWN_CLICK)) &&
							(colId == null || openerOf(colId) === undefined)
						) {
							onRowOpen(data);
						}
					})
				}
				onCellClicked={({ column, data, event }) => {
					const leaf = leafOf(column.getColId());
					const click = event as MouseEvent | null | undefined;
					if (
						!leaf?.openOnClick ||
						data == null ||
						click == null ||
						isFromOwnControl(click) ||
						!isOpeningClick(click)
					)
						return;
					leaf.onOpen?.(data);
				}}
				onCellDoubleClicked={({ column, data, event }) => {
					const target = event?.target;
					if (
						leafOf(column.getColId())?.openOnClick ||
						isFromOwnControl(event) ||
						data === undefined ||
						data === null ||
						(target instanceof Element && target.closest(OWN_CLICK))
					) {
						return;
					}
					openerOf(column.getColId())?.(data);
				}}
				// The keyboard's row click: Enter on a cell follows its link or button,
				// or moves focus into its other control, before it opens the row. A
				// control taken out of the tab order is not the cell's to press. Shift+F10
				// or the menu key opens the cell's own menu, though it is out of the tab
				// order, in place of the range menu.
				onCellKeyDown={({
					api,
					column,
					data,
					event,
				}: CellKeyDownEvent<TRow>) => {
					const target = event?.target;
					if (
						onSelectionChange &&
						event instanceof KeyboardEvent &&
						event.key === "Escape"
					) {
						// An Escape that clears the ticks is theirs, not a page's around them.
						if (api.getSelectedRows().length > 0) event.preventDefault();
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
						} else if (event.key === "F10") {
							// Chrome on macOS raises no contextmenu for Shift+F10, and a Mac
							// keyboard has no menu key, so the range menu is opened here.
							event.preventDefault();
							const { left, bottom } = target.getBoundingClientRect();
							target.dispatchEvent(
								new MouseEvent("contextmenu", {
									bubbles: true,
									cancelable: true,
									clientX: left,
									clientY: bottom,
								}),
							);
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
					const control = cellControl(target);
					if (control !== undefined) {
						if (control.matches("a, button")) {
							control.click();
						} else {
							control.focus();
						}
					} else if (data !== undefined) {
						(openerOf(column.getColId()) ?? onRowOpen)?.(data);
					}
				}}
			/>
			{foot}
		</div>
	);

	const drawn = cellRange ? (
		<RangeMenu
			area={area}
			current={range.current}
			writableCurrent={range.writableCurrent}
			press={range.press}
			pasteTarget={range.pasteTarget}
			onCopy={() => range.copy(false)}
			onCopyWithHeaders={() => range.copy(true)}
			onPaste={paste}
			onClear={onCellRangeClear}
			onFillDown={onCellRangeFillDown}
			groups={menuItems}
			layout={menu}
		/>
	) : (
		area
	);
	return <NoMatchContext value={noMatch}>{drawn}</NoMatchContext>;
}

// The leftmost value column, whether or not it is pinned; the ticked row's tint.
const leadingColumn = (api: GridApi) =>
	api.getAllDisplayedColumns().find(takesRange);

// AG Grid ticks the focused row on any Space a cell leaves unhandled; only the tick
// column's cell does here.
function withoutRowTick<TRow>(def: ColDef<TRow>): ColDef<TRow> {
	const own = def.suppressKeyboardEvent;
	return {
		...def,
		suppressKeyboardEvent: (params) => {
			if (own?.(params) === true) return true;
			if (
				params.editing ||
				params.event.type !== "keydown" ||
				params.event.key !== " " ||
				!onCellItself(params.event.target)
			) {
				return false;
			}
			params.event.preventDefault();
			return true;
		},
	};
}

// Inside a quoted CSS attribute value.
const quoted = (text: string) => text.replace(/["\\]/g, "\\$&");

// `focusEditedCell` moves the grid's focus without its mark, which the cell is given
// once the editor closes onto it.
function markFocusedCell<TRow>(api: GridApi<TRow>) {
	const focused = api.getFocusedCell();
	const cell =
		document.activeElement instanceof Element
			? document.activeElement.closest(".ag-cell")
			: null;
	if (
		focused === null ||
		cell === null ||
		cell.classList.contains("ag-cell-focus") ||
		isEditing(api) ||
		cell.getAttribute("col-id") !== focused.column.getColId() ||
		cell.closest("[row-index]")?.getAttribute("row-index") !==
			String(focused.rowIndex)
	)
		return;
	api.setFocusedCell(focused.rowIndex, focused.column, focused.rowPinned);
}

function isEditing<TRow>(api: GridApi<TRow>, node?: IRowNode<TRow>) {
	return api
		.getEditingCells()
		.some(
			({ state, rowIndex, rowPinned }) =>
				state === "editing" &&
				(node === undefined ||
					(rowIndex === node.rowIndex && rowPinned === node.rowPinned)),
		);
}

// A context, as the grid draws an overlay once and passes it no later change.
const NoMatchContext = createContext<ReactNode>(undefined);

function NoMatch() {
	return use(NoMatchContext);
}

const noMatchOverlay = ({ overlayType }: IOverlayParams) =>
	overlayType === "noMatchingRows" ? { component: NoMatch } : undefined;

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

function selectOnly<TRow>(
	api: GridApi<TRow> | undefined,
	selected: readonly string[],
) {
	if (api === undefined) return;
	const wanted = new Set(selected);
	const ticks: IRowNode<TRow>[] = [];
	const unticks: IRowNode<TRow>[] = [];
	api.forEachNode((node) => {
		const want = node.id !== undefined && wanted.has(node.id);
		if (node.isSelected() !== want) (want ? ticks : unticks).push(node);
	});
	if (ticks.length > 0) api.setNodesSelected({ nodes: ticks, newValue: true });
	if (unticks.length > 0) {
		api.setNodesSelected({ nodes: unticks, newValue: false });
	}
}

// Matches as AG Grid does over the text it cached for each row, as the quick filter
// runs before every other filter and so on every row.
function quickFiltered<TRow>(
	api: GridApi<TRow>,
): ReadonlySet<string> | undefined {
	const text = api.getGridOption("quickFilterText");
	if (!text) return undefined;
	const parts = text.toUpperCase().split(" ");
	const kept = new Set<string>();
	api.forEachNode(({ id, quickFilterAggregateText: held }) => {
		if (id !== undefined && parts.every((part) => held?.includes(part)))
			kept.add(id);
	});
	return kept;
}

function filtered<TRow>(
	api: GridApi<TRow>,
	kind: "search" | "values" | "number",
	uncounted: ((row: TRow) => boolean) | undefined,
	cleared: boolean,
): DataGridUsage {
	return {
		event: "filtered",
		kind,
		filters:
			Object.keys(api.getFilterModel()).length +
			(api.isQuickFilterPresent() ? 1 : 0),
		shown: shownCount(api, uncounted),
		cleared,
	};
}

function shownCount<TRow>(
	api: GridApi<TRow>,
	uncounted: ((row: TRow) => boolean) | undefined,
): number {
	const shown = api.getDisplayedRowCount();
	if (uncounted === undefined) return shown;
	let count = 0;
	for (let index = 0; index < shown; index += 1) {
		const data = api.getDisplayedRowAtIndex(index)?.data;
		if (data !== undefined && !uncounted(data)) count += 1;
	}
	return count;
}

function exportCsv<TRow>(
	api: GridApi<TRow>,
	columns: DataGridColumn<TRow>[],
	fileName: string,
	{
		allColumns,
		onlySelected,
		uncounted,
	}: {
		allColumns: boolean;
		onlySelected: boolean;
		uncounted: ((row: TRow) => boolean) | undefined;
	},
) {
	const byId = new Map(columns.map((column) => [columnId(column), column]));
	api.exportDataAsCsv({
		fileName: `${fileName}.csv`,
		allColumns,
		onlySelected,
		...(uncounted && {
			shouldRowBeSkipped: ({ node }) =>
				node.data !== undefined && uncounted(node.data),
		}),
		skipColumnGroupHeaders: true,
		processHeaderCallback: ({ column }) => {
			const own = byId.get(column.getColId())?.exportHeader;
			return own === undefined
				? (api.getDisplayNameForColumn(column, "csv") ?? "")
				: guardFormula(own);
		},
		processCellCallback: (params) =>
			exportCell(params, byId.get(params.column.getColId())),
	});
}
