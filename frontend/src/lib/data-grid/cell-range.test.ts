import { describe, expect, test } from "vitest";
import { cellCoordFromEvent, cellRangeStore } from "./cell-range";

const columnIds = () => ["a", "b", "c", "d"];

// Row n is shown at position n.
const rows = {
	idAt: (rowIndex: number) => `r${rowIndex}`,
	indexOf: (rowId: string) => Number(rowId.slice(1)),
};

describe("the range", () => {
	test("is a rectangle between its anchor and focus, whichever way it was dragged", () => {
		// Arrange
		const range = cellRangeStore(columnIds, rows);

		// Act
		range.startAt({ rowIndex: 3, colId: "c" });
		range.extendTo({ rowIndex: 1, colId: "a" });

		// Assert
		expect(range.rectangle()).toEqual({
			rowIndices: [1, 2, 3],
			colIds: ["a", "b", "c"],
		});
	});

	test("takes its columns in the order they are shown, not the order they were picked", () => {
		// Arrange
		const shown = ["d", "b", "a", "c"];
		const range = cellRangeStore(() => shown, rows);

		// Act
		range.startAt({ rowIndex: 0, colId: "b" });
		range.extendTo({ rowIndex: 0, colId: "c" });

		// Assert
		expect(range.rectangle()?.colIds).toEqual(["b", "a", "c"]);
	});

	test("has nothing to extend until it starts, and a second start replaces it", () => {
		// Arrange
		const range = cellRangeStore(columnIds, rows);

		// Act
		range.extendTo({ rowIndex: 1, colId: "a" });
		const unstarted = range.rectangle();
		range.startAt({ rowIndex: 0, colId: "a" });
		range.startAt({ rowIndex: 5, colId: "d" });

		// Assert
		expect(unstarted).toBeUndefined();
		expect(range.rectangle()).toEqual({ rowIndices: [5], colIds: ["d"] });
	});

	test("reports a change only when its focus moves", () => {
		// Arrange
		const range = cellRangeStore(columnIds, rows);

		// Act
		const moves = [
			range.extendTo({ rowIndex: 1, colId: "a" }),
			range.startAt({ rowIndex: 1, colId: "b" }),
			range.startAt({ rowIndex: 1, colId: "b" }),
			range.extendTo({ rowIndex: 2, colId: "b" }),
			range.extendTo({ rowIndex: 2, colId: "b" }),
			range.startAt({ rowIndex: 1, colId: "b" }),
		];

		// Assert
		expect(moves).toEqual([false, true, false, true, false, true]);
	});
});

describe("the cell an event happened in", () => {
	function eventOn(html: string, selector: string): Event {
		const root = document.createElement("div");
		root.innerHTML = html;
		const event = new MouseEvent("mousedown", { bubbles: true });
		Object.defineProperty(event, "target", {
			value: root.querySelector(selector),
		});
		return event;
	}

	test("is read from the row index and column id the grid renders", () => {
		// Arrange
		const html =
			'<div class="ag-row" row-index="3"><div class="ag-cell" col-id="value"><span>x</span></div></div>';

		// Act
		const coord = cellCoordFromEvent(eventOn(html, "span"));

		// Assert
		expect(coord).toEqual({ rowIndex: 3, colId: "value" });
	});

	test("is none outside a body cell, or in a pinned row", () => {
		// Arrange
		const header =
			'<div class="ag-header-cell" col-id="value"><span>Value</span></div>';
		const pinned =
			'<div class="ag-row" row-index="t-0"><div class="ag-cell" col-id="a"></div></div>';

		// Act
		const coords = [
			cellCoordFromEvent(eventOn(header, "span")),
			cellCoordFromEvent(eventOn(pinned, ".ag-cell")),
		];

		// Assert
		expect(coords).toEqual([undefined, undefined]);
	});
});
