import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { editSeriesDraft } from "#/features/components/draft/store";
import { useComponentsEditor } from "#/features/components/editor-context";
import type { UndoHistory } from "#/features/components/undo-history";
import { type CellRange, cellsOf, type PastedCell } from "#/lib/data-grid";
import { type Column, type TimestepRow, valueColumns } from "./series-cells";
import { type CellEdit, type SeriesBase, withEdits } from "./series-draft";

export function useSeriesCellEditing({
	project,
	network,
	type,
	attribute,
	base,
	rows,
	sources,
}: {
	project: string;
	network: string;
	type: string;
	attribute: string;
	base: SeriesBase | undefined;
	rows: readonly TimestepRow[];
	sources: readonly Column[];
}) {
	const { canUndo, undoable, undo } = useComponentsEditor();
	const history = useMemo<UndoHistory>(
		() => ({ canUndo, undoable, undo }),
		[canUndo, undoable, undo],
	);
	const apply = useCallback(
		(edits: readonly CellEdit[]) => {
			if (base === undefined || edits.length === 0) {
				return;
			}
			undoable(() =>
				editSeriesDraft(project, network, (current) =>
					withEdits(current, base, type, attribute, edits),
				),
			);
		},
		[undoable, base, project, network, type, attribute],
	);
	const names = useMemo(
		() => sources.map(({ component }) => component),
		[sources],
	);
	// Read through a ref so a write does not rebuild the columns, which would close an
	// open editor.
	const latest = useRef({ rows, sources });
	useLayoutEffect(() => {
		latest.current = { rows, sources };
	});
	const write = useCallback(
		(cells: readonly PastedCell[]) => {
			const { rows } = latest.current;
			apply(
				cells.flatMap(({ rowId, colId, text }) => {
					const row = rows[Number(rowId)];
					const shown = row?.cells[colId];
					return row === undefined ||
						shown === undefined ||
						text.trim() === shown.text
						? []
						: [{ component: colId, index: row.index, text }];
				}),
			);
		},
		[apply],
	);
	const editScope = useMemo(() => ({ write, names }), [write, names]);
	const clear = useCallback(
		(cleared: CellRange) => {
			const range = valueColumns(cleared, names);
			if (range === undefined) {
				return;
			}
			const fallbacks = new Map(
				latest.current.sources.map(({ component, fallback }) => [
					component,
					fallback === undefined ? "" : String(fallback),
				]),
			);
			write(cellsOf(range, (colId) => fallbacks.get(colId) ?? ""));
		},
		[names, write],
	);
	const fillDown = useCallback(
		(range: CellRange) => {
			const [first] = range.rowIds;
			if (first === undefined) {
				return;
			}
			write(
				cellsOf(
					{ rowIds: range.rowIds.slice(1), colIds: range.colIds },
					(colId) =>
						latest.current.rows[Number(first)]?.cells[colId]?.text ?? "",
				),
			);
		},
		[write],
	);
	return { history, write, clear, fillDown, editScope, names };
}
