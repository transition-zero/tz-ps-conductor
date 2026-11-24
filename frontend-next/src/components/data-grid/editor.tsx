import type { CustomCellEditorProps } from "ag-grid-react";
import { type ComponentType, useEffect, useLayoutEffect, useRef } from "react";

export interface DataGridEditorProps<TRow> {
	row: TRow;
	colId: string;
	close: () => void;
	cell: { width: number; height: number };
	typed?: string;
}

export const editorPortalClass = "ag-custom-component-popup";

export const editorPopupClass = "ag-popup-editor";

const open = new Set<() => void>();
const guards = new Set<() => boolean>();
export const hasPopupEdit = () => open.size > 0;
export const endPopupEdit = (): boolean => {
	for (const accepts of [...guards]) if (!accepts()) return false;
	for (const stop of [...open]) stop();
	return true;
};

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
}: CustomCellEditorProps<TRow>) {
	useEffect(() => {
		open.add(stopEditing);
		return () => void open.delete(stopEditing);
	}, [stopEditing]);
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
