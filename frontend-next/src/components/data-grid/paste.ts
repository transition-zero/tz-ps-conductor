import { fromTsv } from "@/components/data-grid/clipboard";
import type { CellRange } from "@/components/data-grid/use-cell-range";

export interface PastedCell {
	rowId: string;
	colId: string;
	text: string;
}

export interface PasteTarget {
	// The range's top-left cell, or the focused cell when there is no range.
	at: { rowId: string; colId: string };
	// The rows shown from `at` down and the columns that take a range from `at` right,
	// in the order shown, so a filtered-out row is never written.
	rows: string[];
	columns: string[];
	range: CellRange | undefined;
}

export function cellsOf(
	{ rowIds, colIds }: CellRange,
	text: (colId: string) => string,
): PastedCell[] {
	return rowIds.flatMap((rowId) =>
		colIds.map((colId) => ({ rowId, colId, text: text(colId) })),
	);
}

// A block smaller than the range repeats across it, cut at the range's edge; a larger
// one runs on past it. Cells past the grid's edge, which never add a row, are counted
// in `dropped`.
export function pastedCells(
	text: string,
	{ rows, columns, range }: PasteTarget,
): { cells: PastedCell[]; dropped: number } {
	const block = fromTsv(text);
	const height = Math.max(block.length, range?.rowIds.length ?? 0);
	const cells: PastedCell[] = [];
	let dropped = 0;
	for (let row = 0; row < height && block.length > 0; row++) {
		const line = block[row % block.length] ?? [];
		const width = Math.max(line.length, range?.colIds.length ?? 0);
		for (let column = 0; column < width && line.length > 0; column++) {
			const rowId = rows[row];
			const colId = columns[column];
			if (rowId === undefined || colId === undefined) dropped++;
			else cells.push({ rowId, colId, text: line[column % line.length] ?? "" });
		}
	}
	return { cells, dropped };
}
