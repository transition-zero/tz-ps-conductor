import type { CustomCellEditorProps } from "ag-grid-react";
import type { ComponentType } from "react";
import type { CellRange } from "@/components/data-grid/use-cell-range";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row. `close` returns focus to the cell, even from a portal the
// editor opened. It opens over its cell, whose size `cell` gives, so an editor that
// fills it reads as the cell itself.
export interface DataGridEditorProps<TRow> {
	row: TRow;
	colId: string;
	close: () => void;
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
			close={() => {
				stopEditing();
				if (
					node.rowIndex !== null &&
					!eGridCell.contains(document.activeElement)
				)
					api.setFocusedCell(node.rowIndex, column, node.rowPinned);
			}}
			cell={{ width: column.getActualWidth(), height: eGridCell.offsetHeight }}
		/>
	);
}
