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
	cellCoordFromEvent,
	cellRangeStore,
	type Rectangle,
} from "@/components/data-grid/cell-range";
import { toTsv, writeClipboard } from "@/components/data-grid/clipboard";
import { columnId, type DataGridColumn } from "@/components/data-grid/columns";
import { guardFormula } from "@/components/data-grid/formula-guard";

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

// Each this many pixels the pointer is past the rows adds a row a frame to a held drag.
const SCROLL_STEP = 16;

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

function rangeColumns(api: GridApi | undefined): Column[] {
	return api?.getAllDisplayedColumns().filter(takesRange) ?? [];
}

function rangeColumnIds(api: GridApi | undefined): string[] {
	return rangeColumns(api).map((column) => column.getColId());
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

// The key's letter when it is a Latin one, so Dvorak and Colemak follow what is
// printed on the key; otherwise the physical key, for a layout with no Latin letters.
function shortcutLetter(event: KeyboardEvent): string {
	const key = event.key.toLowerCase();
	if (/^[a-z]$/.test(key)) return key;
	return event.code.startsWith("Key") ? event.code.slice(3).toLowerCase() : key;
}

function focusedCoord(api: GridApi): CellCoord | undefined {
	const focused = api.getFocusedCell();
	return focused == null || focused.rowPinned != null
		? undefined
		: { rowIndex: focused.rowIndex, colId: focused.column.getColId() };
}

function rangeOf(
	api: GridApi,
	shown: Rectangle | undefined,
): CellRange | undefined {
	if (shown === undefined) return undefined;
	const rowIds: string[] = [];
	for (let index = shown.top; index <= shown.bottom; index++) {
		const id = api.getDisplayedRowAtIndex(index)?.id;
		if (id !== undefined) rowIds.push(id);
	}
	return rowIds.length === 0 ? undefined : { rowIds, colIds: shown.colIds };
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

function reported(
	api: GridApi,
	shown: Rectangle | undefined,
): CellRange | undefined {
	return rangeOf(api, shown) ?? focusedRange(api);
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
		if (node.data === undefined) return "";
		const exported = own.exportValue(node.data);
		return typeof exported === "string"
			? guardFormula(exported)
			: String(exported ?? "");
	}
	const text = String(
		api.getCellValue({ rowNode: node, colKey: colId, useFormatter: true }) ??
			"",
	);
	return typeof api.getCellValue({ rowNode: node, colKey: colId }) === "string"
		? guardFormula(text)
		: text;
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
}

const ROW_CLASS = `${CELL_RANGE_CLASS}-row`;

const EDGES = {
	top: `${CELL_RANGE_CLASS}-top`,
	bottom: `${CELL_RANGE_CLASS}-bottom`,
	left: `${CELL_RANGE_CLASS}-left`,
	right: `${CELL_RANGE_CLASS}-right`,
	end: `${CELL_RANGE_CLASS}-end`,
};

const NO_HEADS: readonly string[] = [];

interface Shown extends Rectangle {
	columns: ReadonlySet<string>;
	// Every column but a pinned one, such as the name column, which the design's
	// "every column" leaves out.
	allColumns: boolean;
}

export function useCellRange<TRow>({
	api,
	enabled,
	columns,
	onCopied,
	onClear,
	onFillDown,
}: CellRangeOptions<TRow>) {
	const [store] = useState(() =>
		cellRangeStore(() => rangeColumnIds(api()), {
			idAt: (rowIndex) => api()?.getDisplayedRowAtIndex(rowIndex)?.id,
			indexOf: (rowId) => api()?.getRowNode(rowId)?.rowIndex ?? undefined,
		}),
	);
	const latest = useRef({ columns, onCopied, onClear, onFillDown });
	useLayoutEffect(() => {
		latest.current = { columns, onCopied, onClear, onFillDown };
	});
	const repaintQueued = useRef(false);
	const dragging = useRef(false);
	const dragged = useRef(false);
	// A drag ending on another cell of its row can raise a click on the row.
	const afterDrag = useRef(false);
	const [heads, setHeads] = useState(NO_HEADS);

	const tools = useMemo(() => {
		// The class rules run for every cell and rule on each repaint, so they read the
		// rectangle worked out once per change of range, rows or columns.
		let cached: Shown | undefined | null = null;
		let litHeads = "";
		let attached: HTMLElement | undefined;
		let pointerY: number | undefined;
		let frame: number | undefined;

		function shown(): Shown | undefined {
			if (cached === null) {
				const rectangle = store.rectangle();
				const columns = new Set(rectangle?.colIds);
				cached =
					rectangle === undefined
						? undefined
						: {
								...rectangle,
								columns,
								allColumns: rangeColumns(api())
									.filter((column) => !column.isPinned())
									.every((column) => columns.has(column.getColId())),
							};
			}
			return cached;
		}

		// The model-updated callback is queued, so a shortcut can arrive between a re-sort
		// and it; a range read for a write or copy is checked here against the rows now.
		function live(): Shown | undefined {
			cached = null;
			if (store.lost()) changed(store.clear());
			return shown();
		}

		// Deferred and coalesced: a forced refresh during mousedown would replace the
		// clicked cell before the browser focused it.
		function repaint() {
			cached = null;
			if (repaintQueued.current) return;
			repaintQueued.current = true;
			setTimeout(() => {
				repaintQueued.current = false;
				const grid = api();
				if (grid === undefined || grid.isDestroyed()) return;
				grid.refreshCells({ force: true });
				const at = shown();
				const lit = at === undefined || at.allColumns ? NO_HEADS : at.colIds;
				if (lit.join("\n") !== litHeads) {
					litHeads = lit.join("\n");
					setHeads(lit);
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
			const started = store.current() === undefined && store.startAt(start);
			const colId = ids[ids.indexOf(start.colId) + step.cols] ?? start.colId;
			const rowIndex = Math.min(
				grid.getDisplayedRowCount() - 1,
				Math.max(0, start.rowIndex + step.rows),
			);
			grid.ensureIndexVisible(rowIndex);
			grid.ensureColumnVisible(colId);
			changed(store.extendTo({ rowIndex, colId }) || started);
			grid.setFocusedCell(rowIndex, colId);
		}

		function selectAll(grid: GridApi<TRow>): boolean {
			const ids = rangeColumnIds(grid);
			const last = grid.getDisplayedRowCount() - 1;
			const first = ids[0];
			const end = ids.at(-1);
			if (last < 0 || first === undefined || end === undefined) return false;
			const moved = store.startAt({ rowIndex: 0, colId: first });
			changed(store.extendTo({ rowIndex: last, colId: end }) || moved);
			return true;
		}

		function shownAt({ node, column }: CellClassParams) {
			const at = shown();
			const colId = column.getColId();
			if (
				at === undefined ||
				node.rowPinned != null ||
				node.rowIndex == null ||
				node.rowIndex < at.top ||
				node.rowIndex > at.bottom ||
				!at.columns.has(colId)
			) {
				return undefined;
			}
			return { at, rowIndex: node.rowIndex, colId };
		}

		const cellClassRules: CellClassRules = {
			[CELL_RANGE_CLASS]: (params) => shownAt(params) !== undefined,
			[ROW_CLASS]: ({ node, column }) => {
				const at = shown();
				return (
					at !== undefined &&
					node.rowPinned == null &&
					node.rowIndex != null &&
					node.rowIndex >= at.top &&
					node.rowIndex <= at.bottom &&
					column.getPinned() === "left" &&
					takesRange(column) &&
					!at.columns.has(column.getColId())
				);
			},
			[EDGES.top]: (params) => {
				const cell = shownAt(params);
				return cell !== undefined && cell.rowIndex === cell.at.top;
			},
			[EDGES.bottom]: (params) => {
				const cell = shownAt(params);
				return cell !== undefined && cell.rowIndex === cell.at.bottom;
			},
			[EDGES.left]: (params) => {
				const cell = shownAt(params);
				return cell !== undefined && cell.colId === cell.at.colIds[0];
			},
			[EDGES.right]: (params) => {
				const cell = shownAt(params);
				return cell !== undefined && cell.colId === cell.at.colIds.at(-1);
			},
			[EDGES.end]: (params) => {
				const cell = shownAt(params);
				return (
					cell !== undefined &&
					cell.rowIndex === cell.at.end.rowIndex &&
					cell.colId === cell.at.end.colId
				);
			},
		};

		function copied(grid: GridApi<TRow>, headers: boolean) {
			const range = reported(grid, live());
			return range === undefined
				? undefined
				: {
						cells: range.rowIds.length * range.colIds.length,
						text: rangeText(grid, range, latest.current.columns, headers),
					};
		}

		// Edit > Copy from the desktop app's menu raises this with no key press, which
		// is why the copy is made here and not on Ctrl/⌘C.
		function onCopy(event: ClipboardEvent, element: HTMLElement) {
			const grid = api();
			const active = document.activeElement;
			if (
				writing ||
				grid === undefined ||
				event.clipboardData === null ||
				active === null ||
				!element.contains(active) ||
				awayFromCells(active) ||
				grid.getEditingCells().length > 0
			) {
				return;
			}
			const at = copied(grid, false);
			if (at === undefined) return;
			event.clipboardData.setData("text/plain", at.text);
			event.preventDefault();
			latest.current.onCopied(at.cells, true);
		}

		// The copy-command fallback raises a copy event of its own, which onCopy must not
		// answer with a second write and toast.
		let writing = false;

		function copyWithHeaders(grid: GridApi<TRow>) {
			const at = copied(grid, true);
			if (at === undefined) return false;
			writing = true;
			void writeClipboard(at.text)
				.then((done) => latest.current.onCopied(at.cells, done))
				.finally(() => {
					writing = false;
				});
			return true;
		}

		function rangeCell(event: Event): CellCoord | undefined {
			const coord = cellCoordFromEvent(event);
			return coord !== undefined && rangeColumnIds(api()).includes(coord.colId)
				? coord
				: undefined;
		}

		// The grid moves its focus to a pressed cell on pointerdown, so a capturing
		// listener reads the cell focused before it, for a Shift+click with no range
		// yet to extend from.
		let pressedFrom: CellCoord | undefined;
		// A Shift+click selects; the click it ends with must not also work a control in
		// the cell, such as a switch or a Revert button.
		let shiftPressed = false;

		function onPointerDown() {
			const grid = api();
			pressedFrom = grid === undefined ? undefined : focusedCoord(grid);
		}

		function onMouseDown(event: MouseEvent) {
			const coord = rangeCell(event);
			const grid = api();
			const from = pressedFrom;
			pressedFrom = undefined;
			shiftPressed = false;
			if (event.button !== 0 || coord === undefined || grid === undefined) {
				return;
			}
			dragging.current = true;
			dragged.current = false;
			afterDrag.current = false;
			if (!event.shiftKey) {
				changed(store.startAt(coord));
				return;
			}
			shiftPressed = true;
			const anchored =
				store.current() === undefined &&
				from !== undefined &&
				rangeColumnIds(grid).includes(from.colId) &&
				store.startAt(from);
			changed(
				store.current() === undefined
					? store.startAt(coord)
					: store.extendTo(coord) || anchored,
			);
		}

		function onMouseOver(event: MouseEvent) {
			if (dragging.current && (event.buttons & 1) === 0) {
				onMouseUp();
				return;
			}
			const coord = dragging.current ? rangeCell(event) : undefined;
			if (coord !== undefined && store.extendTo(coord)) {
				dragged.current = true;
				repaint();
			}
		}

		function onClick(event: MouseEvent) {
			if (!shiftPressed && !afterDrag.current) return;
			shiftPressed = false;
			afterDrag.current = false;
			event.preventDefault();
			event.stopPropagation();
		}

		// As Shift+Arrow does, so a key after the drag acts from the moving corner.
		function onMouseUp() {
			const end = dragged.current ? store.current()?.focus : undefined;
			dragging.current = false;
			afterDrag.current = dragged.current;
			dragged.current = false;
			pointerY = undefined;
			if (frame !== undefined) cancelAnimationFrame(frame);
			frame = undefined;
			if (end !== undefined) api()?.setFocusedCell(end.rowIndex, end.colId);
		}

		// A drag held above or below the rows shown goes on along the rows, faster the
		// further out the pointer is, so it reaches rows not yet shown.
		function onWindowMouseMove(event: MouseEvent) {
			// A button let go outside the window sends no mouseup.
			if (dragging.current && (event.buttons & 1) === 0) {
				onMouseUp();
			}
			if (!dragging.current) return;
			pointerY = event.clientY;
			if (frame === undefined) frame = requestAnimationFrame(scrollWhileHeld);
		}

		function scrollWhileHeld() {
			frame = undefined;
			const grid = api();
			const viewport = attached?.querySelector(".ag-grid-viewport");
			if (
				!dragging.current ||
				pointerY === undefined ||
				grid === undefined ||
				!(viewport instanceof HTMLElement)
			) {
				return;
			}
			// The header sticks inside the viewport, so the rows start below it.
			const { top, bottom } = viewport.getBoundingClientRect();
			const rowsTop = Math.max(
				top,
				attached?.querySelector(".ag-header")?.getBoundingClientRect().bottom ??
					top,
			);
			const past =
				pointerY > bottom
					? pointerY - bottom
					: pointerY < rowsTop
						? pointerY - rowsTop
						: 0;
			if (past === 0) return;
			const before = store.current()?.focus;
			const rows =
				Math.sign(past) * (1 + Math.floor(Math.abs(past) / SCROLL_STEP));
			extendBy(grid, { rows, cols: 0 });
			const after = store.current()?.focus;
			if (after?.rowIndex !== before?.rowIndex) dragged.current = true;
			frame = requestAnimationFrame(scrollWhileHeld);
		}

		function onKeyDown(event: KeyboardEvent) {
			// A held Shift repeats its keydown, between the press and the click.
			if (event.key !== "Shift") shiftPressed = false;
			const grid = api();
			if (
				grid === undefined ||
				awayFromCells(event.target) ||
				grid.getEditingCells().length > 0
			) {
				return;
			}
			const command = (event.ctrlKey || event.metaKey) && !event.altKey;
			const key = shortcutLetter(event);
			const step = ARROWS[event.key];
			const { onClear: clear, onFillDown: fillDown } = latest.current;
			let handled: boolean;
			if (command && key === "a") {
				handled = selectAll(grid);
			} else if (command && key === "c") {
				handled = event.shiftKey && copyWithHeaders(grid);
			} else if (command && key === "d") {
				const range = rangeOf(grid, live());
				handled =
					fillDown !== undefined &&
					range !== undefined &&
					range.rowIds.length > 1;
				if (handled && range !== undefined) fillDown?.(range);
			} else if (
				!command &&
				(event.key === "Delete" || event.key === "Backspace")
			) {
				const range = reported(grid, live());
				handled = clear !== undefined && range !== undefined;
				if (handled && range !== undefined) clear?.(range);
			} else if (step !== undefined && event.shiftKey && !command) {
				extendBy(grid, step);
				handled = true;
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
			if (handled) {
				event.preventDefault();
				event.stopPropagation();
			}
		}

		return {
			cellClassRules: enabled ? cellClassRules : undefined,
			clear() {
				changed(store.clear());
			},
			// A corner's row or column that is no longer shown, or rows that a re-sort has
			// moved into or out of the range, end it; rows or columns added or removed
			// around it move its highlight.
			shownChanged() {
				cached = null;
				if (store.lost()) changed(store.clear());
				else if (store.current() !== undefined) repaint();
			},
			// Focus that leaves the range, by a click on a checkbox, Tab out of an editor or
			// a go-to, ends it; otherwise Delete and copy would act on cells the person
			// has moved away from.
			focusMoved() {
				const grid = api();
				const at = shown();
				const focused = grid === undefined ? undefined : focusedCoord(grid);
				if (
					at !== undefined &&
					(focused === undefined ||
						focused.rowIndex < at.top ||
						focused.rowIndex > at.bottom ||
						!at.columns.has(focused.colId))
				) {
					changed(store.clear());
				}
			},
			// Native listeners on the element around the grid, and a copy listener on the
			// document, where the event bubbles to. The key listener captures, so a key the
			// range takes never reaches the grid's own navigation.
			attach(element: HTMLElement | null) {
				if (!enabled || element === null) return;
				element.addEventListener("pointerdown", onPointerDown, true);
				element.addEventListener("mousedown", onMouseDown);
				element.addEventListener("mouseover", onMouseOver);
				element.addEventListener("keydown", onKeyDown, true);
				element.addEventListener("click", onClick, true);
				window.addEventListener("mouseup", onMouseUp);
				window.addEventListener("mousemove", onWindowMouseMove);
				attached = element;
				const copy = (event: ClipboardEvent) => onCopy(event, element);
				document.addEventListener("copy", copy);
				return () => {
					document.removeEventListener("copy", copy);
					element.removeEventListener("pointerdown", onPointerDown, true);
					element.removeEventListener("mousedown", onMouseDown);
					element.removeEventListener("mouseover", onMouseOver);
					element.removeEventListener("keydown", onKeyDown, true);
					element.removeEventListener("click", onClick, true);
					window.removeEventListener("mouseup", onMouseUp);
					window.removeEventListener("mousemove", onWindowMouseMove);
					if (frame !== undefined) cancelAnimationFrame(frame);
					frame = undefined;
					attached = undefined;
				};
			},
		};
	}, [api, enabled, store]);
	// The columns whose headers the design lights: the range's, but never every one.
	return { ...tools, heads };
}
