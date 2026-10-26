export const CELL_RANGE_CLASS = "data-grid-range";

export interface CellCoord {
	rowIndex: number;
	colId: string;
}

interface Range {
	anchor: CellCoord;
	focus: CellCoord;
}

// From the native event, not ag-grid's cell mouse events: those arrive a tick late,
// so a Ctrl+C queued behind a Shift+click would copy the range before it grew. A
// pinned row's row-index (`t-0`, `b-0`) is not a body index.
export function cellCoordFromEvent(event: Event): CellCoord | undefined {
	if (!(event.target instanceof Element)) {
		return undefined;
	}
	const cell = event.target.closest(".ag-cell[col-id]");
	const colId = cell?.getAttribute("col-id");
	const rowIndex = cell
		?.closest(".ag-row[row-index]")
		?.getAttribute("row-index");
	if (colId == null || rowIndex == null || !/^\d+$/.test(rowIndex)) {
		return undefined;
	}
	return { rowIndex: Number(rowIndex), colId };
}

const same = (a: CellCoord | undefined, b: CellCoord) =>
	a?.rowIndex === b.rowIndex && a.colId === b.colId;

// `startAt` and `extendTo` answer whether the range moved, so a caller repaints only
// then: mouseover fires again and again inside one cell while dragging.
export function cellRangeStore(columnIds: () => string[]) {
	let range: Range | undefined;

	function rectangle() {
		if (range === undefined) {
			return undefined;
		}
		const ids = columnIds();
		const anchor = ids.indexOf(range.anchor.colId);
		const focus = ids.indexOf(range.focus.colId);
		if (anchor === -1 || focus === -1) {
			return undefined;
		}
		const top = Math.min(range.anchor.rowIndex, range.focus.rowIndex);
		const bottom = Math.max(range.anchor.rowIndex, range.focus.rowIndex);
		return {
			rowIndices: Array.from(
				{ length: bottom - top + 1 },
				(_, index) => top + index,
			),
			colIds: ids.slice(Math.min(anchor, focus), Math.max(anchor, focus) + 1),
		};
	}

	return {
		current: () => range,
		startAt(coord: CellCoord): boolean {
			if (
				range !== undefined &&
				same(range.anchor, coord) &&
				same(range.focus, coord)
			) {
				return false;
			}
			range = { anchor: coord, focus: coord };
			return true;
		},
		extendTo(coord: CellCoord): boolean {
			if (range === undefined || same(range.focus, coord)) {
				return false;
			}
			range = { anchor: range.anchor, focus: coord };
			return true;
		},
		clear(): boolean {
			const had = range !== undefined;
			range = undefined;
			return had;
		},
		rectangle,
	};
}

export type CellRangeStore = ReturnType<typeof cellRangeStore>;
