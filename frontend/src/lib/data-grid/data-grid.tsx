import {
	ArrowLineDownIcon,
	CaretDownIcon,
	ClipboardTextIcon,
	CopyIcon,
	DownloadSimpleIcon,
	EraserIcon,
} from "@phosphor-icons/react";
import type {
	CellFocusedEvent,
	CellKeyDownEvent,
	GetRowIdParams,
	GridApi,
	IRowNode,
	PostSortRowsParams,
	ProcessCellForExportParams,
	RowClassParams,
	RowClickedEvent,
	RowSelectionOptions,
	SelectionChangedEvent,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useDeferredValue,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { plural } from "#/lib/format-number";
import { guardFormula } from "#/lib/formula-guard";
import { Button } from "#/ui/components/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuTrigger,
} from "#/ui/components/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { Input } from "#/ui/components/input";
import { columnId, type DataGridColumn, toColDef } from "./columns";
import { useDoubleClickCaret } from "./double-click-caret";
import type { EditorContext } from "./editor";
import {
	type GridCell,
	type PastedCell,
	type PasteTarget,
	pastedCells,
} from "./paste";
import { gridEdition } from "./register";
import { gridTheme } from "./theme";
import { type CellRange, useCellRange } from "./use-cell-range";

export type { CellRange, GridCell };

export interface DataGridMenuItem {
	label: string;
	icon?: ReactNode;
	shortcut?: string;
	variant?: "destructive";
	disabled?: boolean;
	onSelect: () => void;
}

const COMMAND =
	typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform)
		? "⌘"
		: "Ctrl+";

export interface DataGridHandle {
	copySelectedOrAll: () => void;
}

interface DataGridProps<TRow> {
	"aria-label": string;
	columns: DataGridColumn<TRow>[];
	rows: TRow[];
	rowId: (row: TRow) => string;
	empty?: ReactNode;
	filterPlaceholder?: string;
	summary?: ReactNode;
	actions?: ReactNode;
	// After the Export menu, at the toolbar's end.
	end?: ReactNode;
	// The file name, without its extension, of the Export menu's downloads.
	exportName?: string;
	// False leaves a row the grid shows out of every export.
	exportRow?: (row: TRow) => boolean;
	// Called once an Export menu download has been made.
	onExport?: (format: "csv") => void;
	fitRows?: boolean;
	// Class name -> whether a row has it, checked again whenever the row changes.
	rowClasses?: Record<string, (row: TRow) => boolean>;
	// Scrolled to and focused when it is set or changes, and once the rows render. A
	// quick filter that hides its row is cleared first.
	focusCell?: { rowId: string; colId: string };
	// Adds a checkbox column. The grid's checks follow `selected`, by row id.
	selection?: DataGridSelection;
	// Rows it holds for stay above the rest under any sort, in the sort's order.
	first?: (row: TRow) => boolean;
	// A click on a row, or Enter on one of its cells, other than on a control inside
	// it, opens the row.
	onRowOpen?: (row: TRow) => void;
	onCellFocused?: (cell: GridCell | undefined) => void;
	// The cells of a paste made while a cell has focus and no editor is open, laid out
	// from the range's top-left or the focused cell. The wrapper counts the cells past
	// the grid's edge in a toast.
	onPaste?: (cells: PastedCell[]) => void;
	// A paste on one cell, by key or menu, with no block selected, that the page takes
	// whole; true where it took it, so the grid writes nothing.
	takePaste?: (text: string) => boolean;
	// The grid's width in pixels, once, when it first renders.
	onMeasured?: (width: number) => void;
	// Each change restores every column to the width its definition gives, which drops
	// what a person dragged. Sort and column order stay.
	widthsReset?: number;
	// Lets a person select a rectangle of cells, by drag, Shift+click, Shift+Arrow or
	// Ctrl/Cmd+A, and copy it. Columns that are not navigable, or hold no value, are
	// never in it. Escape, a sort and a filter clear it.
	cellRange?: boolean;
	// A page's items in the range's right-click menu, built from the range they act on
	// when the menu opens. They follow the wrapper's own Copy, Copy with headers, and
	// Clear and Fill down where their handlers are given.
	menuItems?: (range: CellRange) => DataGridMenuItem[];
	// Delete or Backspace on the range, or on the focused cell when there is none.
	onCellRangeClear?: (range: CellRange) => void;
	// Ctrl/Cmd+D on a range of two or more rows. The grid then keeps the key from the
	// browser, whose own use of it is to bookmark the page.
	onCellRangeFillDown?: (range: CellRange) => void;
	// Ctrl/Cmd+Z in a cell that is not being edited; an editor keeps the key for its
	// own text.
	onUndo?: () => void;
	// Space on a range of two or more cells. Answers whether it took the key; if not,
	// Space goes on to the focused cell as usual.
	onCellRangeSpace?: (range: CellRange) => boolean;
	// The selected rectangle, or else the focused cell, after each change to either:
	// the cells the menu, Delete and Ctrl/Cmd+C act on. Undefined only when no cell
	// that takes a range is focused.
	onCellRangeChange?: (range: CellRange | undefined) => void;
	handle?: RefObject<DataGridHandle | null>;
}

function focusedCell(api: GridApi | undefined): GridCell | undefined {
	const focused = api?.getFocusedCell();
	const rowId =
		focused == null
			? undefined
			: api?.getDisplayedRowAtIndex(focused.rowIndex)?.id;
	return focused == null || rowId === undefined
		? undefined
		: { rowId, colId: focused.column.getColId() };
}

interface DataGridSelection {
	selected: readonly string[];
	onChange: (rowIds: string[]) => void;
}

const ROW_SELECTION: RowSelectionOptions = {
	mode: "multiRow",
	enableClickSelection: false,
	selectAll: "filtered",
};

const SELECTION_COLUMN = { pinned: "left", width: 44, minWidth: 44 } as const;

function selectOnly(api: GridApi | undefined, selected: readonly string[]) {
	if (api === undefined) {
		return;
	}
	const wanted = new Set(selected);
	const changed: { select: boolean; node: IRowNode }[] = [];
	api.forEachNode((node) => {
		const select = node.id !== undefined && wanted.has(node.id);
		if (node.isSelected() !== select) {
			changed.push({ select, node });
		}
	});
	for (const select of [true, false]) {
		const nodes = changed
			.filter((change) => change.select === select)
			.map((change) => change.node);
		if (nodes.length > 0) {
			api.setNodesSelected({ nodes, newValue: select, source: "api" });
		}
	}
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

// A click on one of these does its own thing, and does not open the row.
const OWN_CLICK =
	"a, button, input, select, textarea, label, [role=button], [role=checkbox], [role=switch], [role=menuitem]";

// A processCellCallback replaces the export's own use of a column's valueFormatter.
function exportCell<TRow>(
	{ value, column, node, formatValue }: ProcessCellForExportParams<TRow>,
	own: DataGridColumn<TRow> | undefined,
) {
	if (own?.exportValue !== undefined) {
		const exported =
			node?.data === undefined ? null : own.exportValue(node.data);
		return typeof exported === "string"
			? guardFormula(exported)
			: String(exported ?? "");
	}
	const text =
		column.getColDef().valueFormatter === undefined
			? value
			: formatValue(value);
	return typeof value === "string" ? guardFormula(text) : text;
}

function exportCsv<TRow>(
	api: GridApi<TRow>,
	columns: DataGridColumn<TRow>[],
	fileName: string,
	allColumns: boolean,
	exportRow: ((row: TRow) => boolean) | undefined,
) {
	const byId = new Map(columns.map((column) => [columnId(column), column]));
	const columnKeys = (
		allColumns ? api.getColumns() : api.getAllDisplayedColumns()
	)
		?.filter((column) => byId.get(column.getColId())?.exported !== false)
		.map((column) => column.getColId());
	api.exportDataAsCsv({
		fileName,
		columnKeys,
		shouldRowBeSkipped: ({ node }) =>
			node.data !== undefined &&
			exportRow !== undefined &&
			!exportRow(node.data),
		processHeaderCallback: ({ column }) =>
			byId.get(column.getColId())?.exportHeader ??
			api.getDisplayNameForColumn(column, "csv"),
		processCellCallback: (params) =>
			exportCell(params, byId.get(params.column.getColId())),
	});
}

// Pass `columns` as a module constant or a memoised array: a new array on every
// render re-applies the column definitions and resets sort and width.
// `fitRows` renders every row with no scroll of its own, so keep it to short lists.
const SCROLLER = ".ag-body-horizontal-scroll-viewport";

function useMoreToTheRight(area: RefObject<HTMLDivElement | null>) {
	const [more, setMore] = useState(false);
	const check = useCallback(() => {
		const scroller = area.current?.querySelector<HTMLElement>(SCROLLER);
		setMore(
			scroller != null &&
				scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
		);
	}, [area]);
	useEffect(() => {
		const element = area.current;
		if (element === null) {
			return;
		}
		const onScroll = (event: Event) => {
			if (event.target instanceof Element && event.target.matches(SCROLLER)) {
				check();
			}
		};
		element.addEventListener("scroll", onScroll, true);
		const observer = new ResizeObserver(check);
		observer.observe(element);
		return () => {
			element.removeEventListener("scroll", onScroll, true);
			observer.disconnect();
		};
	}, [area, check]);
	return { more, check };
}

export function DataGrid<TRow>({
	"aria-label": label,
	columns,
	rows,
	rowId,
	empty,
	filterPlaceholder,
	summary,
	actions,
	end,
	exportName,
	exportRow,
	onExport,
	fitRows = false,
	rowClasses,
	first,
	focusCell,
	selection,
	onRowOpen,
	onCellFocused,
	onPaste,
	takePaste,
	onMeasured,
	widthsReset,
	cellRange = false,
	menuItems,
	onCellRangeClear,
	onCellRangeFillDown,
	onUndo,
	onCellRangeSpace,
	onCellRangeChange,
	handle,
}: DataGridProps<TRow>) {
	const grid = useRef<AgGridReact<TRow>>(null);

	// The grid's api does not exist yet at the first effect, so onGridReady names it
	// at mount and this follows a later label.
	useEffect(() => {
		grid.current?.api?.setGridAriaProperty("label", label);
	}, [label]);

	// AG Grid ends the edit on its own listener before React's bubble phase, so whether
	// Escape met an open editor is read in the capture phase. The Escape that ends an
	// edit then stops here instead of closing a sheet or dialog around the grid.
	const escapeEndsEdit = useRef(false);

	const gridApi = useCallback(() => grid.current?.api, []);
	const range = useCellRange({
		api: gridApi,
		enabled: cellRange,
		columns,
		onClear: onCellRangeClear,
		onFillDown: onCellRangeFillDown,
		onUndo,
		onSpace: onCellRangeSpace,
		onChange: onCellRangeChange,
	});
	// A paste the clipboard answers after the grid closed, or stopped taking pastes, writes
	// nothing.
	const latestOnPaste = useRef(onPaste);
	const latestTakePaste = useRef(takePaste);
	useEffect(() => {
		latestOnPaste.current = onPaste;
		latestTakePaste.current = takePaste;
	}, [onPaste, takePaste]);
	useEffect(
		() => () => {
			latestOnPaste.current = undefined;
			latestTakePaste.current = undefined;
		},
		[],
	);
	const pasteInto = (target: PasteTarget, text: string) => {
		const paste = latestOnPaste.current;
		const block =
			(target.range?.rowIds.length ?? 0) * (target.range?.colIds.length ?? 0) >
			1;
		if (
			paste === undefined ||
			(!block && latestTakePaste.current?.(text) === true)
		) {
			return;
		}
		const { cells, dropped } = pastedCells(text, target);
		paste(cells);
		if (dropped > 0) {
			toast(`${plural(dropped, "pasted cell")} past the grid's edge left out.`);
		}
	};
	// Reading the clipboard needs the browser's permission, which a key press does not.
	// The target is taken before the read, so a selection made while it waits is not it.
	const pasteClipboard = async () => {
		const target = range.pasteTarget();
		if (onPaste === undefined || target === undefined) {
			return;
		}
		let text: string;
		try {
			text = await navigator.clipboard.readText();
		} catch {
			toast.error(
				`Could not read the clipboard. Press ${COMMAND}V in the grid.`,
			);
			return;
		}
		pasteInto(target, text);
	};
	useImperativeHandle(handle, () => ({
		copySelectedOrAll: range.copySelectedOrAll,
	}));
	const [menuRange, setMenuRange] = useState<CellRange>();
	const pageItems =
		menuItems === undefined || menuRange === undefined
			? []
			: menuItems(menuRange);
	const doubleClick = useDoubleClickCaret();
	const editorContext = useMemo(
		(): EditorContext => ({
			shownRange: range.shown,
			caretIn: doubleClick.caretIn,
		}),
		[range.shown, doubleClick.caretIn],
	);
	const areaElement = useRef<HTMLDivElement>(null);
	const attach = useCallback(
		(element: HTMLDivElement | null) => {
			areaElement.current = element;
			const detachRange = range.attach(element);
			const detachClick = doubleClick.attach(element);
			return () => {
				detachRange?.();
				detachClick?.();
			};
		},
		[range.attach, doubleClick.attach],
	);
	const defaultColDef = useMemo(
		() =>
			range.cellClassRules === undefined
				? DEFAULT_COLUMN
				: { ...DEFAULT_COLUMN, cellClassRules: range.cellClassRules },
		[range.cellClassRules],
	);
	const box = useRef<HTMLDivElement>(null);
	const { more: moreToTheRight, check: checkOverflow } =
		useMoreToTheRight(areaElement);
	const measured = useRef(onMeasured);
	const reported = useRef(false);
	useLayoutEffect(() => {
		if (!reported.current && box.current !== null) {
			reported.current = true;
			measured.current?.(box.current.clientWidth);
		}
	});
	const [quickFilter, setQuickFilter] = useState("");
	// The grid filters on the text of the last keystroke the browser has painted, and
	// leaves out the ones in between, so typing stays quick over many rows.
	const filterText = useDeferredValue(quickFilter);
	const edition = gridEdition();
	const columnDefs = useMemo(
		() => columns.map((column) => toColDef(column, edition)),
		[columns, edition],
	);
	const resetSeen = useRef(widthsReset);
	useEffect(() => {
		if (resetSeen.current === widthsReset) {
			return;
		}
		resetSeen.current = widthsReset;
		grid.current?.api.applyColumnState({
			state: columnDefs.flatMap((def) => {
				const colId = def.colId ?? def.field;
				if (colId === undefined) {
					return [];
				}
				return [
					def.flex === undefined
						? { colId, width: def.width }
						: { colId, flex: def.flex },
				];
			}),
		});
	}, [widthsReset, columnDefs]);
	const getRowId = useCallback(
		({ data }: GetRowIdParams<TRow>) => rowId(data),
		[rowId],
	);
	const postSortRows = useMemo(
		() =>
			first === undefined
				? undefined
				: ({ nodes }: PostSortRowsParams<TRow>) => {
						const sorted = [
							...nodes.filter((node) => node.data && first(node.data)),
							...nodes.filter((node) => !(node.data && first(node.data))),
						];
						nodes.splice(0, nodes.length, ...sorted);
					},
		[first],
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

	// A filtered-out row has no index until the grid has refiltered.
	const focusAfterFilter = useRef<GridCell>(undefined);
	useEffect(() => {
		const api = grid.current?.api;
		const node =
			focusCell === undefined ? undefined : api?.getRowNode(focusCell.rowId);
		if (node != null && node.rowIndex == null && api?.isQuickFilterPresent()) {
			focusAfterFilter.current = focusCell;
			setQuickFilter("");
			return;
		}
		focusOn(api, focusCell);
	}, [focusCell]);

	const selected = selection?.selected;
	useEffect(() => {
		if (selected !== undefined) {
			selectOnly(grid.current?.api, selected);
		}
	}, [selected]);

	const onSelectionChange = selection?.onChange;
	const onSelectionChanged = useMemo(
		() =>
			onSelectionChange === undefined
				? undefined
				: ({ api, source }: SelectionChangedEvent<TRow>) => {
						if (source !== "api") {
							onSelectionChange(
								api
									.getSelectedNodes()
									.flatMap((node) => (node.id === undefined ? [] : [node.id])),
							);
						}
					},
		[onSelectionChange],
	);

	if (rows.length === 0 && empty !== undefined) {
		return <>{empty}</>;
	}

	const toolbar =
		filterPlaceholder !== undefined ||
		summary !== undefined ||
		actions !== undefined ||
		end !== undefined ||
		exportName !== undefined;

	const area = (
		// biome-ignore lint/a11y/noStaticElementInteractions: it watches the keys of the grid's own cells and editors, and takes none itself.
		<div
			className={fitRows ? "relative" : "relative min-h-0 flex-1"}
			ref={attach}
			onKeyDownCapture={(event) => {
				escapeEndsEdit.current =
					event.key === "Escape" &&
					(grid.current?.api?.getEditingCells().length ?? 0) > 0;
			}}
			onKeyDown={(event) => {
				if (escapeEndsEdit.current) {
					escapeEndsEdit.current = false;
					event.stopPropagation();
				}
			}}
			onPaste={
				onPaste &&
				((event) => {
					const target = range.pasteTarget();
					const typing =
						event.target instanceof HTMLInputElement ||
						event.target instanceof HTMLTextAreaElement;
					// A column that takes no range, such as a Timestep, leaves the paste to
					// the page around the grid.
					if (target !== undefined && target.columns.length > 0 && !typing) {
						event.preventDefault();
						pasteInto(target, event.clipboardData.getData("text/plain"));
					}
				})
			}
		>
			<AgGridReact<TRow>
				ref={grid}
				theme={gridTheme}
				columnDefs={columnDefs}
				defaultColDef={defaultColDef}
				rowData={rows}
				getRowId={getRowId}
				rowClassRules={rowClassRules}
				postSortRows={postSortRows}
				stopEditingWhenCellsLoseFocus
				onFirstDataRendered={({ api }) => {
					focusOn(api, focusCell);
					if (selected !== undefined) {
						selectOnly(api, selected);
					}
				}}
				rowSelection={selection === undefined ? undefined : ROW_SELECTION}
				selectionColumnDef={
					selection === undefined ? undefined : SELECTION_COLUMN
				}
				onSelectionChanged={onSelectionChanged}
				rowClass={onRowOpen === undefined ? undefined : "cursor-pointer"}
				onRowClicked={
					onRowOpen &&
					(({ data, event }: RowClickedEvent<TRow>) => {
						const target = event?.target;
						if (
							data !== undefined &&
							!(target instanceof Element && target.closest(OWN_CLICK) !== null)
						) {
							onRowOpen(data);
						}
					})
				}
				onGridReady={({ api }) => api.setGridAriaProperty("label", label)}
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
					// A control that marks itself leaves Enter to the grid's own use of it.
					if (target.querySelector("[data-enter-skips]") !== null) {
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
				onModelUpdated={({ api }) => {
					if (focusAfterFilter.current !== undefined) {
						focusOn(api, focusAfterFilter.current);
						focusAfterFilter.current = undefined;
					}
					range.rowsMoved();
				}}
				onSortChanged={range.clear}
				onFilterChanged={range.clear}
				onCellFocused={({ api }: CellFocusedEvent<TRow>) => {
					range.focusMoved();
					onCellFocused?.(focusedCell(api));
				}}
				context={editorContext}
				quickFilterText={filterText}
				// The grid drops a row's text when its data or one of its cells changes, and
				// every row's when the columns change, so a column that reads a value from
				// outside both would match on its old text.
				cacheQuickFilter
				domLayout={fitRows ? "autoHeight" : "normal"}
				onGridSizeChanged={checkOverflow}
				onDisplayedColumnsChanged={checkOverflow}
				onColumnResized={checkOverflow}
			/>
			{moreToTheRight && (
				<div
					aria-hidden
					data-grid-more-right=""
					className="pointer-events-none absolute inset-y-0 right-0 w-4 bg-linear-to-l from-foreground/15 to-transparent"
				/>
			)}
		</div>
	);

	return (
		<div
			ref={box}
			data-grid=""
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
					<div className="ms-auto flex items-center gap-2">
						{summary !== undefined && (
							<span className="text-muted-foreground text-xs">{summary}</span>
						)}
						{actions}
						{exportName !== undefined && (
							<DropdownMenu>
								<DropdownMenuTrigger
									render={<Button variant="outline" size="sm" />}
								>
									<DownloadSimpleIcon data-icon="inline-start" />
									Export
									<CaretDownIcon data-icon="inline-end" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="min-w-48">
									<DropdownMenuItem
										onClick={() => {
											const api = grid.current?.api;
											if (api !== undefined) {
												exportCsv(
													api,
													columns,
													`${exportName}.csv`,
													false,
													exportRow,
												);
												onExport?.("csv");
											}
										}}
									>
										CSV (selected columns)
									</DropdownMenuItem>
									<DropdownMenuItem
										onClick={() => {
											const api = grid.current?.api;
											if (api !== undefined) {
												exportCsv(
													api,
													columns,
													`${exportName}.csv`,
													true,
													exportRow,
												);
												onExport?.("csv");
											}
										}}
									>
										CSV (all columns)
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						)}
						{end}
					</div>
				</div>
			)}
			{cellRange ? (
				<ContextMenu
					onOpenChange={(open) => {
						if (open) {
							setMenuRange(range.current());
						}
					}}
				>
					<ContextMenuTrigger render={area} />
					<ContextMenuContent className="min-w-56">
						<ContextMenuItem onClick={() => range.copy(false)}>
							<CopyIcon />
							Copy
							<ContextMenuShortcut>{COMMAND}C</ContextMenuShortcut>
						</ContextMenuItem>
						<ContextMenuItem onClick={() => range.copy(true)}>
							<CopyIcon />
							Copy with headers
							<ContextMenuShortcut>{COMMAND}Shift+C</ContextMenuShortcut>
						</ContextMenuItem>
						{onPaste !== undefined && (
							<ContextMenuItem onClick={() => void pasteClipboard()}>
								<ClipboardTextIcon />
								Paste
								<ContextMenuShortcut>{COMMAND}V</ContextMenuShortcut>
							</ContextMenuItem>
						)}
						{onCellRangeClear !== undefined && (
							<ContextMenuItem
								onClick={() => menuRange && onCellRangeClear(menuRange)}
							>
								<EraserIcon />
								Clear
								<ContextMenuShortcut>Delete</ContextMenuShortcut>
							</ContextMenuItem>
						)}
						{onCellRangeFillDown !== undefined && (
							<ContextMenuItem
								onClick={() => menuRange && onCellRangeFillDown(menuRange)}
							>
								<ArrowLineDownIcon />
								Fill down
								<ContextMenuShortcut>{COMMAND}D</ContextMenuShortcut>
							</ContextMenuItem>
						)}
						{pageItems.length > 0 && <ContextMenuSeparator />}
						{pageItems.map((item) => (
							<ContextMenuItem
								key={item.label}
								variant={item.variant}
								disabled={item.disabled}
								onClick={item.onSelect}
							>
								{item.icon}
								{item.label}
								{item.shortcut !== undefined && (
									<ContextMenuShortcut>{item.shortcut}</ContextMenuShortcut>
								)}
							</ContextMenuItem>
						))}
					</ContextMenuContent>
				</ContextMenu>
			) : (
				area
			)}
		</div>
	);
}
