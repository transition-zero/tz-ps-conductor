import { describe, expect, test } from "vitest";
import { valueColumn } from "./cells";

describe("valueColumn", () => {
	test("a compact column's minimum width is narrower than the default, and its header wraps", () => {
		// Arrange
		const options = {
			colId: "x",
			headerName: "X",
			exportHeader: "X",
			cell: () => 1,
		};

		// Act
		const normal = valueColumn(options);
		const compact = valueColumn({ ...options, compact: true });

		// Assert
		expect(normal.minWidth).toBe(170);
		expect(compact.minWidth).toBe(80);
		expect(compact).toMatchObject({
			wrapHeaderText: true,
			autoHeaderHeight: true,
		});
		expect(normal.wrapHeaderText).toBeUndefined();
	});
});
