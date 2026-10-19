import type {
	CustomCellEditorProps,
	CustomCellRendererProps,
} from "ag-grid-react";
import type { ComponentType } from "react";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row. It opens over its cell, whose size `cell` gives, so an
// editor that fills it reads as the cell itself.
export interface DataGridEditorProps<TRow> {
	row: TRow;
	close: () => void;
	cell: { width: number; height: number };
}

// The grid ends a popup edit on a mousedown outside it unless an ancestor of the target
// has this class, so a portal an editor opens, such as a popover, must carry it.
export const editorPortalClass = "ag-custom-component-popup";

export function PopupEditor<TRow>({
	data,
	stopEditing,
	colDef,
	column,
	eGridCell,
}: CustomCellEditorProps<TRow>) {
	const Editor = (
		colDef.cellEditorParams as {
			editor: ComponentType<DataGridEditorProps<TRow>>;
		}
	).editor;
	return (
		<Editor
			row={data}
			close={() => stopEditing()}
			cell={{ width: column.getActualWidth(), height: eGridCell.offsetHeight }}
		/>
	);
}

export function startEditing<TRow>({
	api,
	node,
	column,
}: CustomCellRendererProps<TRow>) {
	if (node.rowIndex !== null && column !== undefined) {
		api.startEditingCell({ rowIndex: node.rowIndex, colKey: column });
	}
}
