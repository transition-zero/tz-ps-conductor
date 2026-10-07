import type {
	CustomCellEditorProps,
	CustomCellRendererProps,
} from "ag-grid-react";
import type { ComponentType } from "react";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row.
export interface DataGridEditorProps<TRow> {
	row: TRow;
	close: () => void;
}

export function PopupEditor<TRow>({
	data,
	stopEditing,
	colDef,
}: CustomCellEditorProps<TRow>) {
	const Editor = (
		colDef.cellEditorParams as {
			editor: ComponentType<DataGridEditorProps<TRow>>;
		}
	).editor;
	return <Editor row={data} close={() => stopEditing()} />;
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
