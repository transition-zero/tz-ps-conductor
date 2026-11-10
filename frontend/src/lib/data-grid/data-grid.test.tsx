import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { captureDownloads } from "#/test/download";
import { renderWithQuery, screen, userEvent, waitFor } from "#/test/render";
import {
	DataGrid,
	type DataGridColumn,
	type DataGridEditorProps,
	gridEdition,
} from ".";
import { gridTestId, stubGridWidth } from "./testing";
import { gridTheme } from "./theme";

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

const EDITION_SPECIFIC_COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name" },
	{
		field: "technology",
		headerName: "Technology",
		filter: "set",
		groupBy: true,
	},
];

const CLASSED_NUMERIC_COLUMNS: DataGridColumn<Plant>[] = [
	{
		field: "capacity",
		headerName: "Capacity",
		numeric: true,
		cellClass: "font-medium",
	},
];

const WRAPPING_COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name", wrapText: true, autoHeight: true },
];

const LONG_NAME =
	"Alqueva, the pumped-storage scheme on the Guadiana, whose reservoir is the largest in western Europe";

const plantId = (plant: Plant) => plant.id;

test("each row renders under its id", async () => {
	// Arrange
	const rows = PLANTS;

	// Act
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={rows}
			rowId={plantId}
		/>,
	);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("p2", "name")),
	).toHaveTextContent("Cestas");
	expect(
		screen.getByTestId(gridTestId.headerCell("capacity")),
	).toHaveTextContent("Capacity");
});

test("a column's default sort orders the rows", async () => {
	// Arrange
	const rows = [...PLANTS].reverse();

	// Act
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={rows}
			rowId={plantId}
		/>,
	);

	// Assert
	await screen.findByTestId(gridTestId.rowNode("p1"));
	const order = ["p1", "p2", "p3"].map((id) =>
		screen.getByTestId(gridTestId.rowNode(id)).getAttribute("row-index"),
	);
	expect(order).toEqual(["0", "1", "2"]);
});

test("a set filter and grouping map to the edition the grid has", async () => {
	// Arrange
	const community = gridEdition() === "community";
	const technologyFilter = { source: "column-filter" } as const;

	// Act
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={EDITION_SPECIFIC_COLUMNS}
			rows={PLANTS}
			rowId={plantId}
		/>,
	);
	await userEvent.click(
		await screen.findByTestId(gridTestId.headerFilterButton("technology")),
	);

	// Assert
	expect(
		screen.getByTestId(
			community
				? gridTestId.cell("p3", "technology")
				: gridTestId.autoGroupCell("row-group-technology-wind"),
		),
	).toHaveTextContent("wind");
	expect(
		await screen.findByTestId(
			community
				? gridTestId.textFilterInstanceInput(technologyFilter)
				: gridTestId.setFilterInstanceMiniFilterInput(technologyFilter),
		),
	).toBeInTheDocument();
});

test("a numeric column with a class of its own stays right-aligned", async () => {
	// Arrange
	const rows = PLANTS;

	// Act
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={CLASSED_NUMERIC_COLUMNS}
			rows={rows}
			rowId={plantId}
		/>,
	);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	).toHaveClass("ag-right-aligned-cell", "tabular-nums", "font-medium");
});

test("the quick filter hides the rows that do not match", async () => {
	// Arrange
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={PLANTS}
			rowId={plantId}
			filterPlaceholder="Filter…"
		/>,
	);
	await screen.findByTestId(gridTestId.cell("p1", "name"));

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Filter…" }),
		"solar",
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("p1", "name")),
		).not.toBeInTheDocument(),
	);
	expect(screen.getByTestId(gridTestId.cell("p2", "name"))).toBeInTheDocument();
});

test("a wrapping column shows a long value whole and grows its row to fit", async () => {
	// Arrange
	const rows: Plant[] = [
		{ id: "p1", name: LONG_NAME, technology: "hydro", capacity: 520 },
	];

	// Act
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={WRAPPING_COLUMNS}
			rows={rows}
			rowId={plantId}
		/>,
	);

	// Assert
	const cell = await screen.findByTestId(gridTestId.cell("p1", "name"));
	expect(cell).toHaveTextContent(LONG_NAME);
	expect(cell).toHaveClass("ag-cell-wrap-text", "ag-cell-auto-height");
});

test("a grid sized to its rows grows with them instead of scrolling", async () => {
	// Act
	const { container } = renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={PLANTS}
			rowId={plantId}
			fitRows
		/>,
	);

	// Assert
	await screen.findByTestId(gridTestId.cell("p1", "name"));
	expect(container.querySelector(".ag-layout-auto-height")).not.toBeNull();
});

test("a grid sized to its rows has no minimum body height", () => {
	// Act
	const css = (
		gridTheme as unknown as { _getParamsCss(): string }
	)._getParamsCss();

	// Assert
	expect(css).toMatch(
		/--ag-auto-height-min-body-height: var\(--ag-inherited-auto-height-min-body-height, 0(px)?\);/,
	);
});

async function exportAs(item: string) {
	await userEvent.click(screen.getByRole("button", { name: "Export" }));
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

describe("export", () => {
	const downloads = captureDownloads();

	test("downloads the rows the grid shows as CSV, in its order", async () => {
		// Arrange
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				filterPlaceholder="Filter…"
				exportName="plants"
			/>,
		);
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		await userEvent.type(screen.getByRole("textbox", { name: "Filter…" }), "d");
		await waitFor(() =>
			expect(
				screen.queryByTestId(gridTestId.cell("p2", "name")),
			).not.toBeInTheDocument(),
		);

		// Act
		await exportAs("CSV (selected columns)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("plants.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"Name","Technology","Capacity"',
			'"Alqueva","hydro","520"',
			'"Tarifa","wind","90"',
		]);
	});

	test("a text cell a spreadsheet would read as a formula exports as text", async () => {
		// Arrange
		const rows: Plant[] = [
			{ id: "p1", name: "=HYPERLINK(1)", technology: "@solar", capacity: -5 },
			{ id: "p2", name: "'=quoted", technology: "\nhydro", capacity: 1 },
		];
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={rows}
				rowId={plantId}
				exportName="plants"
			/>,
		);
		await screen.findByTestId(gridTestId.cell("p1", "name"));

		// Act
		await exportAs("CSV (selected columns)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect((await downloads[0]?.text)?.split("\r\n")).toEqual([
			'"Name","Technology","Capacity"',
			`"''=quoted","'\nhydro","1"`,
			`"'=HYPERLINK(1)","'@solar","-5"`,
		]);
	});

	test("a column's export header and value replace its own, and a row exportRow refuses is left out", async () => {
		// Arrange
		const columns: DataGridColumn<Plant>[] = [
			{ field: "name", headerName: "Name", exportHeader: "name" },
			{
				field: "technology",
				headerName: "Technology",
				exportValue: (plant) =>
					plant.technology === "wind" ? null : `=${plant.technology}`,
			},
			{ field: "capacity", headerName: "Capacity" },
		];
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={columns}
				rows={PLANTS}
				rowId={plantId}
				exportName="plants"
				exportRow={(plant) => plant.id !== "p2"}
			/>,
		);
		await screen.findByTestId(gridTestId.cell("p1", "name"));

		// Act
		await exportAs("CSV (selected columns)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","Technology","Capacity"',
			`"Alqueva","'=hydro","520"`,
			'"Tarifa","","90"',
		]);
	});

	test("CSV of all columns includes a hidden one, and neither CSV a column not exported", async () => {
		// Arrange
		const columns: DataGridColumn<Plant>[] = [
			{ field: "name", headerName: "Name" },
			{ field: "technology", headerName: "Technology", hide: true },
			{ colId: "tools", headerName: "", exported: false },
		];
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={columns}
				rows={PLANTS.slice(0, 1)}
				rowId={plantId}
				exportName="plants"
			/>,
		);
		await screen.findByTestId(gridTestId.cell("p1", "name"));

		// Act
		await exportAs("CSV (selected columns)");
		await exportAs("CSV (all columns)");

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(2));
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"Name"',
			'"Alqueva"',
		]);
		expect((await downloads[1]?.text)?.split(/\r?\n/)).toEqual([
			'"Name","Technology"',
			'"Alqueva","hydro"',
		]);
	});

	test("the Export menu offers CSV and no JSON", async () => {
		// Arrange
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				exportName="plants"
			/>,
		);
		await screen.findByTestId(gridTestId.cell("p1", "name"));

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));

		// Assert
		expect(
			(await screen.findAllByRole("menuitem")).map((item) => item.textContent),
		).toEqual(["CSV (selected columns)", "CSV (all columns)"]);
	});

	test("a grid with no export name offers no export", async () => {
		// Act
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				filterPlaceholder="Filter…"
			/>,
		);

		// Assert
		await screen.findByTestId(gridTestId.cell("p1", "name"));
		expect(
			screen.queryByRole("button", { name: "Export" }),
		).not.toBeInTheDocument();
	});
});

test("a column refuses ag-grid's enterprise-only options at compile time", () => {
	// Act
	const columns: DataGridColumn<Plant>[] = [
		// @ts-expect-error
		{ field: "capacity", initialAggFunc: "sum" },
		// @ts-expect-error
		{ field: "capacity", defaultAggFunc: "sum" },
		// @ts-expect-error
		{ field: "technology", initialRowGroupIndex: 0 },
		// @ts-expect-error
		{ field: "technology", initialPivotIndex: 0 },
		// @ts-expect-error
		{ field: "technology", showRowGroup: true },
		// @ts-expect-error
		{ field: "technology", pivotSort: "asc" },
		// @ts-expect-error
		{ field: "name", mainMenuItems: [] },
		// @ts-expect-error
		{ field: "name", contextMenuItems: [] },
		// @ts-expect-error
		{ field: "name", chartDataType: "category" },
	];

	// Assert
	expect(columns).toHaveLength(9);
});

test("no rows shows the empty slot instead of the grid", () => {
	// Arrange
	const rows: Plant[] = [];

	// Act
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={rows}
			rowId={plantId}
			empty={<p>No plants yet</p>}
		/>,
	);

	// Assert
	expect(screen.getByText("No plants yet")).toBeInTheDocument();
	expect(screen.queryByRole("grid")).not.toBeInTheDocument();
});

test("a grid first shown empty reports its width once, when its rows arrive", async () => {
	// Arrange
	stubGridWidth(640);
	const onMeasured = vi.fn();
	const grid = (rows: Plant[]) => (
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={rows}
			rowId={plantId}
			empty={<p>No plants yet</p>}
			onMeasured={onMeasured}
		/>
	);
	const { rerender } = renderWithQuery(grid([]));

	// Act
	rerender(grid(PLANTS.slice(0, 1)));
	await screen.findByTestId(gridTestId.rowNode("p1"));
	rerender(grid(PLANTS));
	await screen.findByTestId(gridTestId.rowNode("p2"));

	// Assert
	expect(onMeasured).toHaveBeenCalledExactlyOnceWith(640);
});

test("a changed widthsReset restores a dragged column to its defined width", async () => {
	// Arrange
	const columns: DataGridColumn<Plant>[] = [
		{ field: "name", headerName: "Name", width: 200 },
		{ field: "technology", headerName: "Technology", width: 200 },
	];
	const grid = (reset: number) => (
		<DataGrid
			aria-label="Plants"
			columns={columns}
			rows={PLANTS}
			rowId={plantId}
			widthsReset={reset}
		/>
	);
	const { rerender, container } = renderWithQuery(grid(0));
	await screen.findByTestId(gridTestId.rowNode("p1"));
	const header = screen.getByTestId(gridTestId.headerCell("name"));
	const handle = container.querySelector(
		'[col-id="name"] .ag-header-cell-resize',
	);
	await userEvent.pointer([
		{
			keys: "[MouseLeft>]",
			target: handle as Element,
			coords: { clientX: 200 },
		},
		{ coords: { clientX: 320 } },
		{ keys: "[/MouseLeft]", coords: { clientX: 320 } },
	]);
	expect(header.style.width).toBe("320px");

	// Act
	rerender(grid(1));

	// Assert
	await waitFor(() => expect(header.style.width).toBe("200px"));
});

const edits: string[] = [];

function CapacityEditor({ row, close }: DataGridEditorProps<Plant>) {
	return (
		<input
			aria-label="New capacity"
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					edits.push(`${row.id}=${event.currentTarget.value}`);
					close();
				}
			}}
		/>
	);
}

const UnitContext = createContext("none");

function UnitEditor({ colId }: DataGridEditorProps<Plant>) {
	const unit = useContext(UnitContext);
	return <output aria-label="Editing">{`${colId} in ${unit}`}</output>;
}

describe("editing", () => {
	const EDITABLE_COLUMNS: DataGridColumn<Plant>[] = [
		{ field: "name", headerName: "Name" },
		{
			field: "capacity",
			headerName: "Capacity",
			editable: (plant) => plant.id !== "p3",
			editor: CapacityEditor,
			cellClass: (plant) => (plant?.capacity === 90 ? "small" : undefined),
		},
	];

	test("a double-click opens an editable cell's editor, which hands its edit to the caller and closes", async () => {
		// Arrange
		edits.length = 0;
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={EDITABLE_COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);
		const cell = await screen.findByTestId(gridTestId.cell("p2", "capacity"));

		// Act
		await userEvent.dblClick(cell);
		await userEvent.type(
			await screen.findByRole("textbox", { name: "New capacity" }),
			"1000{Enter}",
		);

		// Assert
		expect(edits).toEqual(["p2=1000"]);
		expect(screen.queryByLabelText("New capacity")).not.toBeInTheDocument();
		expect(cell).toHaveTextContent("300");
	});

	test("an editor stays open for as long as the person takes to type", async () => {
		// Arrange
		edits.length = 0;
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={EDITABLE_COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);
		// 100 ms a key: the edit outlasts ag-grid's 200 ms check that an open
		// editor's cell is still on the page.
		const person = userEvent.setup({ delay: 100 });

		// Act
		await person.dblClick(
			await screen.findByTestId(gridTestId.cell("p2", "capacity")),
		);
		await person.type(
			await screen.findByRole("textbox", { name: "New capacity" }),
			"1000{Enter}",
		);

		// Assert
		expect(edits).toEqual(["p2=1000"]);
	});

	test("an editor is told its column, and reads a context provided around the grid", async () => {
		// Arrange
		renderWithQuery(
			<UnitContext.Provider value="MW">
				<DataGrid
					aria-label="Plants"
					columns={[
						{ field: "name", headerName: "Name" },
						{
							field: "capacity",
							headerName: "Capacity",
							editable: true,
							editor: UnitEditor,
						},
					]}
					rows={PLANTS}
					rowId={plantId}
				/>
			</UnitContext.Provider>,
		);

		// Act
		await userEvent.dblClick(
			await screen.findByTestId(gridTestId.cell("p2", "capacity")),
		);

		// Assert
		expect(await screen.findByLabelText("Editing")).toHaveTextContent(
			"capacity in MW",
		);
	});

	test("a row the column does not allow editing opens no editor", async () => {
		// Arrange
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={EDITABLE_COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);

		// Act
		await userEvent.dblClick(
			await screen.findByTestId(gridTestId.cell("p3", "capacity")),
		);

		// Assert
		expect(screen.queryByLabelText("New capacity")).not.toBeInTheDocument();
	});

	test("a cell's class and a row's class follow their row", async () => {
		// Act
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={EDITABLE_COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				rowClasses={{ big: (plant) => plant.id === "p1" }}
			/>,
		);

		// Assert
		expect(
			await screen.findByTestId(gridTestId.cell("p3", "capacity")),
		).toHaveClass("small");
		expect(
			screen.getByTestId(gridTestId.cell("p2", "capacity")),
		).not.toHaveClass("small");
		expect(screen.getByTestId(gridTestId.rowNode("p1"))).toHaveClass("big");
		expect(screen.getByTestId(gridTestId.rowNode("p2"))).not.toHaveClass("big");
	});
});

test("a row's class leaves when its row no longer matches", async () => {
	// Arrange
	const big = { big: (plant: Plant) => plant.capacity > 500 };
	const { rerender } = renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={PLANTS}
			rowId={plantId}
			rowClasses={big}
		/>,
	);
	expect(await screen.findByTestId(gridTestId.rowNode("p1"))).toHaveClass(
		"big",
	);

	// Act
	rerender(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={PLANTS.map((plant) => ({ ...plant, capacity: 100 }))}
			rowId={plantId}
			rowClasses={big}
		/>,
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.rowNode("p1"))).not.toHaveClass("big"),
	);
});

test("a cell to focus is focused once the rows render", async () => {
	// Act
	renderWithQuery(
		<DataGrid
			aria-label="Plants"
			columns={COLUMNS}
			rows={PLANTS}
			rowId={plantId}
			focusCell={{ rowId: "p3", colId: "capacity" }}
		/>,
	);

	// Assert
	const cell = await screen.findByTestId(gridTestId.cell("p3", "capacity"));
	await waitFor(() => expect(cell).toHaveClass("ag-cell-focus"));
	expect(screen.getByTestId(gridTestId.cell("p1", "capacity"))).not.toHaveClass(
		"ag-cell-focus",
	);
});

describe("selection", () => {
	const checkbox = (rowId: string) =>
		screen.getByTestId(gridTestId.selectionColumnCheckbox(rowId));

	test("a selectable grid reports the row ids checked", async () => {
		// Arrange
		const reported: string[][] = [];
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				selection={{ selected: [], onChange: (ids) => reported.push(ids) }}
			/>,
		);
		await screen.findByTestId(gridTestId.rowNode("p2"));

		// Act
		await userEvent.click(checkbox("p2"));

		// Assert
		expect(reported.at(-1)).toEqual(["p2"]);
	});

	test("the header checkbox selects only the rows the quick filter shows", async () => {
		// Arrange
		const reported: string[][] = [];
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				filterPlaceholder="Filter…"
				selection={{ selected: [], onChange: (ids) => reported.push(ids) }}
			/>,
		);
		await screen.findByTestId(gridTestId.rowNode("p2"));
		await userEvent.type(
			screen.getByRole("textbox", { name: "Filter…" }),
			"solar",
		);
		await waitFor(() =>
			expect(
				screen.queryByTestId(gridTestId.rowNode("p1")),
			).not.toBeInTheDocument(),
		);

		// Act
		await userEvent.click(
			screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
		);

		// Assert
		expect(reported.at(-1)).toEqual(["p2"]);
	});

	test("the grid checks the rows it is told are selected", async () => {
		// Arrange
		const { rerender } = renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				selection={{ selected: ["p1", "p3"], onChange: () => {} }}
			/>,
		);
		await screen.findByTestId(gridTestId.rowNode("p2"));
		await waitFor(() => expect(checkbox("p1")).toBeChecked());

		// Act
		rerender(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				selection={{ selected: ["p2"], onChange: () => {} }}
			/>,
		);

		// Assert
		await waitFor(() => expect(checkbox("p2")).toBeChecked());
		expect(checkbox("p1")).not.toBeChecked();
		expect(checkbox("p3")).not.toBeChecked();
	});

	test("a grid with no selection has no checkboxes", async () => {
		// Act
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);

		// Assert
		await screen.findByTestId(gridTestId.rowNode("p2"));
		expect(
			screen.queryByTestId(gridTestId.selectionColumnCheckbox("p2")),
		).not.toBeInTheDocument();
	});
});

describe("a header's end content", () => {
	const withEnd = (end: ReactNode): DataGridColumn<Plant>[] => [
		{ field: "name", headerName: "Name" },
		{ field: "technology", headerName: "Technology", headerEnd: end },
		{ field: "capacity", headerName: "Capacity" },
	];

	test("Tab from a header whose end holds no control moves to the next header", async () => {
		// Arrange
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={withEnd(<span>2 series</span>)}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);
		const user = userEvent.setup();
		const technology = await screen.findByTestId(
			gridTestId.headerCell("technology"),
		);
		technology.focus();

		// Act
		await user.tab();

		// Assert
		expect(screen.getByTestId(gridTestId.headerCell("capacity"))).toHaveFocus();
	});

	test("Shift+Tab from the control in a header's end returns to that header", async () => {
		// Arrange
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={withEnd(<a href="/series">2 series</a>)}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);
		const user = userEvent.setup();
		const technology = await screen.findByTestId(
			gridTestId.headerCell("technology"),
		);
		(await screen.findByRole("link", { name: "2 series" })).focus();

		// Act
		await user.tab({ shift: true });

		// Assert
		expect(technology).toHaveFocus();
	});
});

describe("a row's keyboard and controls", () => {
	afterEach(() => {
		window.location.hash = "";
	});

	test("Enter on a cell opens its row", async () => {
		// Arrange
		const onRowOpen = vi.fn();
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
				onRowOpen={onRowOpen}
			/>,
		);
		const cell = await screen.findByTestId(gridTestId.cell("p3", "name"));

		// Act
		cell.focus();
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(onRowOpen).toHaveBeenCalledExactlyOnceWith(PLANTS[2]);
	});

	test("Enter on a cell holding a link follows the link, not the row", async () => {
		// Arrange
		const onRowOpen = vi.fn();
		const linked: DataGridColumn<Plant>[] = [
			{
				field: "name",
				headerName: "Name",
				cellRenderer: ({ value }: { value: string }) => (
					<a href={`#${value}`}>{value}</a>
				),
			},
		];
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={linked}
				rows={PLANTS}
				rowId={plantId}
				onRowOpen={onRowOpen}
			/>,
		);
		const cell = await screen.findByTestId(gridTestId.cell("p2", "name"));

		// Act
		cell.focus();
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(window.location.hash).toBe("#Cestas");
		expect(onRowOpen).not.toHaveBeenCalled();
	});

	test("Enter on a cell holding a select moves focus into it", async () => {
		// Arrange
		const onRowOpen = vi.fn();
		const withSelect: DataGridColumn<Plant>[] = [
			{
				colId: "pick",
				headerName: "Pick",
				cellRenderer: () => (
					<select aria-label="Pick">
						<option>act</option>
					</select>
				),
			},
		];
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={withSelect}
				rows={PLANTS.slice(0, 1)}
				rowId={plantId}
				onRowOpen={onRowOpen}
			/>,
		);
		const select = await screen.findByRole("combobox", { name: "Pick" });

		// Act
		(select.closest(".ag-cell") as HTMLElement).focus();
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(select).toHaveFocus();
		expect(onRowOpen).not.toHaveBeenCalled();
	});

	test.each([
		{
			name: "select",
			control: () => (
				<select aria-label="Pick">
					<option>act</option>
				</select>
			),
		},
		{
			name: "textarea",
			control: () => <textarea aria-label="Note" defaultValue="act" />,
		},
	])(
		"a click on a $name in a cell does not open its row",
		async ({ name, control }) => {
			// Arrange
			const onRowOpen = vi.fn();
			const withControl: DataGridColumn<Plant>[] = [
				{ field: "name", headerName: "Name" },
				{ colId: "control", headerName: "Control", cellRenderer: control },
			];
			renderWithQuery(
				<DataGrid
					aria-label="Plants"
					columns={withControl}
					rows={PLANTS.slice(0, 1)}
					rowId={plantId}
					onRowOpen={onRowOpen}
				/>,
			);
			await screen.findByText("Alqueva");

			// Act
			await userEvent.click(
				document.querySelector(`.ag-cell ${name}`) as Element,
			);

			// Assert
			expect(onRowOpen).not.toHaveBeenCalled();
		},
	);
});

describe("a grid's name", () => {
	test("the grid is named by its label", async () => {
		// Arrange
		renderWithQuery(
			<DataGrid
				aria-label="Plants"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);

		// Assert
		expect(
			await screen.findByRole("grid", { name: "Plants" }),
		).toBeInTheDocument();
	});

	test("a new label renames the grid", async () => {
		// Arrange
		const { rerender } = renderWithQuery(
			<DataGrid
				aria-label="Before"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);
		await screen.findByRole("grid", { name: "Before" });

		// Act
		rerender(
			<DataGrid
				aria-label="After"
				columns={COLUMNS}
				rows={PLANTS}
				rowId={plantId}
			/>,
		);

		// Assert
		expect(screen.getByRole("grid", { name: "After" })).toBeInTheDocument();
	});
});
