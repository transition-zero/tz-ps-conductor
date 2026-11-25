import type { Column, GridApi, IRowNode } from "ag-grid-community";
import type { CustomCellEditorProps } from "ag-grid-react";
import { type ComponentType, useEffect, useLayoutEffect, useRef } from "react";
import type { CellRange } from "@/components/data-grid/use-cell-range";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row. `close` returns focus to the cell, even from a portal the
// editor opened, or to the cell below or above it, as Enter and Shift+Enter do in a
// spreadsheet (see `enterMove`); past the first or last row it stays. It opens over its
// cell, whose size `cell` gives, so an editor that fills it reads as the cell itself.
export interface DataGridEditorProps<TRow> {
	row: TRow;
	colId: string;
	close: (move?: EditorMove) => void;
	cell: { width: number; height: number };
	// The selected range, when it holds this cell.
	range: CellRange | undefined;
	// The character typed over the selected cell to start the edit, which replaces its
	// value; absent when Enter, F2 or a double-click opened it.
	typed?: string;
}

export type EditorMove = "down" | "up";

/** Where Enter that keeps an edit moves: Shift goes up, Alt, Ctrl or Cmd stay put. */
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
export const hasPopupEdit = () => open.size > 0;
export const endPopupEdit = (): boolean => {
	for (const accepts of [...guards]) if (!accepts()) return false;
	for (const stop of [...open]) stop();
	return true;
};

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
		return () => void open.delete(stopEditing);
	}, [stopEditing]);
	useHiddenOutOfView(api, node, column, eGridCell);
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
			close={(move) => {
				const at = node.rowIndex;
				stopEditing();
				if (at === null) return;
				const step =
					move === undefined || node.rowPinned ? 0 : move === "down" ? 1 : -1;
				const to =
					step === 0 ? node : (api.getDisplayedRowAtIndex(at + step) ?? node);
				const stays = to === node;
				focusRow(
					api,
					node,
					to,
					column,
					eGridCell.closest(".ag-root-wrapper"),
					!stays || !eGridCell.contains(document.activeElement),
				);
			}}
			cell={{ width: column.getActualWidth(), height: eGridCell.offsetHeight }}
		/>
	);
}

// The popup follows its cell, which can scroll out of the grid's viewport while it is
// still rendered, and would then draw over the header and the page around the grid. It
// hides there instead, keeping its focus and text, so an edit it refuses stays open; a
// key, or a press it refuses (marking its text invalid), scrolls its cell back.
function useHiddenOutOfView<TRow>(
	api: GridApi<TRow>,
	node: IRowNode<TRow>,
	column: Column,
	cell: HTMLElement,
) {
	useEffect(() => {
		const popup = () => {
			const id = cell.getAttribute("aria-owns");
			return id === null ? null : document.getElementById(id);
		};
		let hidden = false;
		const place = () => {
			const outside = outOfView(cell);
			const element = popup();
			if (outside === hidden || element === null) return;
			hidden = outside;
			element.style.opacity = hidden ? "0" : "";
			element.style.pointerEvents = hidden ? "none" : "";
		};
		const reveal = () => {
			if (!hidden || popup()?.isConnected !== true) return;
			api.ensureNodeVisible(node);
			api.ensureColumnVisible(column);
		};
		let pressed: ReturnType<typeof setTimeout> | undefined;
		// After the editor has had the press and shown why it refuses it.
		const afterPress = () => {
			pressed = setTimeout(() => {
				if (popup()?.querySelector("[aria-invalid=true]")) reveal();
			});
		};
		api.addEventListener("bodyScroll", place);
		window.addEventListener("keydown", reveal, true);
		window.addEventListener("pointerdown", afterPress, true);
		return () => {
			clearTimeout(pressed);
			api.removeEventListener("bodyScroll", place);
			window.removeEventListener("keydown", reveal, true);
			window.removeEventListener("pointerdown", afterPress, true);
		};
	}, [api, node, column, cell]);
}

// Whether a cell lies wholly outside the part of the grid that shows rows. A grid not
// laid out, as in jsdom, measures nothing and shows every cell.
function outOfView(cell: Element) {
	const root = cell.closest(".ag-root");
	const view = root
		?.querySelector(".ag-grid-viewport")
		?.getBoundingClientRect();
	if (view === undefined || view.height === 0) return false;
	const header = root?.querySelector(".ag-header")?.getBoundingClientRect();
	const top = Math.max(view.top, header?.bottom ?? view.top);
	const at = cell.getBoundingClientRect();
	return (
		at.bottom <= top ||
		at.top >= view.bottom ||
		at.right <= view.left ||
		at.left >= view.right
	);
}

// The edit just kept can re-sort the rows once its row's update arrives, after the
// focus has moved, and the grid's focus follows an index, so it is set again on the row
// itself then. Another row's update leaves it waiting; a focus moved since, a sort or a
// filter ends the wait, which an edit that changed nothing never sees end otherwise.
const SUPERSEDED = [
	"cellFocused",
	"headerFocused",
	"sortChanged",
	"filterChanged",
] as const;

function focusRow<TRow>(
	api: GridApi<TRow>,
	edited: IRowNode<TRow>,
	row: IRowNode<TRow>,
	column: Column,
	root: Element | null,
	now: boolean,
) {
	const focus = () => {
		if (row.rowIndex === null) return;
		api.ensureIndexVisible(row.rowIndex);
		api.setFocusedCell(row.rowIndex, column, row.rowPinned);
	};
	if (now) focus();
	const value = () => api.getCellValue({ rowNode: edited, colKey: column });
	const before = value();
	const done = () => {
		api.removeEventListener("modelUpdated", settled);
		for (const type of SUPERSEDED) api.removeEventListener(type, done);
	};
	const settled = () => {
		// A row renamed by the edit leaves under its old id.
		if (edited.rowIndex !== null && Object.is(value(), before)) return;
		done();
		const focused = api.getFocusedCell();
		const active = document.activeElement;
		if (
			focused?.column === column &&
			focused.rowIndex !== row.rowIndex &&
			(active === document.body || root?.contains(active))
		)
			focus();
	};
	api.addEventListener("modelUpdated", settled);
	for (const type of SUPERSEDED) api.addEventListener(type, done);
}
