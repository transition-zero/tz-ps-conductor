import type {
	CustomCellEditorProps,
	CustomCellRendererProps,
} from "ag-grid-react";
import type { ComponentType } from "react";
import type { CellRange } from "./use-cell-range";

// An editor hands its edit to the caller itself, then calls `close`; the grid never
// writes a value into a row. It opens over its cell, whose size `cell` gives, so an
// editor that fills it reads as the cell itself.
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
	// Present when a double-click opened the editor: the offset in `text` of the
	// character it landed on.
	caretIn?: (text: string) => number;
}

export interface EditorContext {
	shownRange: () => CellRange | undefined;
	caretIn: (
		rowIndex: number | null,
		colId: string,
	) => ((text: string) => number) | undefined;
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
	node,
	context,
	eventKey,
}: CustomCellEditorProps<TRow, unknown, EditorContext | undefined>) {
	const Editor = (
		colDef.cellEditorParams as {
			editor: ComponentType<DataGridEditorProps<TRow>>;
		}
	).editor;
	const shown = context?.shownRange();
	const colId = column.getColId();
	const holds =
		shown !== undefined &&
		node.id !== undefined &&
		shown.rowIds.includes(node.id) &&
		shown.colIds.includes(colId);
	return (
		<Editor
			row={data}
			colId={colId}
			range={holds ? shown : undefined}
			typed={eventKey?.length === 1 ? eventKey : undefined}
			caretIn={context?.caretIn(node.rowIndex, colId)}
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
