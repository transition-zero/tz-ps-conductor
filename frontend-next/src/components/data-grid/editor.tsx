import type { CustomCellEditorProps } from "ag-grid-react";
import type { ComponentType } from "react";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row. `close` returns focus to the cell, even from a portal the
// editor opened. It opens over its cell, whose size `cell` gives, so an editor that
// fills it reads as the cell itself.
export interface DataGridEditorProps<TRow> {
	row: TRow;
	colId: string;
	close: () => void;
	cell: { width: number; height: number };
	// The character typed over the selected cell to start the edit, which replaces its
	// value; absent when Enter, F2 or a double-click opened it.
	typed?: string;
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
}: CustomCellEditorProps<TRow>) {
	const Editor = (
		colDef.cellEditorParams as {
			editor: ComponentType<DataGridEditorProps<TRow>>;
		}
	).editor;
	return (
		<Editor
			row={data}
			colId={column.getColId()}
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
