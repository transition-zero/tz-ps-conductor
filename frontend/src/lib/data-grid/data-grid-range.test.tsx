import { fireEvent } from "@testing-library/react";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	type CellRange,
	DataGrid,
	type DataGridColumn,
	type DataGridEditorProps,
} from ".";
import { CELL_RANGE_CLASS } from "./cell-range";
import { gridTestId } from "./testing";

interface Plant {
	id: string;
	name: string;
	technology: string;
	capacity: number;
}

const PLANTS: Plant[] = [
	{ id: "p1", name: "Alqueva", technology: "hydro", capacity: 520 },
	{ id: "p2", name: "Cestas", technology: "solar", capacity: 300 },
	{ id: "p3", name: "Tarifa", technology: "wind", capacity: 90 },
];

const COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name", filter: "text" },
	{ field: "technology", headerName: "Technology" },
	{ field: "capacity", headerName: "Capacity", numeric: true, sort: "desc" },
];

const WITH_SKIPPED_COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name" },
	{ field: "id", headerName: "Id", suppressNavigable: true },
	{ field: "technology", headerName: "Technology" },
	{
		colId: "tools",
		headerName: "",
		cellRenderer: () => <button type="button">Open</button>,
	},
	{ field: "capacity", headerName: "Capacity" },
];

const plantId = (plant: Plant) => plant.id;

function cell(rowId: string, colId: string) {
	return screen.getByTestId(gridTestId.cell(rowId, colId));
}

function renderRangeGrid(
	props: Partial<Parameters<typeof DataGrid<Plant>>[0]> = {},
) {
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={PLANTS}
			rowId={plantId}
			cellRange
			{...props}
		/>,
	);
}

// jsdom has no layout: a viewport from 0 to 300 pixels down with a 40-pixel header.
function placeViewport() {
	const measure = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function () {
		if (this.classList.contains("ag-grid-viewport")) {
			return new DOMRect(0, 0, 400, 300);
		}
		return this.classList.contains("ag-header")
			? new DOMRect(0, 0, 400, 40)
			: measure.call(this);
	};
	onTestFinished(() => {
		Element.prototype.getBoundingClientRect = measure;
	});
}

// The range as its highlight shows it, in the order the grid shows its rows and
// columns. A single cell is never highlighted.
async function highlighted(): Promise<CellRange | undefined> {
	await new Promise((resolve) => setTimeout(resolve, 10));
	const cells = [
		...document.querySelectorAll<HTMLElement>(`.${CELL_RANGE_CLASS}`),
	];
	if (cells.length === 0) {
		return undefined;
	}
	const rows = new Map<string, number>();
	const columns = new Map<string, number>();
	for (const shown of cells) {
		const row = shown.closest("[row-id]");
		rows.set(
			row?.getAttribute("row-id") ?? "",
			Number(row?.getAttribute("row-index")),
		);
		columns.set(
			shown.getAttribute("col-id") ?? "",
			Number(shown.getAttribute("aria-colindex")),
		);
	}
	const inOrder = (ids: Map<string, number>) =>
		[...ids].sort((a, b) => a[1] - b[1]).map(([id]) => id);
	return { rowIds: inOrder(rows), colIds: inOrder(columns) };
}

describe("selecting", () => {
	test("a drag held just below the rows goes on down them, frame after frame", async () => {
		// Arrange
		placeViewport();
		renderRangeGrid();
		await screen.findByTestId(gridTestId.cell("p3", "name"));
		fireEvent.mouseDown(cell("p1", "name"), { button: 0, clientY: 50 });

		// Act
		fireEvent.mouseMove(window, { buttons: 1, clientY: 310 });

		// Assert
		await waitFor(async () =>
			expect(await highlighted()).toEqual({
				rowIds: ["p1", "p2", "p3"],
				colIds: ["name"],
			}),
		);
		fireEvent.mouseUp(window);
	});

	test("a drag held over the sticky header goes on up the rows", async () => {
		// Arrange
		placeViewport();
		renderRangeGrid();
		await screen.findByTestId(gridTestId.cell("p3", "name"));
		fireEvent.mouseDown(cell("p3", "name"), { button: 0, clientY: 200 });

		// Act
		fireEvent.mouseMove(window, { buttons: 1, clientY: 30 });

		// Assert
		await waitFor(async () =>
			expect(await highlighted()).toEqual({
				rowIds: ["p1", "p2", "p3"],
				colIds: ["name"],
			}),
		);
		fireEvent.mouseUp(window);
	});

	test("a drag whose button was let go outside the window does not scroll on", async () => {
		// Arrange
		placeViewport();
		renderRangeGrid();
		await screen.findByTestId(gridTestId.cell("p3", "name"));
		fireEvent.mouseDown(cell("p1", "name"), { button: 0, clientY: 50 });

		// Act
		fireEvent.mouseMove(window, { buttons: 0, clientY: 400 });

		// Assert
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(await highlighted()).toBeUndefined();
	});

	test("a drag held inside the rows shown does not scroll on", async () => {
		// Arrange
		placeViewport();
		renderRangeGrid();
		await screen.findByTestId(gridTestId.cell("p3", "name"));
		fireEvent.mouseDown(cell("p1", "name"), { button: 0, clientY: 50 });

		// Act
		fireEvent.mouseMove(window, { buttons: 1, clientY: 290 });

		// Assert
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(await highlighted()).toBeUndefined();
		fireEvent.mouseUp(window);
	});

	test("Shift+click selects the rectangle between two cells, in the order the grid shows them", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({ rows: [...PLANTS].reverse() });
		await screen.findByTestId(gridTestId.cell("p2", "technology"));

		// Act
		await user.click(cell("p2", "technology"));
		await user.keyboard("{Shift>}");
		await user.click(cell("p1", "name"));
		await user.keyboard("{/Shift}");

		// Assert
		expect(await highlighted()).toEqual({
			rowIds: ["p1", "p2"],
			colIds: ["name", "technology"],
		});
		await waitFor(() =>
			expect(cell("p1", "name")).toHaveClass(CELL_RANGE_CLASS),
		);
		expect(cell("p2", "technology")).toHaveClass(CELL_RANGE_CLASS);
		expect(cell("p3", "name")).not.toHaveClass(CELL_RANGE_CLASS);
		expect(cell("p1", "capacity")).not.toHaveClass(CELL_RANGE_CLASS);
	});

	test("Shift+click selects down a column whose id holds an apostrophe", async () => {
		// Arrange
		const user = userEvent.setup();
		const changes: (CellRange | undefined)[] = [];
		renderRangeGrid({
			columns: [
				{
					colId: "A'Chruach",
					headerName: "A'Chruach",
					valueGetter: ({ data }) => data?.name,
				},
			],
			onCellRangeChange: (range) => changes.push(range),
		});
		await screen.findByText("Tarifa");

		// Act
		await user.click(screen.getByText("Alqueva"));
		await user.keyboard("{Shift>}");
		await user.click(screen.getByText("Tarifa"));
		await user.keyboard("{/Shift}");

		// Assert
		await waitFor(() =>
			expect(changes.at(-1)).toEqual({
				rowIds: ["p1", "p2", "p3"],
				colIds: ["A'Chruach"],
			}),
		);
	});

	test("onCellRangeChange gives the page the rectangle after each change, and undefined once it ends", async () => {
		// Arrange
		const user = userEvent.setup();
		const changes: (CellRange | undefined)[] = [];
		renderRangeGrid({ onCellRangeChange: (range) => changes.push(range) });
		await screen.findByTestId(gridTestId.cell("p2", "technology"));

		// Act
		await user.click(cell("p2", "technology"));
		await user.keyboard("{Shift>}");
		await user.click(cell("p3", "name"));
		await user.keyboard("{/Shift}");
		await waitFor(() => expect(changes.at(-1)?.rowIds).toHaveLength(2));
		await user.keyboard("{Escape}");

		// Assert
		await waitFor(() =>
			expect(changes.at(-1)).toEqual({
				rowIds: ["p3"],
				colIds: ["name"],
			}),
		);
		expect(changes.some((range) => range?.rowIds.length === 2)).toBe(true);
	});

	test("onCellRangeChange gives the focused cell once the arrow keys leave no range", async () => {
		// Arrange
		const user = userEvent.setup();
		const changes: (CellRange | undefined)[] = [];
		renderRangeGrid({ onCellRangeChange: (range) => changes.push(range) });
		await screen.findByTestId(gridTestId.cell("p2", "technology"));

		// Act
		await user.click(cell("p2", "technology"));
		await user.keyboard("{ArrowDown}");

		// Assert
		await waitFor(() =>
			expect(changes.at(-1)).toEqual({
				rowIds: ["p3"],
				colIds: ["technology"],
			}),
		);
	});

	test("onCellRangeChange gives a cell focused without a click, as a go-to does", async () => {
		// Arrange
		const changes: (CellRange | undefined)[] = [];

		// Act
		renderRangeGrid({
			focusCell: { rowId: "p2", colId: "technology" },
			onCellRangeChange: (range) => changes.push(range),
		});

		// Assert
		await waitFor(() =>
			expect(changes.at(-1)).toEqual({
				rowIds: ["p2"],
				colIds: ["technology"],
			}),
		);
	});

	test("Shift+Arrow grows the range from the cell clicked, past the columns that take no range", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({ columns: WITH_SKIPPED_COLUMNS });
		await screen.findByTestId(gridTestId.cell("p1", "name"));

		// Act
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{ArrowRight}{/Shift}");

		// Assert
		expect(await highlighted()).toEqual({
			rowIds: ["p1", "p2"],
			colIds: ["name", "technology", "capacity"],
		});
	});

	test.each(["Control", "Meta"])(
		"%s+A selects every cell shown, and none of the columns that take no range",
		async (modifier) => {
			// Arrange
			const user = userEvent.setup();
			renderRangeGrid({
				columns: WITH_SKIPPED_COLUMNS,
				filterPlaceholder: "Filter…",
				selection: { selected: [], onChange: () => {} },
			});
			await screen.findByTestId(gridTestId.cell("p1", "name"));
			await user.type(screen.getByRole("textbox", { name: "Filter…" }), "d");
			await waitFor(() =>
				expect(
					screen.queryByTestId(gridTestId.rowNode("p2")),
				).not.toBeInTheDocument(),
			);

			// Act
			await user.click(cell("p3", "technology"));
			await user.keyboard(`{${modifier}>}a{/${modifier}}`);

			// Assert
			expect(await highlighted()).toEqual({
				rowIds: ["p1", "p3"],
				colIds: ["name", "technology", "capacity"],
			});
		},
	);

	test("a grid without cellRange keeps no range", async () => {
		// Arrange
		const user = userEvent.setup();
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);
		await screen.findByTestId(gridTestId.cell("p1", "name"));

		// Act
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}");
		await user.click(cell("p2", "technology"));
		await user.keyboard("{/Shift}");

		// Assert
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(document.querySelectorAll(`.${CELL_RANGE_CLASS}`)).toHaveLength(0);
	});
});

describe("clearing", () => {
	async function selectTwoCells() {
		const user = userEvent.setup();
		renderRangeGrid({ filterPlaceholder: "Filter…" });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
		expect(await highlighted()).toEqual({
			rowIds: ["p1", "p2"],
			colIds: ["name"],
		});
		return { user };
	}

	test("Escape clears the range and its highlight", async () => {
		// Arrange
		const { user } = await selectTwoCells();
		await waitFor(() =>
			expect(cell("p2", "name")).toHaveClass(CELL_RANGE_CLASS),
		);

		// Act
		await user.keyboard("{Escape}");

		// Assert
		expect(await highlighted()).toBeUndefined();
		await waitFor(() =>
			expect(cell("p2", "name")).not.toHaveClass(CELL_RANGE_CLASS),
		);
	});

	test("a sort clears the range", async () => {
		// Arrange
		const { user } = await selectTwoCells();

		// Act
		await user.click(
			within(screen.getByTestId(gridTestId.headerCell("name"))).getByText(
				"Name",
			),
		);

		// Assert
		await waitFor(async () => expect(await highlighted()).toBeUndefined());
	});

	test("a quick filter change clears the range", async () => {
		// Arrange
		const { user } = await selectTwoCells();

		// Act
		await user.type(screen.getByRole("textbox", { name: "Filter…" }), "a");

		// Assert
		await waitFor(async () => expect(await highlighted()).toBeUndefined());
	});

	test("a column filter clears the range", async () => {
		// Arrange
		const { user } = await selectTwoCells();
		const filter = { source: "column-filter" } as const;

		// Act
		await user.click(screen.getByTestId(gridTestId.headerFilterButton("name")));
		await user.type(
			await screen.findByTestId(gridTestId.textFilterInstanceInput(filter)),
			"a",
		);

		// Assert
		await waitFor(async () => expect(await highlighted()).toBeUndefined());
	});

	test("a plain arrow key leaves the range, and a copy then takes the focused cell", async () => {
		// Arrange
		const { user } = await selectTwoCells();

		// Act
		await user.keyboard("{ArrowRight}{Control>}c{/Control}");

		// Assert
		expect(await highlighted()).toBeUndefined();
		expect(await navigator.clipboard.readText()).toBe("hydro");
	});

	test.each([
		["Tab", "{Tab}", "hydro"],
		["End", "{End}", "90"],
	])(
		"%s leaves the range, and a copy then takes the focused cell",
		async (_key, keys, copied) => {
			// Arrange
			const user = userEvent.setup();
			renderRangeGrid({
				columns: COLUMNS.map(({ sort: _sort, ...column }) => column),
			});
			await screen.findByTestId(gridTestId.cell("p1", "name"));
			await user.click(cell("p1", "name"));

			// Act
			await user.keyboard(`${keys}{Control>}c{/Control}`);

			// Assert
			expect(await highlighted()).toBeUndefined();
			expect(await navigator.clipboard.readText()).toBe(copied);
		},
	);
});

describe("copying", () => {
	async function selectAll(modifier = "Control") {
		const user = userEvent.setup();
		renderRangeGrid({
			columns: COLUMNS.slice(0, 2),
			rows: [
				...PLANTS.slice(0, 2),
				{
					id: "p4",
					name: 'Tâmega "Gouvães"',
					technology: "pumped\thydro",
					capacity: 1,
				},
			],
		});
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard(`{${modifier}>}a{/${modifier}}`);
		return user;
	}

	test.each(["Control", "Meta"])(
		"%s+C copies the range as TSV, without headers",
		async (modifier) => {
			// Arrange
			const user = await selectAll(modifier);

			// Act
			await user.keyboard(`{${modifier}>}c{/${modifier}}`);

			// Assert
			expect(await navigator.clipboard.readText()).toBe(
				'Alqueva\thydro\nCestas\tsolar\n"Tâmega ""Gouvães"""\t"pumped\thydro"',
			);
		},
	);

	test("Ctrl+Shift+C copies the range with its headers", async () => {
		// Arrange
		const user = await selectAll();

		// Act
		await user.keyboard("{Control>}{Shift>}C{/Shift}{/Control}");

		// Assert
		expect(await navigator.clipboard.readText()).toBe(
			'Name\tTechnology\nAlqueva\thydro\nCestas\tsolar\n"Tâmega ""Gouvães"""\t"pumped\thydro"',
		);
	});

	test("a column's export header and value are what it copies", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({
			columns: [
				{
					field: "capacity",
					headerName: "Capacity",
					exportHeader: "p_nom",
					valueFormatter: ({ value }) => `${value} MW`,
					exportValue: (plant) => plant.capacity * 1000,
				},
			],
			rows: PLANTS.slice(0, 1),
		});
		await screen.findByTestId(gridTestId.cell("p1", "capacity"));

		// Act
		await user.click(cell("p1", "capacity"));
		await user.keyboard("{Control>}{Shift>}C{/Shift}{/Control}");

		// Assert
		expect(await navigator.clipboard.readText()).toBe("p_nom\n520000");
	});

	test("a copy the clipboard refuses goes through the copy command instead", async () => {
		// Arrange
		const user = await selectAll();
		vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
			new Error("Not allowed"),
		);
		const copied = vi.fn();
		const execCommand = document.execCommand;
		document.execCommand = (command: string) => {
			const event = new Event(command, { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", {
				value: { setData: copied },
			});
			document.dispatchEvent(event);
			return true;
		};
		onTestFinished(() => {
			document.execCommand = execCommand;
		});

		// Act
		await user.keyboard("{Control>}c{/Control}");

		// Assert
		await waitFor(() =>
			expect(copied).toHaveBeenCalledWith(
				"text/plain",
				'Alqueva\thydro\nCestas\tsolar\n"Tâmega ""Gouvães"""\t"pumped\thydro"',
			),
		);
	});
});

describe("the right-click menu", () => {
	async function rightClick(
		user: ReturnType<typeof userEvent.setup>,
		target: HTMLElement,
	) {
		await user.pointer({ keys: "[MouseRight]", target });
		return screen.findByRole("menu");
	}

	test("Copy with headers copies the range the right-click was in", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({ columns: COLUMNS.slice(0, 2) });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

		// Act
		const menu = await rightClick(user, cell("p2", "technology"));
		await user.click(
			within(menu).getByRole("menuitem", { name: /Copy with headers/ }),
		);

		// Assert
		expect(await navigator.clipboard.readText()).toBe(
			"Name\tTechnology\nAlqueva\thydro\nCestas\tsolar",
		);
	});

	test("a right-click outside the range selects the cell clicked", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({ columns: COLUMNS.slice(0, 2) });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick(user, cell("p3", "technology"));
		await user.click(
			within(menu).getByRole("menuitem", { name: /^Copy(?! with)/ }),
		);

		// Assert
		expect(await navigator.clipboard.readText()).toBe("wind");
	});

	test("a page's items are built from the range they act on", async () => {
		// Arrange
		const user = userEvent.setup();
		const shouted: CellRange[] = [];
		renderRangeGrid({
			columns: COLUMNS.slice(0, 2),
			menuItems: (range) => [
				{
					label: `Shout ${range.rowIds.length}`,
					onSelect: () => shouted.push(range),
				},
			],
		});
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick(user, cell("p1", "name"));
		await user.click(within(menu).getByRole("menuitem", { name: "Shout 2" }));

		// Assert
		expect(shouted).toEqual([{ rowIds: ["p1", "p2"], colIds: ["name"] }]);
	});

	test("Clear acts on the range, where the page takes Delete", async () => {
		// Arrange
		const user = userEvent.setup();
		const onCellRangeClear = vi.fn();
		renderRangeGrid({ columns: COLUMNS.slice(0, 2), onCellRangeClear });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick(user, cell("p2", "name"));
		await user.click(within(menu).getByRole("menuitem", { name: /^Clear/ }));

		// Assert
		expect(onCellRangeClear).toHaveBeenCalledWith({
			rowIds: ["p1", "p2"],
			colIds: ["name"],
		});
	});

	test("Fill down acts on the range, where the page takes Ctrl/Cmd+D", async () => {
		// Arrange
		const user = userEvent.setup();
		const onCellRangeFillDown = vi.fn();
		renderRangeGrid({ columns: COLUMNS.slice(0, 2), onCellRangeFillDown });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick(user, cell("p2", "name"));
		await user.click(
			within(menu).getByRole("menuitem", { name: /^Fill down/ }),
		);

		// Assert
		expect(onCellRangeFillDown).toHaveBeenCalledWith({
			rowIds: ["p1", "p2"],
			colIds: ["name"],
		});
	});

	test("a right-click off the range's columns opens no menu", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({ columns: WITH_SKIPPED_COLUMNS });
		await screen.findByTestId(gridTestId.cell("p1", "id"));

		// Act
		await user.pointer({ keys: "[MouseRight]", target: cell("p1", "id") });

		// Assert
		expect(screen.queryByRole("menu")).toBeNull();
	});

	test("the toolbar has no Copy with headers button", async () => {
		// Arrange
		renderRangeGrid({ filterPlaceholder: "Filter rows…" });

		// Act
		await screen.findByTestId(gridTestId.cell("p1", "name"));

		// Assert
		expect(
			screen.queryByRole("button", { name: "Copy with headers" }),
		).toBeNull();
	});
});

describe("pasting", () => {
	test("a paste gives the page its cells, laid from the range's top-left and repeated across it", async () => {
		// Arrange
		const user = userEvent.setup();
		const onPaste = vi.fn();
		renderRangeGrid({ columns: COLUMNS.slice(0, 2), onPaste });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

		// Act
		await user.paste("x");

		// Assert
		expect(onPaste).toHaveBeenCalledWith([
			{ rowId: "p1", colId: "name", text: "x" },
			{ rowId: "p1", colId: "technology", text: "x" },
			{ rowId: "p2", colId: "name", text: "x" },
			{ rowId: "p2", colId: "technology", text: "x" },
		]);
	});
});

function RangeProbe({ range }: DataGridEditorProps<Plant>) {
	return <output aria-label="Range">{JSON.stringify(range ?? null)}</output>;
}

describe("editing", () => {
	const PROBED: DataGridColumn<Plant>[] = COLUMNS.slice(0, 2).map((column) => ({
		...column,
		editable: true,
		editor: RangeProbe,
	}));

	test("an editor is given the range that holds its cell", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({ columns: PROBED });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

		// Act
		await user.keyboard("{Enter}");

		// Assert
		expect(await screen.findByLabelText("Range")).toHaveTextContent(
			JSON.stringify({ rowIds: ["p1", "p2"], colIds: ["name", "technology"] }),
		);
	});

	test("with no range, an editor is given none", async () => {
		// Arrange
		const user = userEvent.setup();
		renderRangeGrid({ columns: PROBED });
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Escape}");

		// Act
		await user.keyboard("{Enter}");

		// Assert
		expect(await screen.findByLabelText("Range")).toHaveTextContent("null");
	});
});

describe("focus leaving the range", () => {
	test("a click on a row's checkbox leaves the cell clicked before, so Delete clears nothing", async () => {
		// Arrange
		const user = userEvent.setup();
		const onCellRangeClear = vi.fn();
		renderRangeGrid({
			onCellRangeClear,
			selection: { selected: [], onChange: () => {} },
		});
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));

		// Act
		await user.click(
			screen.getByTestId(gridTestId.selectionColumnCheckbox("p2")),
		);
		await user.keyboard("{Delete}");

		// Assert
		expect(onCellRangeClear).not.toHaveBeenCalled();
	});
});

describe("rows that move", () => {
	test("a row removed above the range leaves the range on the rows selected", async () => {
		// Arrange
		const user = userEvent.setup();
		const onCellRangeClear = vi.fn();
		const props = {
			columns: COLUMNS.slice(0, 2),
			rowId: plantId,
			cellRange: true,
			onCellRangeClear,
		};
		const { rerender } = renderWithQuery(
			<DataGrid aria-label="Plants" {...props} rows={PLANTS} />,
		);
		await screen.findByTestId(gridTestId.cell("p2", "name"));
		await user.click(cell("p2", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		rerender(
			<DataGrid aria-label="Plants" {...props} rows={PLANTS.slice(1)} />,
		);
		await user.keyboard("{Delete}");

		// Assert
		expect(onCellRangeClear).toHaveBeenCalledWith({
			rowIds: ["p2", "p3"],
			colIds: ["name"],
		});
	});

	test("onCellRangeChange follows the focused cell to the row now at its position", async () => {
		// Arrange
		const user = userEvent.setup();
		const changes: (CellRange | undefined)[] = [];
		const props = {
			columns: COLUMNS.slice(0, 2),
			rowId: plantId,
			cellRange: true,
			onCellRangeChange: (range: CellRange | undefined) => changes.push(range),
		};
		const { rerender } = renderWithQuery(
			<DataGrid aria-label="Plants" {...props} rows={PLANTS} />,
		);
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await user.click(cell("p1", "name"));
		await user.keyboard("{ArrowDown}{ArrowUp}");
		await waitFor(() =>
			expect(changes.at(-1)).toEqual({ rowIds: ["p1"], colIds: ["name"] }),
		);

		// Act
		rerender(
			<DataGrid aria-label="Plants" {...props} rows={[...PLANTS].reverse()} />,
		);

		// Assert
		await waitFor(() =>
			expect(changes.at(-1)).toEqual({ rowIds: ["p3"], colIds: ["name"] }),
		);
	});

	test("a range whose row is removed ends", async () => {
		// Arrange
		const user = userEvent.setup();
		const props = {
			columns: COLUMNS.slice(0, 2),
			rowId: plantId,
			cellRange: true,
		};
		const { rerender } = renderWithQuery(
			<DataGrid aria-label="Plants" {...props} rows={PLANTS} />,
		);
		await screen.findByTestId(gridTestId.cell("p2", "name"));
		await user.click(cell("p2", "name"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		rerender(
			<DataGrid
				aria-label="Plants"
				{...props}
				rows={PLANTS.filter((plant) => plant.id !== "p3")}
			/>,
		);

		// Assert
		await waitFor(async () => expect(await highlighted()).toBeUndefined());
	});
});
