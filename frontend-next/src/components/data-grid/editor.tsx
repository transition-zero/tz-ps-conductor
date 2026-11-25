import type { CustomCellEditorProps } from "ag-grid-react";
import { type ComponentType, useEffect, useLayoutEffect, useRef } from "react";
import type { CellRange } from "@/components/data-grid/use-cell-range";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row. `close` returns focus to the cell, even from a portal the
// editor opened, or with "down" to the cell below it, as Enter does in a spreadsheet;
// on the last row it stays. It opens over its cell, whose size `cell` gives, so an
// editor that fills it reads as the cell itself.
export interface DataGridEditorProps<TRow> {
	row: TRow;
	colId: string;
	close: (move?: "down") => void;
	cell: { width: number; height: number };
	// The selected range, when it holds this cell.
	range: CellRange | undefined;
	// The character typed over the selected cell to start the edit, which replaces its
	// value; absent when Enter, F2 or a double-click opened it.
	typed?: string;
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
				if (move === "down" && at + 1 < api.getDisplayedRowCount()) {
					api.ensureIndexVisible(at + 1);
					api.setFocusedCell(at + 1, column);
				} else if (!eGridCell.contains(document.activeElement))
					api.setFocusedCell(at, column, node.rowPinned);
			}}
			cell={{ width: column.getActualWidth(), height: eGridCell.offsetHeight }}
		/>
	);
}
