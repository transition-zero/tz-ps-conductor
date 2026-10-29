import { expect, test } from "vitest";
import { renderWithQuery, screen, within } from "#/test/render";
import { ColumnPicker } from "./column-picker";
import type { CsvTable } from "./csv";

test("The preview shows the first eight rows that are not blank and reads no further", () => {
	// Arrange
	const all = Array.from({ length: 100_000 }, (_, row) => ({
		row,
		cells: row % 3 === 1 ? ["", " "] : [`r${row}`, "x"],
	}));
	let furthest = -1;
	const rows = new Proxy(all, {
		get(target, key, receiver) {
			if (typeof key === "string" && /^\d+$/.test(key)) {
				furthest = Math.max(furthest, Number(key));
			}
			return Reflect.get(target, key, receiver);
		},
	});
	const table: CsvTable = { rows, delimiter: ",", columns: 2 };

	// Act
	renderWithQuery(
		<ColumnPicker table={table} roles={new Map()} onPick={() => {}} />,
	);

	// Assert
	const body = within(screen.getByRole("table", { name: "File columns" }));
	expect(body.getAllByRole("row")).toHaveLength(9);
	expect(body.getByText("r0")).toBeInTheDocument();
	expect(body.getByText("r11")).toBeInTheDocument();
	expect(body.queryByText("r12")).not.toBeInTheDocument();
	expect(furthest).toBeLessThan(20);
});
