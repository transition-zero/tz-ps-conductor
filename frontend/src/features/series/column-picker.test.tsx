import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent, within } from "#/test/render";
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

function wideTable(columns: number): CsvTable {
	return {
		delimiter: ",",
		columns,
		rows: [
			{
				row: 1,
				cells: Array.from({ length: columns }, (_, index) => `h${index + 1}`),
			},
			{
				row: 2,
				cells: Array.from({ length: columns }, (_, index) => `${index + 1}`),
			},
		],
	};
}

test("A wide file shows its first 20 columns and says how many there are", () => {
	// Arrange
	const table = wideTable(200);

	// Act
	renderWithQuery(
		<ColumnPicker table={table} roles={new Map()} onPick={() => {}} />,
	);

	// Assert
	const picker = within(screen.getByRole("table", { name: "File columns" }));
	expect(picker.getAllByRole("button", { name: /^Column \d+/ })).toHaveLength(
		20,
	);
	expect(screen.getByText("20 of 200 columns")).toBeInTheDocument();
	expect(screen.getAllByText(/\b200\b/)).toHaveLength(1);
});

test("Picking a column the table does not show from the list picks it", async () => {
	// Arrange
	const table = wideTable(200);
	const onPick = vi.fn();
	renderWithQuery(
		<ColumnPicker table={table} roles={new Map()} onPick={onPick} />,
	);

	// Act
	await userEvent.click(
		screen.getByRole("combobox", { name: "Pick a column" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Column 150: h150" }),
	);

	// Assert
	expect(onPick).toHaveBeenCalledExactlyOnceWith(149);
});

test("A narrow file shows every column and no list", () => {
	// Arrange
	const table = wideTable(10);

	// Act
	renderWithQuery(
		<ColumnPicker table={table} roles={new Map()} onPick={() => {}} />,
	);

	// Assert
	const picker = within(screen.getByRole("table", { name: "File columns" }));
	expect(picker.getAllByRole("button", { name: /^Column \d+/ })).toHaveLength(
		10,
	);
	expect(screen.getByText(/The file has 10 columns/)).toBeInTheDocument();
	expect(screen.queryByText(/ of 10 columns/)).not.toBeInTheDocument();
	expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});
