import type {
	AgEventListener,
	AgPublicEventType,
	CellEditingStartedEvent,
	Column,
	GridApi,
	IRowNode,
} from "ag-grid-community";
import type { CustomCellEditorProps } from "ag-grid-react";
import {
	type ComponentType,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { nextInRange } from "@/components/data-grid/cell-range";
import type { CellRange } from "@/components/data-grid/use-cell-range";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row. `close` returns focus to the cell, even from a portal the
// editor opened, or to the cell below or above it, as Enter and Shift+Enter do in a
// spreadsheet (see `enterMove`); past the first or last row it stays. Inside a range of
// more than one cell it moves within the range, wrapping on to the next column. An editor that
// has just written an edit passes `kept`, so the focus follows a re-sort that edit
// causes. An edit that gives its row a new ID ends a Tab itself, passing `next` or
// `previous` with `kept`: the grid's own Tab would move on in the row that goes. It
// opens over its cell, whose size `cell` gives, so an editor that fills it reads as the
// cell itself.
export interface DataGridEditorProps<TRow> {
	row: TRow;
	colId: string;
	close: (move?: EditorMove | TabMove, kept?: KeptEdit<TRow>) => void;
	cell: { width: number; height: number };
	// While its cell is scrolled out of the grid's view, the editor is hidden and takes
	// no pointer, keeping its focus and text; a portal it opens must hide with it.
	hidden: boolean;
	// The selected range, when it holds this cell.
	range: CellRange | undefined;
	// The character typed over the selected cell to start the edit, which replaces its
	// value; absent when Enter, F2 or a double-click opened it.
	typed?: string;
}

export type EditorMove = "down" | "up";

export type TabMove = "next" | "previous";

// How the grid knows an edit's own update has arrived: the row then passes `landed`,
// which must tell the edited row from another that reaches the same values. An edit
// that gives the row a new ID names it in `rowId`, as a rename can. `settled`, where the
// edit can be refused, answers whether it was kept once it is stored or refused.
export interface KeptEdit<TRow> {
	landed: (row: TRow) => boolean;
	rowId?: string;
	settled?: Promise<boolean>;
}

export function enterMove(event: {
	shiftKey: boolean;
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
}): EditorMove | undefined {
	if (event.altKey || event.ctrlKey || event.metaKey) return undefined;
	return event.shiftKey ? "up" : "down";
}

export interface EditorContext {
	selected: () => CellRange | undefined;
}

// The grid ends a popup edit on a mousedown outside it unless an ancestor of the target
// has this class, so a portal an editor opens, such as a popover, must carry it.
export const editorPortalClass = "ag-custom-component-popup";

// The grid wraps an open popup editor in an element with this class and role="dialog",
// though it is the cell being edited, not a dialog.
export const editorPopupClass = "ag-popup-editor";

/**
 * Whether an event comes from one of the grid's popups, a filter or an editor, which
 * closes itself on an Escape that reaches the document. A modal hosting the popups
 * leaves that Escape to it.
 */
export const inGridPopup = (target: EventTarget | null) =>
	target instanceof Element && target.closest(".ag-popup") !== null;

// Ends the open popup editor, which commits what it holds, and returns false, ending
// nothing, when the editor refuses what it holds. A popup lives outside the viewports
// whose focus loss commits an edit, so a shortcut from outside the grid calls this
// first.
const open = new Set<() => void>();
const guards = new Set<() => boolean>();
const closing = new Set<() => void>();
export const hasPopupEdit = () => open.size > 0;
export const endPopupEdit = (): boolean => {
	for (const accepts of [...guards]) if (!accepts()) return false;
	for (const stop of [...open]) stop();
	return true;
};

/**
 * Resolves once no popup editor is open, after the commits the editors make as they
 * unmount. The grid ends an edit at once, but React unmounts the editor tasks later
 * where a non-discrete event, such as a message from another tab, ended it.
 */
export const popupEditsEnded = (): Promise<void> =>
	open.size === 0
		? Promise.resolve()
		: new Promise((resolve) => closing.add(resolve));

// A microtask on, after the whole unmount, and after an effect that re-runs with a new
// `stopEditing` has added it back.
const tellClosed = () =>
	queueMicrotask(() => {
		if (open.size > 0) return;
		for (const resolve of [...closing]) resolve();
		closing.clear();
	});

// An editor that can refuse its text registers here; `accepts` shows why when it does.
export function usePopupEditGuard(accepts: () => boolean) {
	const latest = useRef(accepts);
	useLayoutEffect(() => {
		latest.current = accepts;
	}, [accepts]);
	useEffect(() => {
		const guard = () => latest.current();
		guards.add(guard);
		return () => void guards.delete(guard);
	}, []);
}

export function PopupEditor<TRow>({
	api,
	node,
	data,
	stopEditing,
	colDef,
	column,
	eGridCell,
	eventKey,
	context,
}: CustomCellEditorProps<TRow, unknown, EditorContext | undefined>) {
	useEffect(() => {
		open.add(stopEditing);
		return () => {
			open.delete(stopEditing);
			tellClosed();
		};
	}, [stopEditing]);
	// The grid loses count of where its popup belongs when the cell slides under it.
	useLayoutEffect(() => {
		api.setGridOption("animateRows", false);
		return () => {
			if (!api.isDestroyed())
				api.setGridOption("animateRows", api.getEditingCells().length === 0);
		};
	}, [api]);
	const hidden = useHiddenOutOfView(api, node, column, eGridCell);
	const Editor = (
		colDef.cellEditorParams as {
			editor: ComponentType<DataGridEditorProps<TRow>>;
		}
	).editor;
	const colId = column.getColId();
	const selected = context?.selected();
	const holds =
		selected !== undefined &&
		node.id !== undefined &&
		selected.rowIds.includes(node.id) &&
		selected.colIds.includes(colId);
	return (
		<Editor
			row={data}
			colId={colId}
			range={holds ? selected : undefined}
			typed={eventKey?.length === 1 ? eventKey : undefined}
			close={(move, kept) => {
				const at = node.rowIndex;
				const before = node.data;
				const range = context?.selected();
				stopEditing();
				if (at === null) return;
				if (move === "next" || move === "previous") {
					tabFrom(api, node, column, move, kept, before, eGridCell);
					return;
				}
				const inRange =
					move === undefined || node.id === undefined || range === undefined
						? undefined
						: nextInRange(range, { rowId: node.id, colId }, move);
				const toColumn =
					(inRange === undefined ? null : api.getColumn(inRange.colId)) ??
					column;
				const step =
					move === undefined || node.rowPinned ? 0 : move === "down" ? 1 : -1;
				const to =
					inRange === undefined
						? step === 0
							? node
							: (api.getDisplayedRowAtIndex(at + step) ?? node)
						: (api.getRowNode(inRange.rowId) ?? node);
				const stays = to === node && toColumn === column;
				if (!stays || !eGridCell.contains(document.activeElement))
					focusCell(api, to, toColumn);
				if (kept !== undefined && before !== undefined && !kept.landed(before))
					followKept(
						api,
						node,
						kept,
						stays ? undefined : to,
						toColumn,
						eGridCell.closest(".ag-root-wrapper"),
					);
			}}
			cell={{ width: column.getActualWidth(), height: eGridCell.offsetHeight }}
			hidden={hidden}
		/>
	);
}

// The popup follows its cell, which can scroll out of the grid's viewport, or under its
// pinned columns, while it is still rendered, and would then draw over the header, those
// columns and the page around the grid. It hides there instead, keeping its focus and
// text, so an edit it refuses stays open; a key, or a press it refuses (marking its text
// invalid), scrolls its cell back.
function useHiddenOutOfView<TRow>(
	api: GridApi<TRow>,
	node: IRowNode<TRow>,
	column: Column,
	cell: HTMLElement,
) {
	const [hidden, setHidden] = useState(false);
	useEffect(() => {
		const popup = () => {
			const id = cell.getAttribute("aria-owns");
			return id === null ? null : document.getElementById(id);
		};
		let out = false;
		const place = () => {
			const outside = outOfView(cell);
			const element = popup();
			if (outside === out || element === null) return;
			out = outside;
			element.style.opacity = out ? "0" : "";
			element.style.pointerEvents = out ? "none" : "";
			setHidden(out);
		};
		const reveal = () => {
			if (!out || popup()?.isConnected !== true) return;
			api.ensureNodeVisible(node);
			api.ensureColumnVisible(column);
			place();
		};
		let pressed: ReturnType<typeof setTimeout> | undefined;
		// After the editor has had the press and shown why it refuses it.
		const afterPress = () => {
			if (!out) return;
			clearTimeout(pressed);
			pressed = setTimeout(() => {
				if (popup()?.querySelector("[aria-invalid=true]")) reveal();
			});
		};
		// A native listener sees the scroll in the frame it happens; the grid's event
		// can come a frame later.
		const root = cell.closest(".ag-root-wrapper");
		const scrolled = { capture: true, passive: true } as const;
		root?.addEventListener("scroll", place, scrolled);
		api.addEventListener("bodyScroll", place);
		api.addEventListener("gridSizeChanged", place);
		// Rows that come or go above it move its cell without a scroll.
		api.addEventListener("modelUpdated", place);
		window.addEventListener("keydown", reveal, true);
		window.addEventListener("pointerdown", afterPress, true);
		return () => {
			clearTimeout(pressed);
			root?.removeEventListener("scroll", place, scrolled);
			api.removeEventListener("bodyScroll", place);
			api.removeEventListener("gridSizeChanged", place);
			api.removeEventListener("modelUpdated", place);
			window.removeEventListener("keydown", reveal, true);
			window.removeEventListener("pointerdown", afterPress, true);
		};
	}, [api, node, column, cell]);
	return hidden;
}

const PINNED = [".ag-grid-pinned-left-cells", ".ag-grid-pinned-right-cells"];

// Whether a cell lies wholly outside the part of the grid that shows rows, which for a
// cell that scrolls sideways excludes its row's pinned cells. A grid not laid out, as in
// jsdom, measures nothing and shows every cell.
function outOfView(cell: Element) {
	const root = cell.closest(".ag-root");
	const view = root
		?.querySelector(".ag-grid-viewport")
		?.getBoundingClientRect();
	if (view === undefined || view.height === 0) return false;
	const header = root?.querySelector(".ag-header")?.getBoundingClientRect();
	const top = Math.max(view.top, header?.bottom ?? view.top);
	let { left, right } = view;
	const row = cell.closest(".ag-row");
	if (row !== null && cell.closest(PINNED.join(",")) === null) {
		const [start, end] = PINNED.map((each) => {
			const box = row.querySelector(each)?.getBoundingClientRect();
			return box === undefined || box.width === 0 ? undefined : box;
		});
		left = Math.max(left, start?.right ?? left);
		right = Math.min(right, end?.left ?? right);
	}
	const at = cell.getBoundingClientRect();
	return (
		at.bottom <= top ||
		at.top >= view.bottom ||
		at.right <= left ||
		at.left >= right
	);
}

// How long a Tab waits for its edit's own update before giving up the move.
const TAB_WAIT_MS = 2000;

// Tab from the cell once the edit's own update has arrived and been kept, editing the
// next cell as the grid's own Tab does. The grid starts an edit only once the cell is
// drawn, which a row that has just arrived is not, and Tab moves on from an edit only
// once it has started. Until then the grid's keys are swallowed: one would start an edit
// in the row that is going. Escape gives up the move.
function tabFrom<TRow>(
	api: GridApi<TRow>,
	node: IRowNode<TRow>,
	column: Column,
	move: TabMove,
	kept: KeptEdit<TRow> | undefined,
	before: TRow | undefined,
	cell: HTMLElement,
) {
	const root = cell.closest(".ag-root-wrapper");
	let over = false;
	const cleanups: (() => void)[] = [];
	const end = () => {
		if (over) return;
		over = true;
		for (const cleanup of cleanups) cleanup();
	};
	const listen = <T extends AgPublicEventType>(
		type: T,
		listener: AgEventListener<TRow, unknown, T>,
	) => {
		api.addEventListener(type, listener);
		cleanups.push(() => {
			if (!api.isDestroyed()) api.removeEventListener(type, listener);
		});
	};
	const swallow = (event: KeyboardEvent) => {
		if (
			!(event.target instanceof Node) ||
			root?.contains(event.target) !== true
		)
			return;
		event.preventDefault();
		event.stopImmediatePropagation();
		if (event.key === "Escape") end();
	};
	window.addEventListener("keydown", swallow, true);
	cleanups.push(() => window.removeEventListener("keydown", swallow, true));
	const timer = setTimeout(end, TAB_WAIT_MS);
	cleanups.push(() => clearTimeout(timer));
	listen("gridPreDestroyed", end);

	const at = (row: IRowNode<TRow>) => {
		const focused = api.getFocusedCell();
		return (
			focused !== null &&
			focused.column === column &&
			focused.rowIndex === row.rowIndex &&
			(focused.rowPinned ?? null) === (row.rowPinned ?? null)
		);
	};
	const tab = (row: IRowNode<TRow>) => {
		if (over) return;
		const active = document.activeElement;
		if (
			row.rowIndex === null ||
			api.getFocusedCell()?.column !== column ||
			(active !== document.body && root?.contains(active) !== true)
		) {
			end();
			return;
		}
		focusCell(api, row, column);
		if (!column.isCellEditable(row)) {
			end();
			return;
		}
		listen("cellEditingStarted", (event: CellEditingStartedEvent<TRow>) => {
			if (over) return;
			const editing = api
				.getEditingCells()
				.some(
					(each) =>
						each.state === "editing" &&
						each.rowIndex === row.rowIndex &&
						each.colId === column.getColId(),
				);
			const ours =
				event.node === row && event.column === column && at(row) && editing;
			end();
			if (!ours) return;
			const moved =
				move === "next" ? api.tabToNextCell() : api.tabToPreviousCell();
			if (!moved) api.stopEditing();
		});
		listen("cellFocused", () => {
			if (!at(row)) end();
		});
		api.startEditingCell({
			rowIndex: row.rowIndex,
			colKey: column,
			rowPinned: row.rowPinned,
		});
	};

	focusCell(api, node, column);
	if (kept === undefined || before === undefined || kept.landed(before)) {
		tab(node);
		return;
	}
	let arrived: IRowNode<TRow> | undefined;
	let confirmed = kept.settled === undefined;
	void kept.settled?.then((ok) => {
		if (!ok) {
			end();
			return;
		}
		confirmed = true;
		if (arrived !== undefined) tab(arrived);
	}, end);
	cleanups.push(
		followKept(api, node, kept, undefined, column, root, {
			arrive: (row) => {
				arrived = row;
				if (confirmed) tab(row);
			},
			superseded: end,
		}),
	);
}

const focusCell = <TRow,>(
	api: GridApi<TRow>,
	row: IRowNode<TRow>,
	column: Column,
) => {
	if (row.rowIndex === null) return;
	api.ensureIndexVisible(row.rowIndex);
	api.ensureColumnVisible(column);
	api.setFocusedCell(row.rowIndex, column, row.rowPinned);
};

/**
 * Puts the grid's focused cell back on the cell being edited. The grid holds it as a row
 * index, which rows that come, go or move leave on another row, and Tab starts from it.
 */
export function focusEditedCell<TRow>(api: GridApi<TRow>) {
	const edited = api.getEditingCells().find(({ state }) => state === "editing");
	const focused = api.getFocusedCell();
	if (
		edited === undefined ||
		edited.rowIndex === null ||
		focused === null ||
		(focused.rowIndex === edited.rowIndex &&
			focused.column.getColId() === edited.colId &&
			(focused.rowPinned ?? null) === (edited.rowPinned ?? null))
	)
		return;
	// Suppressed, as the grid would otherwise take browser focus from the editor.
	api.setGridOption("suppressCellFocus", true);
	api.setFocusedCell(edited.rowIndex, edited.colId, edited.rowPinned);
	api.setGridOption("suppressCellFocus", false);
}

// The edit just kept can re-sort the rows, or filter its own row out, once its own
// update arrives, after the focus has moved, and the grid's focus follows an index, so
// it is set again on the row then: the row below or above, or, where the focus stays,
// the edited row or the row that replaces it. Any other update leaves it waiting, a
// removed row among them; a focus moved since, a sort or a filter ends the wait.
const SUPERSEDED = [
	"cellFocused",
	"headerFocused",
	"sortChanged",
	"filterChanged",
] as const;

// A Tab's wait ends only when the focus moves: it finds its row by `landed` wherever a
// sort or filter puts it, and a rename can change the row filter.
const TAB_SUPERSEDED = ["cellFocused", "headerFocused"] as const;

function followKept<TRow>(
	api: GridApi<TRow>,
	edited: IRowNode<TRow>,
	kept: KeptEdit<TRow>,
	next: IRowNode<TRow> | undefined,
	column: Column,
	root: Element | null,
	tab?: {
		arrive: (row: IRowNode<TRow>) => void;
		superseded: () => void;
	},
): () => void {
	const landed = (row: IRowNode<TRow> | undefined) =>
		row !== undefined && row.data !== undefined && kept.landed(row.data)
			? row
			: undefined;
	const types = tab === undefined ? SUPERSEDED : TAB_SUPERSEDED;
	// The grid queues its events, so a listener it has removed can still be called.
	let over = false;
	const done = () => {
		over = true;
		if (api.isDestroyed()) return;
		api.removeEventListener("modelUpdated", settled);
		for (const type of types) api.removeEventListener(type, supersede);
	};
	const supersede = () => {
		if (over) return;
		done();
		tab?.superseded();
	};
	const settled = () => {
		if (over) return;
		const at =
			landed(edited) ??
			(kept.rowId === undefined
				? undefined
				: landed(api.getRowNode(kept.rowId)));
		if (at === undefined) return;
		done();
		if (tab !== undefined) {
			tab.arrive(at);
			return;
		}
		const row = next?.rowIndex != null ? next : at;
		const focused = api.getFocusedCell();
		const active = document.activeElement;
		if (
			focused?.column === column &&
			(focused.rowIndex !== row.rowIndex || !root?.contains(active)) &&
			(active === document.body || root?.contains(active))
		)
			focusCell(api, row, column);
	};
	api.addEventListener("modelUpdated", settled);
	for (const type of types) api.addEventListener(type, supersede);
	return done;
}
