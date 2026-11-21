export const CELL_RANGE_CLASS = "data-grid-range";
export const TICKED_CELL_CLASS = "data-grid-ticked";

export interface CellCoord {
	rowIndex: number;
	colId: string;
}

interface Corner {
	rowId: string;
	colId: string;
}

interface Range {
	anchor: Corner;
	focus: Corner;
}

// Rows by position among those shown, `top` to `bottom` inclusive; `end` is the
// corner that moves.
export interface Rectangle {
	top: number;
	bottom: number;
	colIds: string[];
	end: CellCoord;
}

export interface ShownRows {
	idAt: (rowIndex: number) => string | undefined;
	// The row's position among the rows shown; undefined once it is not shown.
	indexOf: (rowId: string) => number | undefined;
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

// A key on a control inside a cell, such as a focused switch, is the control's own.
export const onCellItself = (target: EventTarget | null) =>
	target instanceof HTMLElement && target.classList.contains("ag-cell");

const same = (a: Corner | undefined, b: Corner) =>
	a?.rowId === b.rowId && a.colId === b.colId;

// The corners are held as row ids, not positions, so a row added or removed above the
// range leaves it on the rows selected. Callers still speak in positions.
// `startAt` and `extendTo` answer whether the range moved, so a caller repaints only
// then: mouseover fires again and again inside one cell while dragging.
export function cellRangeStore(columnIds: () => string[], rows: ShownRows) {
	let range: Range | undefined;

	function corner(coord: CellCoord): Corner | undefined {
		const rowId = rows.idAt(coord.rowIndex);
		return rowId === undefined ? undefined : { rowId, colId: coord.colId };
	}

	function coord(at: Corner): CellCoord | undefined {
		const rowIndex = rows.indexOf(at.rowId);
		return rowIndex === undefined ? undefined : { rowIndex, colId: at.colId };
	}

	function current(): { anchor: CellCoord; focus: CellCoord } | undefined {
		const anchor = range === undefined ? undefined : coord(range.anchor);
		const focus = range === undefined ? undefined : coord(range.focus);
		return anchor === undefined || focus === undefined
			? undefined
			: { anchor, focus };
	}

	function rectangle(): Rectangle | undefined {
		const shown = current();
		if (shown === undefined) {
			return undefined;
		}
		const ids = columnIds();
		const anchor = ids.indexOf(shown.anchor.colId);
		const focus = ids.indexOf(shown.focus.colId);
		if (anchor === -1 || focus === -1) {
			return undefined;
		}
		const colIds = ids.slice(
			Math.min(anchor, focus),
			Math.max(anchor, focus) + 1,
		);
		return {
			top: Math.min(shown.anchor.rowIndex, shown.focus.rowIndex),
			bottom: Math.max(shown.anchor.rowIndex, shown.focus.rowIndex),
			colIds,
			end: shown.focus,
		};
	}

	return {
		current,
		startAt(at: CellCoord): boolean {
			const start = corner(at);
			if (
				start === undefined ||
				(range !== undefined &&
					same(range.anchor, start) &&
					same(range.focus, start))
			) {
				return false;
			}
			range = { anchor: start, focus: start };
			return true;
		},
		extendTo(at: CellCoord): boolean {
			const end = corner(at);
			if (range === undefined || end === undefined || same(range.focus, end)) {
				return false;
			}
			range = { anchor: range.anchor, focus: end };
			return true;
		},
		// Whether a range is held whose corners' rows or columns are no longer shown.
		lost: () => range !== undefined && rectangle() === undefined,
		clear(): boolean {
			const had = range !== undefined;
			range = undefined;
			return had;
		},
		rectangle,
	};
}

export type CellRangeStore = ReturnType<typeof cellRangeStore>;
