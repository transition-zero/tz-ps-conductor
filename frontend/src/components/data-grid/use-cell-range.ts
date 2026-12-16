import type {
	CellClassParams,
	CellClassRules,
	CellPosition,
	Column,
	GridApi,
	TabToNextCellParams,
} from "ag-grid-community";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	CELL_RANGE_CLASS,
	type CellCoord,
	type CellId,
	cellCoordFromEvent,
	cellRangeStore,
	nextInRange,
	onCellItself,
	onMac,
	type Rectangle,
} from "@/components/data-grid/cell-range";
import { toTsv, writeClipboard } from "@/components/data-grid/clipboard";
import { columnId, type DataGridColumn } from "@/components/data-grid/columns";
import { guardFormula } from "@/components/data-grid/formula-guard";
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

// Each this many pixels the pointer is past the rows adds a row a frame to a held drag.
const SCROLL_STEP = 16;

// Tab is absent: it moves within a range of more than one cell.
const NAVIGATION_KEYS = new Set(["Home", "End", "PageUp", "PageDown"]);

// Past any edge; `extendBy` clamps it to the last row or column.
const FAR = Number.MAX_SAFE_INTEGER;

function pageRows(grid: GridApi): number {
	const { top, bottom } = grid.getVerticalPixelRange();
	const height = grid.getDisplayedRowAtIndex(0)?.rowHeight ?? 0;
	return height > 0 ? Math.max(1, Math.floor((bottom - top) / height)) : 1;
}

// How far a key held with Shift extends the range, as in a spreadsheet: Cmd/Ctrl takes
// an arrow to the edge, and Home or End to the first or last cell rather than the row's.
function extentOf(
	grid: GridApi,
	key: string,
	command: boolean,
): Step | undefined {
	const arrow = ARROWS[key];
	if (arrow !== undefined)
		return command ? { rows: arrow.rows * FAR, cols: arrow.cols * FAR } : arrow;
	if (key === "Home" || key === "End") {
		const edge = key === "Home" ? -FAR : FAR;
		return { rows: command ? edge : 0, cols: edge };
	}
	if (!command && (key === "PageUp" || key === "PageDown"))
		return { rows: (key === "PageUp" ? -1 : 1) * pageRows(grid), cols: 0 };
	return undefined;
}

// A column with no value, such as the checkbox column or one of buttons, holds
// nothing to copy or set.
export function takesRange(column: Column): boolean {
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

export function typingIn(target: EventTarget | null): boolean {
	return (
		target instanceof Element &&
		target.closest(
			"input:not([type=checkbox]), textarea, select, [contenteditable=true]",
		) !== null
	);
}

export function inCell(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest(".ag-cell") !== null;
}

function awayFromCells(target: EventTarget | null): boolean {
	return (
		target instanceof Element &&
		(target.closest(".ag-cell") === null || typingIn(target))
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

type DetailRow<TRow> = ((row: TRow) => boolean) | undefined;

const isDetail = <TRow>(
	api: GridApi<TRow>,
	id: string,
	detailRow: DetailRow<TRow>,
) => {
	const data = api.getRowNode(id)?.data;
	return detailRow !== undefined && data !== undefined && detailRow(data);
};

// The rows a write reaches, which pass a detail row by.
function writable<TRow>(
	api: GridApi<TRow>,
	range: CellRange | undefined,
	detailRow: DetailRow<TRow>,
): CellRange | undefined {
	if (range === undefined || detailRow === undefined) return range;
	const rowIds = range.rowIds.filter((id) => !isDetail(api, id, detailRow));
	return rowIds.length === 0 ? undefined : { ...range, rowIds };
}

function shownFrom<TRow>(
	api: GridApi<TRow>,
	rowIndex: number,
	detailRow: DetailRow<TRow>,
): string[] {
	const ids: string[] = [];
	for (let index = rowIndex; index < api.getDisplayedRowCount(); index++) {
		const id = api.getDisplayedRowAtIndex(index)?.id;
		if (id !== undefined && !isDetail(api, id, detailRow)) ids.push(id);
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
		return guardFormula(
			column === null
				? colId
				: (api.getDisplayNameForColumn(column, "header") ?? colId),
		);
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
	onChange?: ((range: CellRange | undefined) => void) | undefined;
	detailRow?: (row: TRow) => boolean;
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
	onSpace,
	onChange,
	detailRow,
}: CellRangeOptions<TRow>) {
	const [store] = useState(() =>
		cellRangeStore(() => rangeColumnIds(api()), {
			idAt: (rowIndex) => api()?.getDisplayedRowAtIndex(rowIndex)?.id,
			indexOf: (rowId) => api()?.getRowNode(rowId)?.rowIndex ?? undefined,
		}),
	);
	const latest = useRef({
		columns,
		onCopied,
		onClear,
		onFillDown,
		onSpace,
		onChange,
		detailRow,
	});
	useLayoutEffect(() => {
		latest.current = {
			columns,
			onCopied,
			onClear,
			onFillDown,
			onSpace,
			onChange,
			detailRow,
		};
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
		let tabbing = false;
		let attached: HTMLElement | undefined;
		let pointerY: number | undefined;
		let frame: number | undefined;
		let told = "";
		// Escape ends the range but leaves the focused cell, which would otherwise be
		// reported in its place.
		let escaped = false;
		let focusedAt = "";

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
			installTab();
			if (repaintQueued.current) return;
			repaintQueued.current = true;
			setTimeout(() => {
				repaintQueued.current = false;
				const grid = api();
				if (grid === undefined || grid.isDestroyed()) return;
				grid.refreshCells({ force: true });
				report();
				const at = shown();
				const lit = at === undefined || at.allColumns ? NO_HEADS : at.colIds;
				if (lit.join("\n") !== litHeads) {
					litHeads = lit.join("\n");
					setHeads(lit);
				}
			});
		}

		// The grid asks again from each cell it passes over; one it would not stop on
		// hands the Tab back, or the walk could wrap round to where it began.
		function tabWithin({
			backwards,
			editing,
			previousCellPosition: previous,
			nextCellPosition,
		}: TabToNextCellParams<TRow>): CellPosition | boolean {
			const fallback = nextCellPosition ?? false;
			const grid = api();
			const range = grid === undefined ? undefined : rangeOf(grid, live());
			const rowId =
				previous.rowPinned == null
					? grid?.getDisplayedRowAtIndex(previous.rowIndex)?.id
					: undefined;
			if (grid === undefined || range === undefined || rowId === undefined)
				return fallback;
			const stops = ({ rowId, colId }: CellId) => {
				const node = grid.getRowNode(rowId);
				const column = grid.getColumn(colId);
				return (
					node !== undefined &&
					column !== null &&
					!column.isSuppressNavigable(node) &&
					(!editing || column.isCellEditable(node))
				);
			};
			const at = { rowId, colId: previous.column.getColId() };
			if (!stops(at)) return fallback;
			const next = nextInRange(range, at, backwards ? "left" : "right", stops);
			const rowIndex =
				next === undefined ? undefined : grid.getRowNode(next.rowId)?.rowIndex;
			const column =
				next === undefined ? undefined : grid.getColumn(next.colId);
			if (rowIndex == null || column == null) {
				// The focus leaves the range now; the grid reports it only later, and a
				// Delete pressed in between would clear the cells left behind.
				changed(store.clear());
				return fallback;
			}
			return { rowIndex, column, rowPinned: null };
		}

		// Only while a range of more than one cell is held, since the hook has no answer
		// that leaves the grid's own Tab at its edges as it was. Set at once, not in the
		// deferred repaint, so a Tab pressed straight after a change sees it.
		function installTab() {
			const grid = api();
			if (grid === undefined || grid.isDestroyed()) return;
			const at = store.rectangle();
			const wide =
				enabled &&
				at !== undefined &&
				at.colIds.length * (at.bottom - at.top + 1) > 1;
			if (wide === tabbing) return;
			tabbing = wide;
			grid.setGridOption("tabToNextCell", wide ? tabWithin : undefined);
		}

		function changed(moved: boolean) {
			pending = undefined;
			if (moved) {
				escaped = false;
				repaint();
			}
		}

		function report() {
			const grid = api();
			const tell = latest.current.onChange;
			if (tell === undefined || grid === undefined || grid.isDestroyed())
				return;
			const range = escaped ? undefined : reported(grid, shown());
			const key = range === undefined ? "" : JSON.stringify(range);
			if (key === told) return;
			told = key;
			tell(range);
		}

		function extendBy(grid: GridApi<TRow>, step: Step): boolean {
			const start = store.current()?.focus ?? focusedCoord(grid);
			const ids = rangeColumnIds(grid);
			if (start === undefined || !ids.includes(start.colId)) return false;
			const started = store.current() === undefined && store.startAt(start);
			const colIndex = ids.indexOf(start.colId) + step.cols;
			const colId =
				ids[Math.min(ids.length - 1, Math.max(0, colIndex))] ?? start.colId;
			const rowIndex = Math.min(
				grid.getDisplayedRowCount() - 1,
				Math.max(0, start.rowIndex + step.rows),
			);
			// After Shift/Ctrl+Space the moving corner sits at the far edge while the focus
			// stays put; following it on the axis the step leaves alone would jump there.
			const focused = focusedCoord(grid);
			const focusRow =
				step.rows !== 0 || focused === undefined ? rowIndex : focused.rowIndex;
			const focusCol =
				step.cols !== 0 || focused === undefined ? colId : focused.colId;
			grid.ensureIndexVisible(focusRow);
			grid.ensureColumnVisible(focusCol);
			changed(store.extendTo({ rowIndex, colId }) || started);
			grid.setFocusedCell(focusRow, focusCol);
			return true;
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

		// Shift+Space spans every column of the range's rows, Ctrl+Space every row of its
		// columns, keeping the anchor's side so a later Shift+Arrow grows the same way.
		function spanWhole(grid: GridApi<TRow>, whole: "rows" | "columns") {
			const ids = rangeColumnIds(grid);
			const focused = focusedCoord(grid);
			const held =
				store.current() ??
				(focused === undefined
					? undefined
					: { anchor: focused, focus: focused });
			const first = ids[0];
			const end = ids.at(-1);
			const lastRow = grid.getDisplayedRowCount() - 1;
			if (
				held === undefined ||
				!ids.includes(held.focus.colId) ||
				first === undefined ||
				end === undefined ||
				lastRow < 0
			) {
				return false;
			}
			const { anchor, focus } = held;
			const [from, to] =
				whole === "rows"
					? [
							{ rowIndex: anchor.rowIndex, colId: first },
							{ rowIndex: focus.rowIndex, colId: end },
						]
					: [
							{ rowIndex: 0, colId: anchor.colId },
							{ rowIndex: lastRow, colId: focus.colId },
						];
			store.clear();
			store.startAt(from);
			store.extendTo(to);
			changed(true);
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

		let pending: readonly { rowId: string; colId: string }[] | undefined;

		function selectCells(
			grid: GridApi<TRow>,
			cells: readonly { rowId: string; colId: string }[],
		) {
			const ids = rangeColumnIds(grid);
			let top = Number.POSITIVE_INFINITY;
			let bottom = -1;
			let left = Number.POSITIVE_INFINITY;
			let right = -1;
			const held = new Set<string>();
			for (const { rowId, colId } of cells) {
				const rowIndex = grid.getRowNode(rowId)?.rowIndex;
				const position = ids.indexOf(colId);
				if (rowIndex == null || position < 0) {
					changed(store.clear());
					return;
				}
				top = Math.min(top, rowIndex);
				bottom = Math.max(bottom, rowIndex);
				left = Math.min(left, position);
				right = Math.max(right, position);
				held.add(`${rowIndex}:${colId}`);
			}
			const first = ids[left];
			const last = ids[right];
			if (bottom < 0 || first === undefined || last === undefined) {
				changed(store.clear());
				return;
			}
			// A detail row a write passed by lies inside the rectangle but holds none of its
			// cells.
			let rows = 0;
			for (let index = top; index <= bottom; index++) {
				const id = grid.getDisplayedRowAtIndex(index)?.id;
				if (id === undefined || !isDetail(grid, id, latest.current.detailRow))
					rows++;
			}
			if (held.size !== rows * (right - left + 1)) {
				changed(store.clear());
				return;
			}
			store.clear();
			store.startAt({ rowIndex: top, colId: first });
			store.extendTo({ rowIndex: bottom, colId: last });
			grid.ensureIndexVisible(bottom);
			grid.ensureColumnVisible(last);
			grid.setFocusedCell(bottom, last);
			repaint();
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

		function copyRange(grid: GridApi<TRow>, headers: boolean) {
			const at = copied(grid, headers);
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
			// On a Mac Ctrl+click is the secondary click, whose menu acts on the range.
			const secondary = onMac() && event.ctrlKey && !event.metaKey;
			if (
				event.button !== 0 ||
				secondary ||
				coord === undefined ||
				grid === undefined
			) {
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

		// Outside the range the pressed cell becomes the range, as in a spreadsheet; the
		// answer is whether the press landed on a cell a range can hold.
		function pressCell(event: Event): boolean {
			const grid = api();
			const coord = rangeCell(event);
			if (grid === undefined || coord === undefined) return false;
			const at = live();
			const inside =
				at !== undefined &&
				coord.rowIndex >= at.top &&
				coord.rowIndex <= at.bottom &&
				at.columns.has(coord.colId);
			if (!inside) {
				grid.setFocusedCell(coord.rowIndex, coord.colId);
				changed(store.startAt(coord));
			}
			return true;
		}

		// Off the range's columns the event stops here, so the menu around the grid
		// never opens.
		function onContextMenu(event: MouseEvent) {
			if (!pressCell(event)) event.stopPropagation();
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
			const extent = event.shiftKey
				? extentOf(grid, event.key, command)
				: undefined;
			const {
				onClear: clear,
				onFillDown: fillDown,
				onSpace: space,
			} = latest.current;
			// A single cell's Space is the cell's own, as a true/false cell flips with it,
			// and the tick column's is the row's tick.
			const colId = cellCoordFromEvent(event)?.colId;
			const column = colId === undefined ? undefined : grid.getColumn(colId);
			const spaced =
				space !== undefined &&
				!command &&
				event.key === " " &&
				onCellItself(event.target) &&
				column !== undefined &&
				column !== null &&
				takesRange(column)
					? writable(grid, rangeOf(grid, live()), latest.current.detailRow)
					: undefined;
			let handled: boolean;
			if (
				event.key === " " &&
				command &&
				event.shiftKey &&
				onCellItself(event.target)
			) {
				handled = selectAll(grid);
			} else if (
				event.key === " " &&
				(command || event.shiftKey) &&
				onCellItself(event.target)
			) {
				handled = spanWhole(grid, command ? "columns" : "rows");
			} else if (command && key === "a") {
				handled = selectAll(grid);
			} else if (command && key === "c") {
				handled = event.shiftKey && copyRange(grid, true);
			} else if (command && key === "d") {
				// The key is kept from the browser, whose own use is to bookmark the page,
				// even where the range holds only detail rows a fill passes by.
				const shown = reported(grid, live());
				const range = writable(grid, shown, latest.current.detailRow);
				handled = fillDown !== undefined && shown !== undefined;
				if (range !== undefined && range.rowIds.length > 1) fillDown?.(range);
			} else if (
				!command &&
				(event.key === "Delete" || event.key === "Backspace")
			) {
				const range = writable(
					grid,
					reported(grid, live()),
					latest.current.detailRow,
				);
				handled = clear !== undefined && range !== undefined;
				if (handled && range !== undefined) clear?.(range);
			} else if (
				spaced !== undefined &&
				spaced.rowIds.length * spaced.colIds.length > 1
			) {
				handled = space?.(spaced) === true;
			} else if (extent !== undefined && extendBy(grid, extent)) {
				handled = true;
			} else {
				if (
					event.key === "Escape" ||
					step !== undefined ||
					NAVIGATION_KEYS.has(event.key) ||
					(event.key === "Tab" && !tabbing)
				) {
					const wide = reported(grid, live());
					// An Escape that clears a range is the range's, not a page's around it.
					if (
						event.key === "Escape" &&
						wide !== undefined &&
						wide.rowIds.length * wide.colIds.length > 1
					)
						event.preventDefault();
					changed(store.clear());
					if (event.key === "Escape") {
						escaped = true;
						report();
					}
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
			editing(): boolean {
				return (api()?.getEditingCells().length ?? 0) > 0;
			},
			// A corner's row or column that is no longer shown, or rows that a re-sort has
			// moved into or out of the range, end it; rows or columns added or removed
			// around it move its highlight.
			shownChanged() {
				cached = null;
				const cells = pending;
				pending = undefined;
				const grid = api();
				if (cells !== undefined && grid !== undefined) selectCells(grid, cells);
				else if (store.lost()) changed(store.clear());
				else if (store.current() !== undefined) repaint();
				report();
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
				const now = focused === undefined ? "" : JSON.stringify(focused);
				if (now !== focusedAt) {
					focusedAt = now;
					escaped = false;
				}
				report();
			},
			copy(headers: boolean) {
				const grid = api();
				if (grid !== undefined) copyRange(grid, headers);
			},
			// The range, or else the focused cell: what the menu copies.
			current(): CellRange | undefined {
				const grid = api();
				return grid === undefined ? undefined : reported(grid, live());
			},
			// What the menu's writes reach of it, which passes detail rows by.
			writableCurrent(): CellRange | undefined {
				const grid = api();
				return grid === undefined
					? undefined
					: writable(grid, reported(grid, live()), latest.current.detailRow);
			},
			// Whether a paste would land on a lone detail row, which takes none.
			anchoredOnDetail(): boolean {
				const grid = api();
				if (grid === undefined) return false;
				const range = reported(grid, live());
				const { detailRow: detail } = latest.current;
				return (
					range !== undefined &&
					range.rowIds.length > 0 &&
					range.rowIds.every((id) => isDetail(grid, id, detail))
				);
			},
			// A menu opened by a long press has no contextmenu event for the grid's own
			// listener to answer, so it presses the cell the same way.
			press: pressCell,
			pasteTarget(): PasteTarget | undefined {
				const grid = api();
				if (grid === undefined) return undefined;
				const at = live();
				const { detailRow: detail } = latest.current;
				const range = writable(grid, rangeOf(grid, at), detail);
				// A range that starts on a detail row is anchored on the first row it keeps.
				const top =
					range === undefined
						? undefined
						: grid.getRowNode(range.rowIds[0] ?? "")?.rowIndex;
				const start =
					range === undefined || at === undefined || top == null
						? focusedCoord(grid)
						: { rowIndex: top, colId: range.colIds[0] ?? "" };
				const rowId =
					start === undefined
						? undefined
						: grid.getDisplayedRowAtIndex(start.rowIndex)?.id;
				const ids = rangeColumnIds(grid);
				// A paste anchored on a detail row has nowhere of its own to land.
				if (
					start === undefined ||
					rowId === undefined ||
					!ids.includes(start.colId) ||
					isDetail(grid, rowId, detail)
				) {
					return undefined;
				}
				return {
					at: { rowId, colId: start.colId },
					rows: shownFrom(grid, start.rowIndex, detail),
					columns: ids.slice(ids.indexOf(start.colId)),
					range,
				};
			},
			// Whether the rows and columns the cells use still sit side by side from the
			// target's anchor, in the order it took them.
			shows(
				{ at, rows, columns }: PasteTarget,
				cells: readonly { rowId: string; colId: string }[],
			): boolean {
				const grid = api();
				const top = grid?.getRowNode(at.rowId)?.rowIndex;
				if (grid === undefined || top == null) return false;
				const ids = rangeColumnIds(grid);
				const left = ids.indexOf(at.colId);
				const rowsUsed = new Set(cells.map(({ rowId }) => rowId));
				const columnsUsed = new Set(cells.map(({ colId }) => colId));
				const now = shownFrom(grid, top, latest.current.detailRow);
				return (
					left >= 0 &&
					rows
						.slice(0, rowsUsed.size)
						.every((rowId, index) => now[index] === rowId) &&
					columns
						.slice(0, columnsUsed.size)
						.every((colId, index) => ids[left + index] === colId)
				);
			},
			// The smallest rectangle round these cells, with its bottom-right corner,
			// the moving one, scrolled into view and focused; no cells, or no write,
			// ends the range. Cells of a write may sit at positions the grid has yet to
			// apply, so the next model update selects again, unless the range changes
			// first.
			select(
				cells: readonly { rowId: string; colId: string }[],
				wrote: boolean,
			) {
				const grid = api();
				if (!grid) return;
				if (cells.length === 0 || !wrote) {
					pending = undefined;
					changed(store.clear());
					return;
				}
				selectCells(grid, cells);
				pending = cells;
			},
			// The selected rectangle alone, never the focused cell in its place.
			selected(): CellRange | undefined {
				const grid = api();
				return grid === undefined ? undefined : rangeOf(grid, shown());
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
				element.addEventListener("contextmenu", onContextMenu);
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
					element.removeEventListener("contextmenu", onContextMenu);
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
