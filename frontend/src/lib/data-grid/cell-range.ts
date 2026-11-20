export const CELL_RANGE_CLASS = "data-grid-range";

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

export interface ShownRows {
	idAt: (rowIndex: number) => string | undefined;
	// The row's position among the rows shown; undefined once it is not shown.
	indexOf: (rowId: string) => number | undefined;
}

// ag-grid writes a cell's col-id attribute HTML-escaped, so a column named with an
// apostrophe, as a component may be, reads back as `&#39;` until unescaped.
const ESCAPED = /&(amp|lt|gt|quot|#39);/g;
const UNESCAPED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	"#39": "'",
};

// From the native event, not ag-grid's cell mouse events: those arrive a tick late,
// so a Ctrl+C queued behind a Shift+click would copy the range before it grew. A
// pinned row's row-index (`t-0`, `b-0`) is not a body index.
export function cellCoordFromEvent(event: Event): CellCoord | undefined {
	if (!(event.target instanceof Element)) {
		return undefined;
	}
	const cell = event.target.closest(".ag-cell[col-id]");
	const colId = cell
		?.getAttribute("col-id")
		?.replace(ESCAPED, (_, name: string) => UNESCAPED[name] ?? "");
	const rowIndex = cell
		?.closest(".ag-row[row-index]")
		?.getAttribute("row-index");
	if (colId == null || rowIndex == null || !/^\d+$/.test(rowIndex)) {
		return undefined;
	}
	return { rowIndex: Number(rowIndex), colId };
}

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

	function rectangle() {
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
		const top = Math.min(shown.anchor.rowIndex, shown.focus.rowIndex);
		const bottom = Math.max(shown.anchor.rowIndex, shown.focus.rowIndex);
		return {
			rowIndices: Array.from(
				{ length: bottom - top + 1 },
				(_, index) => top + index,
			),
			colIds: ids.slice(Math.min(anchor, focus), Math.max(anchor, focus) + 1),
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
		// Whether a range is held whose rows are no longer all shown.
		lost: () => range !== undefined && current() === undefined,
		clear(): boolean {
			const had = range !== undefined;
			range = undefined;
			return had;
		},
		rectangle,
	};
}

export type CellRangeStore = ReturnType<typeof cellRangeStore>;
