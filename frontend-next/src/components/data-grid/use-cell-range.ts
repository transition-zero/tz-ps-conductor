import type {
	CellClassParams,
	CellClassRules,
	Column,
	GridApi,
} from "ag-grid-community";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	CELL_RANGE_CLASS,
	type CellCoord,
	type CellRangeStore,
	cellCoordFromEvent,
	cellRangeStore,
} from "@/components/data-grid/cell-range";
import { toTsv, writeClipboard } from "@/components/data-grid/clipboard";
import { columnId, type DataGridColumn } from "@/components/data-grid/columns";
import type { PasteTarget } from "@/components/data-grid/paste";

export interface CellRange {
	rowIds: string[];
	colIds: string[];
}

interface Step {
	rows: number;
	cols: number;
}

const ARROWS: Record<string, Step> = {
	ArrowUp: { rows: -1, cols: 0 },
	ArrowDown: { rows: 1, cols: 0 },
	ArrowLeft: { rows: 0, cols: -1 },
	ArrowRight: { rows: 0, cols: 1 },
};

const NAVIGATION_KEYS = new Set(["Tab", "Home", "End", "PageUp", "PageDown"]);

// A column with no value, such as the checkbox column or one of buttons, holds
// nothing to copy or set.
function takesRange(column: Column): boolean {
	const def = column.getColDef();
	return (
		def.suppressNavigable !== true &&
		(def.field !== undefined || def.valueGetter !== undefined)
	);
}

function rangeColumnIds(api: GridApi | undefined): string[] {
	return (
		api
			?.getAllDisplayedColumns()
			.filter(takesRange)
			.map((column) => column.getColId()) ?? []
	);
}

function awayFromCells(target: EventTarget | null): boolean {
	return (
		target instanceof Element &&
		(target.closest(".ag-cell") === null ||
			target.closest(
				"input:not([type=checkbox]), textarea, select, [contenteditable=true]",
			) !== null)
	);
}

function focusedCoord(api: GridApi): CellCoord | undefined {
	const focused = api.getFocusedCell();
	return focused == null || focused.rowPinned != null
		? undefined
		: { rowIndex: focused.rowIndex, colId: focused.column.getColId() };
}

function rangeOf(api: GridApi, store: CellRangeStore): CellRange | undefined {
	const shown = store.rectangle();
	const rowIds =
		shown?.rowIndices.flatMap((index) => {
			const id = api.getDisplayedRowAtIndex(index)?.id;
			return id === undefined ? [] : [id];
		}) ?? [];
	return shown === undefined || rowIds.length === 0
		? undefined
		: { rowIds, colIds: shown.colIds };
}

function focusedRange(api: GridApi): CellRange | undefined {
	const focused = focusedCoord(api);
	const rowId =
		focused === undefined
			? undefined
			: api.getDisplayedRowAtIndex(focused.rowIndex)?.id;
	return focused === undefined ||
		rowId === undefined ||
		!rangeColumnIds(api).includes(focused.colId)
		? undefined
		: { rowIds: [rowId], colIds: [focused.colId] };
}

function reported(api: GridApi, store: CellRangeStore): CellRange | undefined {
	return rangeOf(api, store) ?? focusedRange(api);
}

function shownFrom(api: GridApi, rowIndex: number): string[] {
	const ids: string[] = [];
	for (let index = rowIndex; index < api.getDisplayedRowCount(); index++) {
		const id = api.getDisplayedRowAtIndex(index)?.id;
		if (id !== undefined) ids.push(id);
	}
	return ids;
}

function cellText<TRow>(
	api: GridApi<TRow>,
	rowId: string,
	colId: string,
	own: DataGridColumn<TRow> | undefined,
): string {
	const node = api.getRowNode(rowId);
	if (node === undefined) return "";
	if (own?.exportValue !== undefined) {
		return node.data === undefined
			? ""
			: String(own.exportValue(node.data) ?? "");
	}
	return String(
		api.getCellValue({ rowNode: node, colKey: colId, useFormatter: true }) ??
			"",
	);
}

function rangeText<TRow>(
	api: GridApi<TRow>,
	range: CellRange,
	columns: DataGridColumn<TRow>[],
	headers: boolean,
): string {
	const byId = new Map(columns.map((column) => [columnId(column), column]));
	const header = range.colIds.map((colId) => {
		const column = api.getColumn(colId);
		return column === null
			? colId
			: (api.getDisplayNameForColumn(column, "header") ?? colId);
	});
	const body = range.rowIds.map((rowId) =>
		range.colIds.map((colId) => cellText(api, rowId, colId, byId.get(colId))),
	);
	return toTsv(headers ? [header, ...body] : body);
}

interface CellRangeOptions<TRow> {
	api: () => GridApi<TRow> | undefined;
	enabled: boolean;
	columns: DataGridColumn<TRow>[];
	onCopied: (cells: number, copied: boolean) => void;
	onClear: ((range: CellRange) => void) | undefined;
	onFillDown: ((range: CellRange) => void) | undefined;
	onSpace: ((range: CellRange) => boolean) | undefined;
}

const EDGES = {
	top: `${CELL_RANGE_CLASS}-top`,
	bottom: `${CELL_RANGE_CLASS}-bottom`,
	left: `${CELL_RANGE_CLASS}-left`,
	right: `${CELL_RANGE_CLASS}-right`,
};

export function useCellRange<TRow>({
	api,
	enabled,
	columns,
	onCopied,
	onClear,
	onFillDown,
	onSpace,
}: CellRangeOptions<TRow>) {
	const [store] = useState(() =>
		cellRangeStore(() => rangeColumnIds(api()), {
			idAt: (rowIndex) => api()?.getDisplayedRowAtIndex(rowIndex)?.id,
			indexOf: (rowId) => api()?.getRowNode(rowId)?.rowIndex ?? undefined,
		}),
	);
	const latest = useRef({ columns, onCopied, onClear, onFillDown, onSpace });
	useLayoutEffect(() => {
		latest.current = { columns, onCopied, onClear, onFillDown, onSpace };
	});
	const repaintQueued = useRef(false);
	const dragging = useRef(false);

	return useMemo(() => {
		// Deferred and coalesced: a forced refresh during mousedown would replace the
		// clicked cell before the browser focused it.
		function repaint() {
			if (repaintQueued.current) return;
			repaintQueued.current = true;
			setTimeout(() => {
				repaintQueued.current = false;
				const grid = api();
				if (grid !== undefined && !grid.isDestroyed()) {
					grid.refreshCells({ force: true });
				}
			});
		}

		function changed(moved: boolean) {
			if (moved) repaint();
		}

		function extendBy(grid: GridApi<TRow>, step: Step) {
			const start = store.current()?.focus ?? focusedCoord(grid);
			const ids = rangeColumnIds(grid);
			if (start === undefined || !ids.includes(start.colId)) return;
			if (store.current() === undefined) store.startAt(start);
			const colId = ids[ids.indexOf(start.colId) + step.cols] ?? start.colId;
			const rowIndex = Math.min(
				grid.getDisplayedRowCount() - 1,
				Math.max(0, start.rowIndex + step.rows),
			);
			grid.ensureIndexVisible(rowIndex);
			grid.ensureColumnVisible(colId);
			changed(store.extendTo({ rowIndex, colId }));
		}

		function selectAll(grid: GridApi<TRow>) {
			const ids = rangeColumnIds(grid);
			const last = grid.getDisplayedRowCount() - 1;
			const first = ids[0];
			const end = ids.at(-1);
			if (last < 0 || first === undefined || end === undefined) return;
			const moved = store.startAt({ rowIndex: 0, colId: first });
			changed(store.extendTo({ rowIndex: last, colId: end }) || moved);
		}

		// A single cell shows only the grid's own focus, as in a spreadsheet.
		function shownAt({ node, column }: CellClassParams) {
			const shown = store.rectangle();
			if (
				shown === undefined ||
				shown.rowIndices.length * shown.colIds.length < 2 ||
				node.rowPinned != null ||
				node.rowIndex == null ||
				!shown.rowIndices.includes(node.rowIndex) ||
				!shown.colIds.includes(column.getColId())
			) {
				return undefined;
			}
			return { shown, rowIndex: node.rowIndex, colId: column.getColId() };
		}

		const cellClassRules: CellClassRules = {
			[CELL_RANGE_CLASS]: (params) => shownAt(params) !== undefined,
			[EDGES.top]: (params) => {
				const at = shownAt(params);
				return at !== undefined && at.rowIndex === at.shown.rowIndices[0];
			},
			[EDGES.bottom]: (params) => {
				const at = shownAt(params);
				return at !== undefined && at.rowIndex === at.shown.rowIndices.at(-1);
			},
			[EDGES.left]: (params) => {
				const at = shownAt(params);
				return at !== undefined && at.colId === at.shown.colIds[0];
			},
			[EDGES.right]: (params) => {
				const at = shownAt(params);
				return at !== undefined && at.colId === at.shown.colIds.at(-1);
			},
		};

		function copyRange(grid: GridApi<TRow>, headers: boolean) {
			const range = reported(grid, store);
			if (range === undefined) return;
			const cells = range.rowIds.length * range.colIds.length;
			void writeClipboard(
				rangeText(grid, range, latest.current.columns, headers),
			).then((copied) => latest.current.onCopied(cells, copied));
		}

		function rangeCell(event: Event): CellCoord | undefined {
			const coord = cellCoordFromEvent(event);
			return coord !== undefined && rangeColumnIds(api()).includes(coord.colId)
				? coord
				: undefined;
		}

		function onMouseDown(event: MouseEvent) {
			const coord = rangeCell(event);
			if (event.button !== 0 || coord === undefined) return;
			dragging.current = true;
			changed(
				event.shiftKey && store.current() !== undefined
					? store.extendTo(coord)
					: store.startAt(coord),
			);
		}

		function onMouseOver(event: MouseEvent) {
			const coord = dragging.current ? rangeCell(event) : undefined;
			if (coord !== undefined) changed(store.extendTo(coord));
		}

		function onMouseUp() {
			dragging.current = false;
		}

		// Off the range's columns the event stops here, so the menu around the grid
		// never opens. Outside the range the clicked cell becomes the range, as in a
		// spreadsheet.
		function onContextMenu(event: MouseEvent) {
			const grid = api();
			const coord = rangeCell(event);
			if (grid === undefined || coord === undefined) {
				event.stopPropagation();
				return;
			}
			const shown = store.rectangle();
			const inside =
				shown?.rowIndices.includes(coord.rowIndex) &&
				shown.colIds.includes(coord.colId);
			if (!inside) {
				grid.setFocusedCell(coord.rowIndex, coord.colId);
				changed(store.startAt(coord));
			}
		}

		function onKeyDown(event: KeyboardEvent) {
			const grid = api();
			if (
				grid === undefined ||
				awayFromCells(event.target) ||
				grid.getEditingCells().length > 0
			) {
				return;
			}
			const command = (event.ctrlKey || event.metaKey) && !event.altKey;
			const key = event.key.toLowerCase();
			const step = ARROWS[event.key];
			const {
				onClear: clear,
				onFillDown: fillDown,
				onSpace: space,
			} = latest.current;
			// A single cell's Space is the cell's own, as a true/false cell flips with it.
			const spaced =
				space !== undefined && !command && event.key === " "
					? rangeOf(grid, store)
					: undefined;
			if (command && key === "a") {
				selectAll(grid);
			} else if (command && key === "c") {
				copyRange(grid, event.shiftKey);
			} else if (fillDown !== undefined && command && key === "d") {
				const range = rangeOf(grid, store);
				if (range !== undefined && range.rowIds.length > 1) fillDown(range);
			} else if (
				clear !== undefined &&
				!command &&
				(event.key === "Delete" || event.key === "Backspace")
			) {
				const range = reported(grid, store);
				if (range !== undefined) clear(range);
			} else if (
				spaced !== undefined &&
				spaced.rowIds.length * spaced.colIds.length > 1 &&
				space?.(spaced) === true
			) {
				// Taken by `space`.
			} else if (step !== undefined && event.shiftKey && !command) {
				extendBy(grid, step);
			} else {
				if (
					event.key === "Escape" ||
					step !== undefined ||
					NAVIGATION_KEYS.has(event.key)
				) {
					changed(store.clear());
				}
				return;
			}
			event.preventDefault();
			event.stopPropagation();
		}

		return {
			cellClassRules: enabled ? cellClassRules : undefined,
			clear() {
				changed(store.clear());
			},
			// A row of the range that is no longer shown ends it; rows added or removed
			// around it move its highlight.
			rowsMoved() {
				if (store.lost()) changed(store.clear());
				else if (store.current() !== undefined) repaint();
			},
			// Focus that leaves the range, by a click on a checkbox, Tab out of an editor or
			// a go-to, ends it; otherwise Delete and copy would act on cells the person
			// has moved away from.
			focusMoved() {
				const grid = api();
				const shown = store.rectangle();
				const focused = grid === undefined ? undefined : focusedCoord(grid);
				if (
					shown !== undefined &&
					(focused === undefined ||
						!shown.rowIndices.includes(focused.rowIndex) ||
						!shown.colIds.includes(focused.colId))
				) {
					changed(store.clear());
				}
			},
			copy(headers: boolean) {
				const grid = api();
				if (grid !== undefined) copyRange(grid, headers);
			},
			// The range, or else the focused cell: what the menu acts on.
			current(): CellRange | undefined {
				const grid = api();
				return grid === undefined ? undefined : reported(grid, store);
			},
			pasteTarget(): PasteTarget | undefined {
				const grid = api();
				if (grid === undefined) return undefined;
				const range = rangeOf(grid, store);
				const top = store.rectangle()?.rowIndices[0];
				const start =
					range === undefined || top === undefined
						? focusedCoord(grid)
						: { rowIndex: top, colId: range.colIds[0] ?? "" };
				const rowId =
					start === undefined
						? undefined
						: grid.getDisplayedRowAtIndex(start.rowIndex)?.id;
				if (start === undefined || rowId === undefined) return undefined;
				const ids = rangeColumnIds(grid);
				return {
					at: { rowId, colId: start.colId },
					rows: shownFrom(grid, start.rowIndex),
					columns: ids.includes(start.colId)
						? ids.slice(ids.indexOf(start.colId))
						: [],
					range,
				};
			},
			// Native listeners on the element around the grid. The key listener captures,
			// so a key the range takes never reaches the grid's own navigation.
			attach(element: HTMLElement | null) {
				if (!enabled || element === null) return;
				element.addEventListener("mousedown", onMouseDown);
				element.addEventListener("mouseover", onMouseOver);
				element.addEventListener("keydown", onKeyDown, true);
				element.addEventListener("contextmenu", onContextMenu);
				window.addEventListener("mouseup", onMouseUp);
				return () => {
					element.removeEventListener("mousedown", onMouseDown);
					element.removeEventListener("mouseover", onMouseOver);
					element.removeEventListener("keydown", onKeyDown, true);
					element.removeEventListener("contextmenu", onContextMenu);
					window.removeEventListener("mouseup", onMouseUp);
				};
			},
		};
	}, [api, enabled, store]);
}
