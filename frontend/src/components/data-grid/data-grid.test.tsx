import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import axe from "axe-core";
import {
	createContext,
	createRef,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { SHEET_SELECTION_COLUMN } from "@/components/data-grid/data-grid";
import { endPopupEdit } from "@/components/data-grid/editor";
import { gridTestId, watchScroll } from "@/components/data-grid/testing";
import { gridTheme } from "@/components/data-grid/theme";
import { captureDownloads } from "@/test/download";
import {
	act,
	fireEvent,
	renderWithQuery as render,
	// biome-ignore lint/plugin/no-bare-render: the locale test supplies its own I18nProvider.
	render as renderBare,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import {
	DataGrid,
	type DataGridColumn,
	type DataGridColumnGroup,
	type DataGridColumnOrGroup,
	type DataGridEditorProps,
	type DataGridFilters,
	type DataGridHandle,
	gridEdition,
} from ".";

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

const plantId = (plant: Plant) => plant.id;

const COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name" },
	{ field: "capacity", headerName: "Capacity" },
];

const keepAllButCestas = (plant: Plant) => plant.id !== "p2";

// Keeps a fresh object of what the grid reports, as a page does.
function ReportingHost({ onReport }: { onReport: () => void }) {
	const [, setReport] = useState({});
	return (
		<DataGrid
			aria-label="Plants"
			look="sheet"
			rowId={plantId}
			columns={[{ field: "name", headerName: "Name" }]}
			rows={PLANTS}
			rowFilter={keepAllButCestas}
			onShownChange={(count, filtered) => {
				onReport();
				setReport({ count, filtered });
			}}
		/>
	);
}

afterEach(() => {
	window.location.hash = "";
});

test("shows each row's cells and hands a clicked row to the handler", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);

	// Act
	await userEvent.click(await screen.findByText("Cestas"));

	// Assert
	expect(screen.getByText("Alqueva")).toBeInTheDocument();
	expect(screen.getByText("90")).toBeInTheDocument();
	expect(screen.getByText("Capacity")).toBeInTheDocument();
	expect(onRowOpen).toHaveBeenCalledExactlyOnceWith(PLANTS[1]);
});

test("every column renders, however far right it starts", async () => {
	// Arrange
	const columns: DataGridColumn<Plant>[] = [
		{ field: "id", headerName: "Id" },
		{ field: "name", headerName: "Name" },
		{ field: "technology", headerName: "Technology" },
		{ field: "capacity", headerName: "Capacity" },
	];

	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={columns}
			rows={PLANTS}
		/>,
	);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("p3", "capacity")),
	).toHaveTextContent("90");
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
	"a click on a $name in a cell does not click its row",
	async ({ name, control }) => {
		// Arrange
		const onRowOpen = vi.fn();
		const withControl: DataGridColumn<Plant>[] = [
			{ field: "name", headerName: "Name" },
			{ headerName: "Control", cellRenderer: control },
		];
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={withControl}
				rows={PLANTS.slice(0, 1)}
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

test("Enter on a cell opens its row", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);
	const cell = (await screen.findByText("Tarifa")).closest(".ag-cell");

	// Act
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(onRowOpen).toHaveBeenCalledExactlyOnceWith(PLANTS[2]);
});

test("a column's own opener takes a double-click and Enter on its cells, and a click there opens nothing", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	const onOpen = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[COLUMNS[0] as DataGridColumn<Plant>, { ...COLUMNS[1], onOpen }]}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);
	const cell = (await screen.findByText("90")).closest(".ag-cell");

	// Act
	await userEvent.dblClick(cell as HTMLElement);
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(onOpen).toHaveBeenCalledTimes(2);
	expect(onOpen).toHaveBeenCalledWith(PLANTS[2]);
	expect(onRowOpen).not.toHaveBeenCalled();
});

test("a click on a cell whose column id holds an apostrophe leaves the row to the column's opener", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					colId: "A'Chruach",
					headerName: "A'Chruach",
					valueGetter: ({ data }) => data?.name,
					onOpen: vi.fn(),
				},
			]}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);

	// Act
	await userEvent.click(await screen.findByText("Tarifa"));

	// Assert
	expect(onRowOpen).not.toHaveBeenCalled();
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
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={linked}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);
	const cell = (await screen.findByRole("link", { name: "Cestas" })).closest(
		".ag-cell",
	);

	// Act
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(window.location.hash).toBe("#Cestas");
	expect(onRowOpen).not.toHaveBeenCalled();
});

function NameEditor({ row }: DataGridEditorProps<Plant>) {
	return <input aria-label={`Name of ${row.name}`} defaultValue={row.name} />;
}

test("Enter on an editable cell holding a button presses the button and opens no editor", async () => {
	// Arrange
	const pressed = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					field: "name",
					headerName: "Name",
					editable: true,
					editor: NameEditor,
					cellRenderer: ({ value }: { value: string }) => (
						<button type="button" onClick={() => pressed(value)}>
							{value}
						</button>
					),
				},
			]}
			rows={PLANTS}
		/>,
	);
	const cell = (await screen.findByRole("button", { name: "Cestas" })).closest(
		".ag-cell",
	);

	// Act
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(pressed).toHaveBeenCalledWith("Cestas");
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(screen.queryByRole("textbox", { name: "Name of Cestas" })).toBeNull();
});

test("Enter on an editable cell holding an input in a label moves focus into the input and opens no editor", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					field: "name",
					headerName: "Name",
					editable: true,
					editor: NameEditor,
					cellRenderer: ({ value }: { value: string }) => (
						<label>
							{value}
							<input aria-label={`Note on ${value}`} />
						</label>
					),
				},
			]}
			rows={PLANTS}
		/>,
	);
	const input = await screen.findByRole("textbox", { name: "Note on Cestas" });
	const cell = input.closest(".ag-cell");

	// Act
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(input).toHaveFocus());
	expect(screen.queryByRole("textbox", { name: "Name of Cestas" })).toBeNull();
});

test("Enter on an editable cell whose only control is disabled opens its editor", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					field: "name",
					headerName: "Name",
					editable: true,
					editor: NameEditor,
					cellRenderer: ({ value }: { value: string }) => (
						<button type="button" disabled>
							{value}
						</button>
					),
				},
			]}
			rows={PLANTS}
		/>,
	);
	const cell = (await screen.findByRole("button", { name: "Cestas" })).closest(
		".ag-cell",
	);

	// Act
	(cell as HTMLElement).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "Name of Cestas" }),
	).toBeVisible();
});

test("Enter on an editable cell with no control opens its editor", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					field: "name",
					headerName: "Name",
					editable: true,
					editor: NameEditor,
				},
			]}
			rows={PLANTS}
		/>,
	);
	const cell = await screen.findByTestId(gridTestId.cell("p2", "name"));

	// Act
	cell.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "Name of Cestas" }),
	).toBeVisible();
});

test("the grid is named by its label", async () => {
	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
		/>,
	);

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Plants" }),
	).toBeInTheDocument();
});

test("a new label renames the grid", async () => {
	// Arrange
	const { rerender } = render(
		<DataGrid
			aria-label="Before"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
		/>,
	);
	await screen.findByRole("grid", { name: "Before" });

	// Act
	rerender(
		<DataGrid
			aria-label="After"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
		/>,
	);

	// Assert
	expect(screen.getByRole("grid", { name: "After" })).toBeInTheDocument();
});

test("Enter on a cell holding a select moves focus into it", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	const withSelect: DataGridColumn<Plant>[] = [
		{
			headerName: "Pick",
			cellRenderer: () => (
				<select aria-label="Pick">
					<option>act</option>
				</select>
			),
		},
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={withSelect}
			rows={PLANTS.slice(0, 1)}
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

test("a sortable header announces its hint in Conductor's words", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[{ field: "name", headerName: "Name", sortable: true }]}
			rows={PLANTS}
		/>,
	);
	const header = await screen.findByRole("columnheader", { name: "Name" });

	// Act
	header.focus();

	// Assert
	expect(await screen.findByText(/Press Enter to sort/)).toBeInTheDocument();
});

test("an empty table says so in Conductor's words", async () => {
	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={[]}
		/>,
	);

	// Assert
	expect(await screen.findByText("No rows to show")).toBeInTheDocument();
});

test("a link in a cell is followed without also clicking its row", async () => {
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
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={linked}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);

	// Act
	await userEvent.click(await screen.findByRole("link", { name: "Tarifa" }));

	// Assert
	expect(window.location.hash).toBe("#Tarifa");
	expect(onRowOpen).not.toHaveBeenCalled();
});

test("a click whose press began on a control in a cell does not open its row, though the control moved before the release", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	const controlled: DataGridColumn<Plant>[] = [
		{
			field: "name",
			headerName: "Name",
			cellRenderer: ({ value }: { value: string }) => (
				<button type="button">{`Actions for ${value}`}</button>
			),
		},
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={controlled}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);
	const button = await screen.findByRole("button", {
		name: "Actions for Tarifa",
	});
	const cell = button.closest<HTMLElement>("[role=gridcell]");
	if (cell === null) throw new Error("the button is not in a cell");

	// Act
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: button },
		{ keys: "[/MouseLeft]", target: cell },
	]);

	// Assert
	expect(onRowOpen).not.toHaveBeenCalled();
});

test("a double-click whose presses began on a control in a cell does not run that column's opener", async () => {
	// Arrange
	const onOpen = vi.fn();
	const controlled: DataGridColumn<Plant>[] = [
		{
			field: "name",
			headerName: "Name",
			onOpen,
			cellRenderer: ({ value }: { value: string }) => (
				<button type="button">{`Actions for ${value}`}</button>
			),
		},
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={controlled}
			rows={PLANTS}
		/>,
	);
	const button = await screen.findByRole("button", {
		name: "Actions for Tarifa",
	});
	const cell = button.closest<HTMLElement>("[role=gridcell]");
	if (cell === null) throw new Error("the button is not in a cell");

	// Act
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: button },
		{ keys: "[/MouseLeft]", target: cell },
		{ keys: "[MouseLeft>]", target: button },
		{ keys: "[/MouseLeft]", target: cell },
	]);

	// Assert
	expect(onOpen).not.toHaveBeenCalled();
});

test("once a press on a cell's control is released, a click with no press, as a screen reader sends, opens its row", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	const controlled: DataGridColumn<Plant>[] = [
		{
			field: "name",
			headerName: "Name",
			cellRenderer: ({ value }: { value: string }) => (
				<span>
					{value} <button type="button">{`Actions for ${value}`}</button>
				</span>
			),
		},
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={controlled}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);
	const button = await screen.findByRole("button", {
		name: "Actions for Tarifa",
	});
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: button },
		{ keys: "[/MouseLeft]", target: document.body },
	]);
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
	const cell = button.closest<HTMLElement>("[role=gridcell]");
	if (cell === null) throw new Error("the button is not in a cell");

	// Act
	fireEvent.click(cell);

	// Assert
	await waitFor(() =>
		expect(onRowOpen).toHaveBeenCalledExactlyOnceWith(PLANTS[2]),
	);
});

test("just after a tap on a control in one row, a click with no press in another row opens that row", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	const controlled: DataGridColumn<Plant>[] = [
		{
			field: "name",
			headerName: "Name",
			cellRenderer: ({ value }: { value: string }) => (
				<span>
					{value} <button type="button">{`Actions for ${value}`}</button>
				</span>
			),
		},
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={controlled}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);
	const button = await screen.findByRole("button", {
		name: "Actions for Tarifa",
	});
	await userEvent.pointer([
		{ keys: "[TouchA>]", target: button },
		{ keys: "[/TouchA]", target: button },
	]);
	const other = (await screen.findByText("Cestas")).closest<HTMLElement>(
		"[role=gridcell]",
	);
	if (other === null) throw new Error("Cestas is not in a cell");

	// Act
	fireEvent.click(other);

	// Assert
	await waitFor(() =>
		expect(onRowOpen).toHaveBeenCalledExactlyOnceWith(PLANTS[1]),
	);
});

test("just after a tap on a control, a click with no press in the same row opens it", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	const controlled: DataGridColumn<Plant>[] = [
		{
			field: "name",
			headerName: "Name",
			cellRenderer: ({ value }: { value: string }) => (
				<span>
					{value} <button type="button">{`Actions for ${value}`}</button>
				</span>
			),
		},
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={controlled}
			rows={PLANTS}
			onRowOpen={onRowOpen}
		/>,
	);
	const button = await screen.findByRole("button", {
		name: "Actions for Tarifa",
	});
	await userEvent.pointer([
		{ keys: "[TouchA>]", target: button },
		{ keys: "[/TouchA]", target: button },
	]);
	const cell = button.closest<HTMLElement>("[role=gridcell]");
	if (cell === null) throw new Error("the button is not in a cell");

	// Act
	fireEvent.click(cell);

	// Assert
	await waitFor(() =>
		expect(onRowOpen).toHaveBeenCalledExactlyOnceWith(PLANTS[2]),
	);
});

test("a click whose press began on a control in a cell does not open that cell's column, though the control moved before the release", async () => {
	// Arrange
	const onOpen = vi.fn();
	const controlled: DataGridColumn<Plant>[] = [
		{
			field: "name",
			headerName: "Name",
			openOnClick: true,
			onOpen,
			cellRenderer: ({ value }: { value: string }) => (
				<button type="button">{`Actions for ${value}`}</button>
			),
		},
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={controlled}
			rows={PLANTS}
		/>,
	);
	const button = await screen.findByRole("button", {
		name: "Actions for Tarifa",
	});
	const cell = button.closest<HTMLElement>("[role=gridcell]");
	if (cell === null) throw new Error("the button is not in a cell");

	// Act
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: button },
		{ keys: "[/MouseLeft]", target: cell },
	]);

	// Assert
	expect(onOpen).not.toHaveBeenCalled();
});

test("under .dark the header and rows take the dark tokens", async () => {
	// Arrange
	const style = document.createElement("style");
	style.textContent = readFileSync(
		resolve(import.meta.dirname, "../../styles.css"),
		"utf8",
	);
	document.head.append(style);
	onTestFinished(() => style.remove());
	const token = (name: string) => {
		const probe = document.createElement("i");
		probe.style.color = `var(${name})`;
		document.body.append(probe);
		const color = getComputedStyle(probe).color;
		probe.remove();
		return color;
	};
	const lightCard = token("--card");
	document.documentElement.classList.add("dark");

	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
		/>,
	);
	await screen.findByText("Alqueva");

	// Assert
	const header = screen.getByText("Name").closest(".ag-header-cell");
	const row = screen.getByText("Alqueva").closest(".ag-row");
	expect(header).not.toBeNull();
	expect(row).not.toBeNull();
	expect(token("--card")).not.toBe(lightCard);
	expect(getComputedStyle(header as Element).color).toBe(
		token("--foreground-secondary"),
	);
	expect(getComputedStyle(row as Element).backgroundColor).toBe(
		token("--card"),
	);
});

test("passes an axe check", async () => {
	// Arrange
	const { container } = render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
		/>,
	);
	await screen.findByText("Alqueva");

	// Act
	const { violations } = await axe.run(container);

	// Assert
	expect(violations).toEqual([]);
});

test("a set filter and grouping map to the edition the grid has", async () => {
	// Arrange
	const community = gridEdition() === "community";
	const technologyFilter = { source: "column-filter" } as const;
	const columns: DataGridColumn<Plant>[] = [
		{ field: "name", headerName: "Name" },
		{
			field: "technology",
			headerName: "Technology",
			filter: "set",
			groupBy: true,
		},
	];

	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={columns}
			rows={PLANTS}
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
	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					field: "capacity",
					headerName: "Capacity",
					numeric: true,
					cellClass: "font-medium",
				},
			]}
			rows={PLANTS}
		/>,
	);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	).toHaveClass("ag-right-aligned-cell", "tabular-nums", "font-medium");
});

test("no rows shows the page's empty state in place of the grid", async () => {
	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={[]}
			empty={<p>Nothing planted</p>}
		/>,
	);

	// Assert
	expect(await screen.findByText("Nothing planted")).toBeInTheDocument();
	expect(screen.queryByRole("grid")).not.toBeInTheDocument();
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

test("a grid sized to its rows grows with them instead of scrolling", async () => {
	// Act
	const { container } = render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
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

test("a row's class follows its row", async () => {
	// Arrange
	const big = { big: (plant: Plant) => plant.capacity > 500 };
	const { rerender } = render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			rowClasses={big}
		/>,
	);
	expect(await screen.findByTestId(gridTestId.rowNode("p1"))).toHaveClass(
		"big",
	);
	expect(screen.getByTestId(gridTestId.rowNode("p2"))).not.toHaveClass("big");

	// Act
	rerender(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS.map((plant) => ({ ...plant, capacity: 100 }))}
			rowClasses={big}
		/>,
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.rowNode("p1"))).not.toHaveClass("big"),
	);
});

test("a column filter speaks the active locale, not AG Grid's English", async () => {
	// Arrange
	const translated = setupI18n({
		locale: "xx",
		messages: { xx: {} },
		missing: "Traduit",
	});
	renderBare(
		<I18nProvider i18n={translated}>
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={[{ field: "name", headerName: "Name", filter: "text" }]}
				rows={PLANTS}
			/>
		</I18nProvider>,
	);

	// Act
	await userEvent.click(
		await screen.findByTestId(gridTestId.headerFilterButton("name")),
	);

	// Assert
	const popup = await screen.findByTestId(
		gridTestId.textFilterInstanceInput({ source: "column-filter" }),
	);
	expect(popup).toHaveAttribute("placeholder", "Traduit");
	expect(document.body).not.toHaveTextContent("Contains");
});

test("a one-row grid with a foot opens a filter outside its own box, where a second condition applies and Escape closes it", async () => {
	// Arrange
	const filter = { source: "column-filter" } as const;
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{ field: "name", headerName: "Name" },
				{ field: "capacity", headerName: "Capacity", filter: "number" },
			]}
			rows={PLANTS.slice(0, 1)}
			foot={<span>Foot</span>}
		/>,
	);
	const button = await screen.findByTestId(
		gridTestId.headerFilterButton("capacity"),
	);
	const values = () =>
		screen.getAllByRole("spinbutton", { name: "Filter Value" });

	// Act
	await userEvent.click(button);
	await userEvent.type(
		await screen.findByTestId(gridTestId.numberFilterInstanceInput(filter)),
		"100",
	);
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("p1", "name"))).toBeNull(),
	);
	// AG Grid names neither of its AND / OR radios.
	const [, or] = screen.getAllByTestId(
		gridTestId.filterConditionRadioButton(filter, ""),
	);
	await userEvent.click(or as HTMLElement);
	await waitFor(() => expect(values()).toHaveLength(2));
	const second = values()[1] as HTMLElement;
	await userEvent.type(second, "520");

	// Assert
	expect(
		screen.getByRole("grid", { name: "Plants" }).closest("[data-grid]"),
	).not.toContainElement(second);
	expect(
		await screen.findByTestId(gridTestId.cell("p1", "name")),
	).toHaveTextContent("Alqueva");
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(second).not.toBeInTheDocument());
});

test("a grid with a foot watches the header of the grid that returns after its empty state", async () => {
	// Arrange
	const observers: { watching: Set<Element> }[] = [];
	vi.stubGlobal(
		"ResizeObserver",
		class {
			watching = new Set<Element>();
			constructor() {
				observers.push(this);
			}
			observe(element: Element) {
				this.watching.add(element);
			}
			unobserve(element: Element) {
				this.watching.delete(element);
			}
			disconnect() {
				this.watching.clear();
			}
		},
	);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
		function (this: HTMLElement) {
			return this.classList.contains("ag-header") ? 30 : 0;
		},
	);
	onTestFinished(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});
	const grid = (rows: Plant[]) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={rows}
			empty={<p>Loading</p>}
			foot={<span>Foot</span>}
		/>
	);
	const { rerender } = render(grid(PLANTS));
	await screen.findByTestId(gridTestId.cell("p1", "name"));
	rerender(grid([]));
	await screen.findByText("Loading");

	// Act
	rerender(grid(PLANTS));
	await screen.findByTestId(gridTestId.cell("p1", "name"));

	// Assert
	await waitFor(() => {
		const headers = observers
			.flatMap(({ watching }) => [...watching])
			.filter((element) => element.classList.contains("ag-header"));
		expect(headers).toHaveLength(1);
		expect(headers[0]).toBeInTheDocument();
	});
});

test("a grid with a foot keeps room for its message when a filter hides every row, and shrinks to its header with no rows", async () => {
	// Arrange
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
		function (this: HTMLElement) {
			return this.classList.contains("ag-header") ? 30 : 0;
		},
	);
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	const grid = (rows: Plant[]) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={rows}
			rowFilter={() => false}
			foot={<span>Foot</span>}
		/>
	);
	const heightOf = () =>
		screen
			.getByRole("grid", { name: "Plants" })
			.closest<HTMLElement>('[style*="flex: 0 1 auto"]')?.style.height;

	// Act
	const { rerender } = render(grid(PLANTS));

	// Assert
	await waitFor(() => expect(heightOf()).toBe("270px"));

	// Act
	rerender(grid([]));

	// Assert
	await waitFor(() => expect(heightOf()).toBe("30px"));
});

test("a grid that shrinks to its rows with no foot ends at its header when it has no rows and nothing to say", async () => {
	// Arrange
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
		function (this: HTMLElement) {
			return this.classList.contains("ag-header") ? 30 : 0;
		},
	);
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	const grid = (rows: Plant[]) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={rows}
			rowFilter={() => false}
			noRows={null}
			shrinkToRows
		/>
	);
	const heightOf = () =>
		screen
			.getByRole("grid", { name: "Plants" })
			.closest<HTMLElement>('[style*="flex: 0 1 auto"]')?.style.height;

	// Act
	const { rerender } = render(grid(PLANTS));

	// Assert
	await waitFor(() => expect(heightOf()).toBe("270px"));

	// Act
	rerender(grid([]));

	// Assert
	await waitFor(() => expect(heightOf()).toBe("30px"));
});

test("a grid with pinned bottom rows shrinks to its rows and them, so they follow the last row", async () => {
	// Arrange
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
		function (this: HTMLElement) {
			if (this.classList.contains("ag-header")) return 30;
			return this.classList.contains("ag-grid-pinned-bottom-rows-container")
				? 43
				: 0;
		},
	);
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	const [first, second, total] = PLANTS as [Plant, Plant, Plant];

	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={[first, second]}
			pinnedBottomRows={[total]}
		/>,
	);

	// Assert
	await waitFor(() =>
		expect(
			screen
				.getByRole("grid", { name: "Plants" })
				.closest<HTMLElement>('[style*="flex: 0 1 auto"]')?.style.height,
			// The 30px header, two 42px rows, and the pinned row with its 1px border.
		).toBe("157px"),
	);
});

function CapacityEditor({ row, close }: DataGridEditorProps<Plant>) {
	const edit = useContext(PlantEdit);
	const input = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		input.current?.focus();
	}, []);
	return (
		<input
			ref={input}
			aria-label={`Capacity of ${row.name}`}
			defaultValue={row.capacity}
			onKeyDown={(event) => {
				if (event.key !== "Enter") return;
				const capacity = Number(event.currentTarget.value);
				if (capacity === row.capacity) {
					close("down");
					return;
				}
				edit(row.id, capacity);
				close("down", { landed: (each) => each.capacity === capacity });
			}}
		/>
	);
}

const PlantEdit = createContext<(id: string, capacity: number) => void>(
	() => {},
);

// Plants sorted by an editable capacity, whose edits land only in `edits`.
const sortedByCapacity =
	(
		edits: { id: string; capacity: number }[],
		rowFilter?: ((row: Plant) => boolean) | null,
	) =>
	(rows: Plant[]) => (
		<PlantEdit value={(id, capacity) => edits.push({ id, capacity })}>
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={[
					{ field: "name", headerName: "Name" },
					{
						field: "capacity",
						headerName: "Capacity",
						editable: true,
						editor: CapacityEditor,
					},
				]}
				rows={rows}
				rowFilter={rowFilter}
				sort={{ colId: "capacity", direction: "asc" }}
				sortOnClient
			/>
		</PlantEdit>
	);

const rowIndexOf = (id: string) =>
	screen
		.getByTestId(gridTestId.cell(id, "capacity"))
		.closest("[role=row]")
		?.getAttribute("aria-rowindex");

test("Enter after an edit follows its row's re-sort though another row's update lands first", async () => {
	// Arrange
	const edits: { id: string; capacity: number }[] = [];
	const grid = sortedByCapacity(edits);
	const { rerender } = render(grid(PLANTS));
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("p3", "capacity")),
	);
	const input = await screen.findByRole("textbox", {
		name: "Capacity of Tarifa",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "400{Enter}");
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "capacity"))).toHaveFocus(),
	);
	const renamed = PLANTS.map((plant) =>
		plant.id === "p1" ? { ...plant, name: "Alqueva II" } : plant,
	);

	// Act
	rerender(grid(renamed));
	await screen.findByText("Alqueva II");
	rerender(
		grid(
			renamed.map((plant) =>
				plant.id === "p3" ? { ...plant, capacity: 400 } : plant,
			),
		),
	);

	// Assert
	expect(edits).toEqual([{ id: "p3", capacity: 400 }]);
	await waitFor(() =>
		expect(
			screen
				.getByTestId(gridTestId.cell("p3", "capacity"))
				.closest("[role=row]"),
		).toHaveAttribute("aria-rowindex", "3"),
	);
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "capacity"))).toHaveFocus(),
	);
});

const aboveFifty = (plant: Plant) => plant.capacity > 50;

test("Enter after an edit that filters its own row out leaves the focus on the row that was below it", async () => {
	// Arrange
	const edits: { id: string; capacity: number }[] = [];
	const grid = sortedByCapacity(edits, aboveFifty);
	const { rerender } = render(grid(PLANTS));
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("p3", "capacity")),
	);
	const input = await screen.findByRole("textbox", {
		name: "Capacity of Tarifa",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "10{Enter}");
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "capacity"))).toHaveFocus(),
	);

	// Act
	rerender(
		grid(
			PLANTS.map((plant) =>
				plant.id === "p3" ? { ...plant, capacity: 10 } : plant,
			),
		),
	);

	// Assert
	expect(edits).toEqual([{ id: "p3", capacity: 10 }]);
	await waitFor(() =>
		expect(screen.queryByText("Tarifa")).not.toBeInTheDocument(),
	);
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "capacity"))).toHaveFocus(),
	);
});

test.each([
	["Escape leaves the focus on the row that was below it", "{Escape}"],
	["Enter leaves the focus on the row it moved to", "{Enter}"],
])(
	"a row an update filters out while its editor is open stays until the editor closes, when %s",
	async (_, key) => {
		// Arrange
		const grid = (rows: Plant[]) =>
			sortedByCapacity([], (plant) => plant.capacity > 50)(rows);
		const { rerender } = render(grid(PLANTS));
		await userEvent.dblClick(
			await screen.findByTestId(gridTestId.cell("p3", "capacity")),
		);
		const input = await screen.findByRole("textbox", {
			name: "Capacity of Tarifa",
		});

		// Act
		rerender(
			grid(
				PLANTS.map((plant) =>
					plant.id === "p3"
						? { ...plant, capacity: 10 }
						: plant.id === "p1"
							? { ...plant, name: "Alqueva II" }
							: plant,
				),
			),
		);

		// Assert
		await screen.findByText("Alqueva II");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		expect(input).toHaveFocus();
		expect(screen.getByText("Tarifa")).toBeInTheDocument();

		// Act
		await userEvent.clear(input);
		await userEvent.type(input, `10${key}`);

		// Assert
		await waitFor(() =>
			expect(screen.queryByText("Tarifa")).not.toBeInTheDocument(),
		);
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("p2", "capacity")),
			).toHaveFocus(),
		);
	},
);

describe("a row above an open editor", () => {
	const grid = (kept: ((row: Plant) => boolean) | null, rows = PLANTS) =>
		sortedByCapacity([], kept)(rows);
	const all = () => true;
	const notFirst = (plant: Plant) => plant.id !== FIRST.id;
	const byCapacity = [...PLANTS].sort((a, b) => a.capacity - b.capacity);
	const [FIRST, SECOND, THIRD] = byCapacity as [Plant, Plant, Plant];

	test.each([
		["dropped by a filter", grid(all), grid(notFirst)],
		["returned by a filter", grid(notFirst), grid(all)],
		["dropped by a filter put on", grid(null), grid(notFirst)],
		["returned by a filter taken off", grid(notFirst), grid(null)],
		["removed by an update", grid(all), grid(all, PLANTS.filter(notFirst))],
		[
			"moved below it by an update",
			grid(all),
			grid(
				all,
				PLANTS.map((plant) =>
					plant === FIRST ? { ...plant, capacity: 1e6 } : plant,
				),
			),
		],
	])(
		"%s leaves the editor as it was, and Tab goes on from it",
		async (_, before, after) => {
			// Arrange
			const { rerender } = render(before);
			await userEvent.dblClick(
				await screen.findByTestId(gridTestId.cell(SECOND.id, "capacity")),
			);
			const input = await screen.findByRole<HTMLInputElement>("textbox", {
				name: `Capacity of ${SECOND.name}`,
			});
			const index = rowIndexOf(SECOND.id);
			await userEvent.clear(input);
			await userEvent.type(input, "123");
			input.setSelectionRange(1, 2);
			const blurred = vi.fn();
			input.addEventListener("blur", blurred);

			// Act
			rerender(after);
			await waitFor(() => expect(rowIndexOf(SECOND.id)).not.toBe(index));

			// Assert
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));
			});
			expect(input).toHaveFocus();
			expect(input).toHaveValue("123");
			expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2]);
			expect(blurred).not.toHaveBeenCalled();

			// Act
			await userEvent.tab();

			// Assert
			await waitFor(() =>
				expect(
					screen.getByRole("textbox", { name: `Capacity of ${THIRD.name}` }),
				).toHaveFocus(),
			);
		},
	);

	test("in a grid mounted with no row filter, a first one mid-edit still applies, ending the edit", async () => {
		// Arrange
		const { rerender } = render(sortedByCapacity([])(PLANTS));
		await userEvent.dblClick(
			await screen.findByTestId(gridTestId.cell(SECOND.id, "capacity")),
		);
		await screen.findByRole("textbox", {
			name: `Capacity of ${SECOND.name}`,
		});

		// Act
		rerender(grid(notFirst));

		// Assert
		await waitFor(() =>
			expect(screen.queryByText(FIRST.name)).not.toBeInTheDocument(),
		);
		await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
	});

	test.each([
		["Escape", () => userEvent.keyboard("{Escape}")],
		["the page", async () => void act(() => endPopupEdit())],
	])(
		"that a filter drops leaves the focus on the edited row once %s closes the editor",
		async (_, close) => {
			// Arrange
			const { rerender } = render(grid(all));
			await userEvent.dblClick(
				await screen.findByTestId(gridTestId.cell(SECOND.id, "capacity")),
			);
			await screen.findByRole("textbox", {
				name: `Capacity of ${SECOND.name}`,
			});
			rerender(grid(notFirst));
			await waitFor(() =>
				expect(screen.queryByText(FIRST.name)).not.toBeInTheDocument(),
			);
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));
			});

			// Act
			await close();

			// Assert
			await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
			const cell = screen.getByTestId(gridTestId.cell(SECOND.id, "capacity"));
			await waitFor(() => expect(cell).toHaveFocus());
			await waitFor(() => expect(cell).toHaveClass("ag-cell-focus"));
			expect(document.querySelectorAll(".ag-cell-focus")).toHaveLength(1);
		},
	);

	test.each([
		["changes", all],
		["is put on", null],
	])(
		"that a filter which %s drops just before Tab is pressed does not send Tab to another row",
		async (_, before) => {
			// Arrange
			const { rerender } = render(grid(before));
			await userEvent.dblClick(
				await screen.findByTestId(gridTestId.cell(SECOND.id, "capacity")),
			);
			const input = await screen.findByRole("textbox", {
				name: `Capacity of ${SECOND.name}`,
			});

			// Act
			// In one task, so the grid has not yet told its listeners of the new rows.
			rerender(grid(notFirst));
			fireEvent.keyDown(input, { key: "Tab", code: "Tab" });

			// Assert
			await waitFor(() =>
				expect(
					screen.getByRole("textbox", { name: `Capacity of ${THIRD.name}` }),
				).toHaveFocus(),
			);
		},
	);
});

test("closing the editor of a row the filter keeps does not filter the rows again", async () => {
	// Arrange
	const rowFilter = vi.fn((plant: Plant) => plant.capacity > 50);
	const grid = sortedByCapacity([], rowFilter);
	const { rerender } = render(grid(PLANTS));
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("p3", "capacity")),
	);
	await screen.findByRole("textbox", { name: "Capacity of Tarifa" });
	rerender(
		grid(
			PLANTS.map((plant) =>
				plant.id === "p1" ? { ...plant, name: "Alqueva II" } : plant,
			),
		),
	);
	await screen.findByText("Alqueva II");
	rowFilter.mockClear();

	// Act
	await userEvent.keyboard("{Escape}");
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(rowFilter).not.toHaveBeenCalled();
});

test.each([
	["Enter that changed nothing", "{Enter}", []],
	["Enter whose edit never lands", "{Backspace}{Backspace}400{Enter}", [400]],
])(
	"%s leaves the focus where it is when a later update re-sorts its row",
	async (_, keys, written) => {
		// Arrange
		const edits: { id: string; capacity: number }[] = [];
		const grid = sortedByCapacity(edits);
		const { rerender } = render(grid(PLANTS));
		await userEvent.dblClick(
			await screen.findByTestId(gridTestId.cell("p3", "capacity")),
		);
		await userEvent.type(
			await screen.findByRole("textbox", { name: "Capacity of Tarifa" }),
			keys,
		);
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("p2", "capacity")),
			).toHaveFocus(),
		);

		// Act
		rerender(
			grid(
				PLANTS.map((plant) =>
					plant.id === "p3" ? { ...plant, capacity: 600 } : plant,
				),
			),
		);

		// Assert
		expect(edits.map((each) => each.capacity)).toEqual(written);
		await waitFor(() => expect(rowIndexOf("p3")).toBe("4"));
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("p1", "capacity")),
			).toHaveFocus(),
		);
	},
);

const SORT_COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name", sortingOrder: ["asc", "desc", null] },
	{
		field: "capacity",
		headerName: "Capacity",
		sortingOrder: ["desc", "asc", null],
	},
];

const rowOrder = () =>
	screen
		.getAllByRole("row")
		.slice(1)
		.sort(
			(a, b) =>
				Number(a.getAttribute("aria-rowindex")) -
				Number(b.getAttribute("aria-rowindex")),
		)
		.map((row) => row.getAttribute("row-id"));

test("a controlled sort shows its arrow and leaves the rows in the order given", async () => {
	// Arrange
	const { rerender } = render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={SORT_COLUMNS}
			rows={PLANTS}
			sort={{ colId: "name", direction: "desc" }}
			onSortChange={() => {}}
		/>,
	);
	const name = await screen.findByRole("columnheader", { name: /^Name/ });
	expect(name).toHaveAttribute("aria-sort", "descending");
	expect(rowOrder()).toEqual(["p1", "p2", "p3"]);

	// Act
	rerender(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={SORT_COLUMNS}
			rows={PLANTS}
			sort={{ colId: "capacity", direction: "asc" }}
			onSortChange={() => {}}
		/>,
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("columnheader", { name: /^Capacity/ }),
		).toHaveAttribute("aria-sort", "ascending"),
	);
	expect(name).toHaveAttribute("aria-sort", "none");
	expect(rowOrder()).toEqual(["p1", "p2", "p3"]);
});

test("under a controlled sort, rows that arrive in a new order show in that order", async () => {
	// Arrange
	const { rerender } = render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={SORT_COLUMNS}
			rows={PLANTS}
			sort={{ colId: "capacity", direction: "desc" }}
			onSortChange={() => {}}
		/>,
	);
	await screen.findByText("Cestas");

	// Act
	rerender(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={SORT_COLUMNS}
			rows={[...PLANTS].reverse()}
			sort={{ colId: "capacity", direction: "desc" }}
			onSortChange={() => {}}
		/>,
	);

	// Assert
	await waitFor(() => expect(rowOrder()).toEqual(["p3", "p2", "p1"]));
});

test("a header click asks for the next step of that column's cycle", async () => {
	// Arrange
	const onSortChange = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={SORT_COLUMNS}
			rows={PLANTS}
			sort={{ colId: "name", direction: "desc" }}
			onSortChange={onSortChange}
		/>,
	);
	const name = await screen.findByRole("columnheader", { name: /^Name/ });
	const capacity = screen.getByRole("columnheader", { name: /^Capacity/ });

	// Act
	await userEvent.click(within(name).getByText("Name"));
	await userEvent.click(within(capacity).getByText("Capacity"));

	// Assert
	expect(onSortChange.mock.calls).toEqual([
		[null],
		[{ colId: "capacity", direction: "desc" }],
	]);
	expect(name).toHaveAttribute("aria-sort", "descending");
	expect(capacity).toHaveAttribute("aria-sort", "none");
	expect(rowOrder()).toEqual(["p1", "p2", "p3"]);
});

const tick = async (rowId: string) =>
	userEvent.click(
		await screen.findByTestId(gridTestId.selectionColumnCheckbox(rowId)),
	);

const lastTicked = (onSelectionChange: ReturnType<typeof vi.fn>) =>
	((onSelectionChange.mock.lastCall?.[0] ?? []) as Plant[]).map(plantId).sort();

test("ticked rows are reported, and the header box ticks every row on the page", async () => {
	// Arrange
	const onSelectionChange = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			onSelectionChange={onSelectionChange}
		/>,
	);
	await screen.findByText("Cestas");

	// Act
	await tick("p1");
	await tick("p3");

	// Assert
	expect(lastTicked(onSelectionChange)).toEqual(["p1", "p3"]);
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);
	expect(lastTicked(onSelectionChange)).toEqual(["p1", "p2", "p3"]);
});

test("a ticked row's leading value cell is tinted though it is not pinned", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			look="sheet"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			onSelectionChange={vi.fn()}
		/>,
	);
	await screen.findByText("Cestas");

	// Act
	await tick("p1");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p1", "name"))).toHaveClass(
			"data-grid-ticked",
		),
	);
	expect(screen.getByTestId(gridTestId.cell("p1", "capacity"))).not.toHaveClass(
		"data-grid-ticked",
	);
});

test("new rows clear the ticks, and so does deselectAll", async () => {
	// Arrange
	const onSelectionChange = vi.fn();
	const grid = createRef<DataGridHandle>();
	const { rerender } = render(
		<DataGrid
			ref={grid}
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			onSelectionChange={onSelectionChange}
		/>,
	);
	await screen.findByText("Cestas");
	await tick("p1");
	await tick("p2");

	// Act
	rerender(
		<DataGrid
			ref={grid}
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={[...PLANTS].reverse()}
			onSelectionChange={onSelectionChange}
		/>,
	);

	// Assert
	await waitFor(() => expect(lastTicked(onSelectionChange)).toEqual([]));
	await tick("p3");
	expect(lastTicked(onSelectionChange)).toEqual(["p3"]);
	act(() => grid.current?.deselectAll());
	await waitFor(() => expect(lastTicked(onSelectionChange)).toEqual([]));
});

test("ticks the page holds survive new rows, and follow the page", async () => {
	// Arrange
	const grid = (rows: Plant[], selected: string[]) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={rows}
			onSelectionChange={() => {}}
			selected={selected}
		/>
	);
	const box = (rowId: string) =>
		screen.getByTestId(gridTestId.selectionColumnCheckbox(rowId));
	// The same array throughout, so only the new rows can move the ticks.
	const ticks = ["p1", "p2"];
	const added = { id: "p4", name: "Dunes", technology: "solar", capacity: 40 };
	const { rerender } = render(grid(PLANTS, ticks));
	await screen.findByText("Cestas");
	await waitFor(() => expect(box("p2")).toBeChecked());

	// Act
	rerender(grid([...PLANTS, added], ticks));

	// Assert
	await waitFor(() => expect(box("p4")).toBeInTheDocument());
	expect(box("p1")).toBeChecked();
	expect(box("p2")).toBeChecked();
	expect(box("p4")).not.toBeChecked();
	rerender(grid([...PLANTS, added], []));
	await waitFor(() => expect(box("p1")).not.toBeChecked());
});

test("a header click and a new sort each clear the ticks", async () => {
	// Arrange
	const onSelectionChange = vi.fn();
	const grid = (sort: { colId: string; direction: "asc" | "desc" } | null) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={SORT_COLUMNS}
			rows={PLANTS}
			sort={sort}
			onSortChange={() => {}}
			onSelectionChange={onSelectionChange}
		/>
	);
	const { rerender } = render(grid(null));
	const name = await screen.findByRole("columnheader", { name: /^Name/ });
	await screen.findByText("Cestas");
	await tick("p1");
	expect(lastTicked(onSelectionChange)).toEqual(["p1"]);

	// Act
	await userEvent.click(within(name).getByText("Name"));

	// Assert
	await waitFor(() => expect(lastTicked(onSelectionChange)).toEqual([]));
	await tick("p2");
	expect(lastTicked(onSelectionChange)).toEqual(["p2"]);
	rerender(grid({ colId: "capacity", direction: "desc" }));
	await waitFor(() => expect(lastTicked(onSelectionChange)).toEqual([]));
});

test("a click in the tick column beside the box does not open the row", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			onRowOpen={onRowOpen}
			onSelectionChange={() => {}}
		/>,
	);
	await screen.findByText("Cestas");
	const cell = (
		await screen.findByTestId(gridTestId.selectionColumnCheckbox("p1"))
	).closest("[col-id=ag-Grid-SelectionColumn]");

	// Act
	await userEvent.click(cell as Element);

	// Assert
	expect(onRowOpen).not.toHaveBeenCalled();
});

test.each([true, false])(
	"with cellRange %s, Shift+Arrow selects a range only when it is on",
	async (cellRange) => {
		// Arrange
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={PLANTS}
				cellRange={cellRange}
			/>,
		);
		await userEvent.click(await screen.findByText("520"));

		// Act
		await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Assert
		await waitFor(() =>
			expect(
				screen
					.getByTestId(gridTestId.cell("p2", "capacity"))
					.classList.contains("data-grid-range"),
			).toBe(cellRange),
		);
	},
);

test.each(["Meta", "Control"])(
	"%s+Shift+Arrow extends the range to the last row and column",
	async (command) => {
		// Arrange
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={PLANTS}
				cellRange
			/>,
		);
		await userEvent.click(await screen.findByText("Alqueva"));

		// Act
		await userEvent.keyboard(
			`{${command}>}{Shift>}{ArrowDown}{ArrowRight}{/Shift}{/${command}}`,
		);

		// Assert
		await waitFor(() => expect(inRange("p3", "capacity")).toBe(true));
		expect(inRange("p1", "name")).toBe(true);
		expect(inRange("p2", "capacity")).toBe(true);
	},
);

test.each([
	["Shift", "p2", "name", "p1", "name"],
	["Control", "p1", "capacity", "p2", "name"],
])(
	"%s+Space selects every cell of the focused cell's row or column",
	async (modifier, inRow, inCol, outRow, outCol) => {
		// Arrange
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={PLANTS}
				cellRange
			/>,
		);
		await userEvent.click(await screen.findByText("300"));

		// Act
		await userEvent.keyboard(`{${modifier}>}[Space]{/${modifier}}`);

		// Assert
		await waitFor(() => expect(inRange(inRow, inCol)).toBe(true));
		expect(inRange(outRow, outCol)).toBe(false);
		expect(screen.getByTestId(gridTestId.cell("p2", "capacity"))).toHaveFocus();
	},
);

test.each([
	["Alqueva", "{Shift>}{End}{/Shift}", "p1", "capacity"],
	["90", "{Shift>}{Home}{/Shift}", "p3", "name"],
	["90", "{Control>}{Shift>}{Home}{/Shift}{/Control}", "p1", "name"],
	["Alqueva", "{Meta>}{Shift>}{End}{/Shift}{/Meta}", "p3", "capacity"],
])(
	"from %s, %s extends the range to %s %s",
	async (from, keys, rowId, colId) => {
		// Arrange
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={PLANTS}
				cellRange
			/>,
		);
		await userEvent.click(await screen.findByText(from));

		// Act
		await userEvent.keyboard(keys);

		// Assert
		await waitFor(() => expect(inRange(rowId, colId)).toBe(true));
	},
);

test("Tab and Shift+Tab move the focus within a range, row by row, keeping it", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("Alqueva"));
	await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
	await waitFor(() => expect(inRange("p2", "capacity")).toBe(true));

	// Act
	await userEvent.keyboard("{Tab}");
	const wrapped = screen.getByTestId(gridTestId.cell("p1", "name"));
	await waitFor(() => expect(wrapped).toHaveFocus());
	await userEvent.keyboard("{Tab}");
	const next = screen.getByTestId(gridTestId.cell("p1", "capacity"));
	await waitFor(() => expect(next).toHaveFocus());
	await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
	await waitFor(() => expect(wrapped).toHaveFocus());
	await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "capacity"))).toHaveFocus(),
	);
	expect(inRange("p2", "capacity")).toBe(true);
	expect(inRange("p1", "name")).toBe(true);
});

test("Shift+Arrow after Ctrl+Space keeps the focus on its row, not the column's last", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("300"));
	await userEvent.keyboard("{Control>}[Space]{/Control}");
	await waitFor(() => expect(inRange("p3", "capacity")).toBe(true));

	// Act
	await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "name"))).toHaveFocus(),
	);
	expect(inRange("p1", "name")).toBe(true);
	expect(inRange("p3", "name")).toBe(true);
});

test("Ctrl+Shift+Space selects every cell", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("300"));

	// Act
	await userEvent.keyboard("{Control>}{Shift>}[Space]{/Shift}{/Control}");

	// Assert
	await waitFor(() => expect(inRange("p1", "name")).toBe(true));
	expect(inRange("p3", "capacity")).toBe(true);
});

const MANY_PLANTS: Plant[] = Array.from({ length: 6 }, (_, index) => ({
	id: `m${index}`,
	name: `Plant ${index}`,
	technology: "solar",
	capacity: index,
}));

// The grid measures a page from its viewport's offsetHeight, which jsdom leaves at 0; a
// compact grid's rows are 34px.
function viewportRows(rows: number) {
	const own = Object.getOwnPropertyDescriptor(
		HTMLElement.prototype,
		"offsetHeight",
	);
	Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
		configurable: true,
		get(this: HTMLElement) {
			if (!this.classList.contains("ag-grid-viewport"))
				return own?.get?.call(this) ?? 0;
			return 34 * rows;
		},
	});
	onTestFinished(() => {
		if (own !== undefined)
			Object.defineProperty(HTMLElement.prototype, "offsetHeight", own);
	});
}

test.each([
	["Plant 0", "PageDown", "m2", "m5"],
	["Plant 5", "PageUp", "m3", "m0"],
])(
	"from %s, Shift+%s extends the range by more than a row, short of the end",
	async (from, key, reached, beyond) => {
		// Arrange
		viewportRows(4);
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={MANY_PLANTS}
				cellRange
				compact
			/>,
		);
		await userEvent.click(await screen.findByText(from));

		// Act
		await userEvent.keyboard(`{Shift>}{${key}}{/Shift}`);

		// Assert
		await waitFor(() => expect(inRange(reached, "name")).toBe(true));
		expect(inRange(beyond, "name")).toBe(false);
	},
);

function MovingEditor({ row, colId, close }: DataGridEditorProps<Plant>) {
	const input = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		input.current?.focus();
	}, []);
	return (
		<input
			ref={input}
			aria-label={`${colId} of ${row.name}`}
			onKeyDown={(event) => {
				if (event.key === "Enter") close(event.shiftKey ? "up" : "down");
			}}
		/>
	);
}

test("Enter that ends an edit moves down within the range, on to the next column", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS.map((column) => ({
				...column,
				editable: true,
				editor: MovingEditor,
			}))}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("Cestas"));
	await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("p3", "name")).toBe(true));
	await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}{Enter}");
	await screen.findByRole("textbox", { name: "capacity of Tarifa" });

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "name"))).toHaveFocus(),
	);
	expect(inRange("p3", "capacity")).toBe(true);
});

test("Shift+Enter that ends an edit at the top of a range's column moves to the bottom of the one before", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS.map((column) => ({
				...column,
				editable: true,
				editor: MovingEditor,
			}))}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("Tarifa"));
	await userEvent.keyboard("{Shift>}{ArrowUp}{ArrowRight}{/Shift}");
	await waitFor(() => expect(inRange("p2", "capacity")).toBe(true));
	await userEvent.keyboard("{Enter}");
	await screen.findByRole("textbox", { name: "capacity of Cestas" });

	// Act
	await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p3", "name"))).toHaveFocus(),
	);
	expect(inRange("p2", "capacity")).toBe(true);
});

test("Shift+Tab from the first row with no range held goes to the header, as the grid's own Tab does", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("Cestas"));
	await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
	await waitFor(() => expect(inRange("p2", "capacity")).toBe(true));
	await userEvent.click(screen.getByText("Alqueva"));
	await waitFor(() => expect(inRange("p2", "capacity")).toBe(false));

	// Act
	await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

	// Assert
	await waitFor(() =>
		expect(document.activeElement).toHaveAttribute("role", "columnheader"),
	);
});

test("a Tab pressed straight after a range is made moves within it", async () => {
	// Arrange
	const user = userEvent.setup({ delay: null });
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
		/>,
	);
	await user.click(await screen.findByText("Alqueva"));

	// Act
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}{Tab}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p1", "name"))).toHaveFocus(),
	);
	expect(inRange("p1", "capacity")).toBe(true);
});

const Rename = createContext<(from: string, to: string) => void>(() => {});

function RenamingEditor({ row, close }: DataGridEditorProps<Plant>) {
	const rename = useContext(Rename);
	const input = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		input.current?.focus();
	}, []);
	return (
		<input
			ref={input}
			aria-label={`Name of ${row.name}`}
			defaultValue={row.name}
			onKeyDown={(event) => {
				if (event.key !== "Enter") return;
				const to = event.currentTarget.value;
				rename(row.name, to);
				close("down", { landed: (each) => each.name === to });
			}}
		/>
	);
}

function RenamingGrid() {
	const [rows, setRows] = useState(PLANTS);
	return (
		<Rename
			value={(from, to) =>
				setRows((all) =>
					all.map((each) =>
						each.name === from ? { ...each, name: to } : each,
					),
				)
			}
		>
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={[
					{
						field: "name",
						headerName: "Name",
						editable: true,
						editor: RenamingEditor,
					},
					{ field: "capacity", headerName: "Capacity" },
				]}
				rows={rows}
				cellRange
				sort={{ colId: "name", direction: "asc" }}
				sortOnClient
			/>
		</Rename>
	);
}

test("Enter after a rename that re-sorts within a range moves to the next column of the renamed row", async () => {
	// Arrange
	const user = userEvent.setup();
	render(<RenamingGrid />);
	await user.click(await screen.findByText("520"));
	await user.keyboard("{Shift>}{ArrowLeft}{/Shift}{Enter}");
	const input = await screen.findByRole("textbox", { name: "Name of Alqueva" });
	await user.clear(input);

	// Act
	await user.type(input, "Zeta{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p1", "capacity"))).toHaveFocus(),
	);
});

test("Tab after range selection is turned off moves as the grid's own Tab does", async () => {
	// Arrange
	const grid = (cellRange: boolean) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange={cellRange}
		/>
	);
	const { rerender } = render(grid(true));
	await userEvent.click(await screen.findByText("Alqueva"));
	await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
	await waitFor(() => expect(inRange("p1", "capacity")).toBe(true));
	rerender(grid(false));
	await userEvent.click(await screen.findByText("520"));

	// Act
	await userEvent.keyboard("{Tab}");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("p2", "name"))).toHaveFocus(),
	);
});

const READ_ONLY_MIDDLE: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name", editable: true, editor: MovingEditor },
	{ field: "capacity", headerName: "Capacity" },
	{
		field: "technology",
		headerName: "Technology",
		editable: true,
		editor: MovingEditor,
	},
];

test("Tab while editing a range moves to its next editable cell, passing a read-only one, and wraps", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={READ_ONLY_MIDDLE}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("Alqueva"));
	await userEvent.keyboard("{Shift>}{End}{/Shift}");
	await waitFor(() => expect(inRange("p1", "technology")).toBe(true));
	await userEvent.keyboard("{Enter}");
	await screen.findByRole("textbox", { name: "technology of Alqueva" });

	// Act
	await userEvent.keyboard("{Tab}");
	await screen.findByRole("textbox", { name: "name of Alqueva" });
	await userEvent.keyboard("{Tab}");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "technology of Alqueva" }),
	).toHaveFocus();
	expect(inRange("p1", "name")).toBe(true);
});

test("Tab while editing a range's only editable cell goes on past the range", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={READ_ONLY_MIDDLE}
			rows={PLANTS}
			cellRange
		/>,
	);
	await userEvent.click(await screen.findByText("520"));
	await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
	await waitFor(() => expect(inRange("p1", "name")).toBe(true));
	await userEvent.keyboard("{Enter}");
	await screen.findByRole("textbox", { name: "name of Alqueva" });

	// Act
	await userEvent.keyboard("{Tab}");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "technology of Alqueva" }),
	).toHaveFocus();
});

test("a drag across cells of one row selects them without opening the row", async () => {
	// Arrange
	const onRowOpen = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onRowOpen={onRowOpen}
		/>,
	);
	await screen.findByTestId(gridTestId.cell("p2", "capacity"));

	// Act
	await userEvent.pointer([
		{
			keys: "[MouseLeft>]",
			target: screen.getByTestId(gridTestId.cell("p2", "name")),
		},
		{ target: screen.getByTestId(gridTestId.cell("p2", "capacity")) },
		{ keys: "[/MouseLeft]" },
	]);

	// Assert
	expect(
		screen
			.getByTestId(gridTestId.cell("p2", "capacity"))
			.classList.contains("data-grid-range"),
	).toBe(true);
	expect(onRowOpen).not.toHaveBeenCalled();

	// Act
	await userEvent.click(screen.getByTestId(gridTestId.cell("p3", "name")));

	// Assert
	expect(onRowOpen).toHaveBeenCalledExactlyOnceWith(PLANTS[2]);
});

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

const inRange = (rowId: string, colId: string) =>
	screen
		.getByTestId(gridTestId.cell(rowId, colId))
		.classList.contains("data-grid-range");

test("a drag held below the rows goes on down them", async () => {
	// Arrange
	placeViewport();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
		/>,
	);
	await screen.findByTestId(gridTestId.cell("p3", "name"));
	fireEvent.mouseDown(screen.getByTestId(gridTestId.cell("p1", "name")), {
		button: 0,
		clientY: 50,
	});

	// Act
	fireEvent.mouseMove(window, { buttons: 1, clientY: 310 });

	// Assert
	await waitFor(() => expect(inRange("p3", "name")).toBe(true));
	expect(inRange("p2", "name")).toBe(true);
	fireEvent.mouseUp(window);
});

test("a drag whose button was let go outside the window does not scroll on", async () => {
	// Arrange
	placeViewport();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
		/>,
	);
	await screen.findByTestId(gridTestId.cell("p3", "name"));
	fireEvent.mouseDown(screen.getByTestId(gridTestId.cell("p1", "name")), {
		button: 0,
		clientY: 50,
	});

	// Act
	fireEvent.mouseMove(window, { buttons: 0, clientY: 400 });

	// Assert
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(inRange("p3", "name")).toBe(false);
});

test("Shift+click selects down a column whose id holds an apostrophe", async () => {
	// Arrange
	const user = userEvent.setup();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					colId: "A'Chruach",
					headerName: "A'Chruach",
					valueGetter: ({ data }) => data?.name,
				},
			]}
			rows={PLANTS}
			cellRange
		/>,
	);
	await screen.findByText("Tarifa");

	// Act
	await user.click(screen.getByText("Alqueva"));
	await user.keyboard("{Shift>}");
	await user.click(screen.getByText("Tarifa"));
	await user.keyboard("{/Shift}");

	// Assert
	const tinted = (name: string) =>
		screen
			.getByText(name)
			.closest(".ag-cell")
			?.classList.contains("data-grid-range");
	await waitFor(() => expect(tinted("Cestas")).toBe(true));
	expect(tinted("Tarifa")).toBe(true);
});

test("the range, or else the focused cell, is reported as it changes, and nothing after Escape until the focus moves", async () => {
	// Arrange
	const onCellRangeChange = vi.fn();
	const user = userEvent.setup();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onCellRangeChange={onCellRangeChange}
		/>,
	);
	await user.click(await screen.findByText("Alqueva"));
	await waitFor(() =>
		expect(onCellRangeChange).toHaveBeenLastCalledWith({
			rowIds: ["p1"],
			colIds: ["name"],
		}),
	);

	// Act
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Assert
	await waitFor(() =>
		expect(onCellRangeChange).toHaveBeenLastCalledWith({
			rowIds: ["p1", "p2"],
			colIds: ["name"],
		}),
	);

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(onCellRangeChange).toHaveBeenLastCalledWith(undefined),
	);

	// Act
	await user.keyboard("{ArrowDown}");

	// Assert
	await waitFor(() =>
		expect(onCellRangeChange).toHaveBeenLastCalledWith({
			rowIds: ["p3"],
			colIds: ["name"],
		}),
	);
});

test("a focused cell whose row the new rows replace is reported as the row now there", async () => {
	// Arrange
	const onCellRangeChange = vi.fn();
	const user = userEvent.setup();
	const grid = (rows: Plant[]) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={rows}
			cellRange
			onCellRangeChange={onCellRangeChange}
		/>
	);
	const { rerender } = render(grid(PLANTS));
	await user.click(await screen.findByText("Alqueva"));
	await user.keyboard("{ArrowDown}");
	await waitFor(() =>
		expect(onCellRangeChange).toHaveBeenLastCalledWith({
			rowIds: ["p2"],
			colIds: ["name"],
		}),
	);

	// Act
	rerender(grid(PLANTS.map((plant) => ({ ...plant, id: `${plant.id}-next` }))));

	// Assert
	await waitFor(() =>
		expect(onCellRangeChange).toHaveBeenLastCalledWith({
			rowIds: ["p2-next"],
			colIds: ["name"],
		}),
	);
});

test("Delete straight after a Tab clears the cell moved to, not the one left", async () => {
	// Arrange
	const onCellRangeClear = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onCellRangeClear={onCellRangeClear}
		/>,
	);
	await userEvent.click(await screen.findByText("Alqueva"));

	// Act
	fireEvent.keyDown(document.activeElement as Element, { key: "Tab" });
	fireEvent.keyDown(document.activeElement as Element, { key: "Delete" });

	// Assert
	expect(onCellRangeClear).toHaveBeenCalledWith({
		rowIds: ["p1"],
		colIds: ["capacity"],
	});
});

test("Delete in a column with no value is left alone by the range", async () => {
	// Arrange
	const onCellRangeClear = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onCellRangeClear={onCellRangeClear}
			onSelectionChange={() => {}}
		/>,
	);
	await screen.findByText("Cestas");
	const tick = (
		await screen.findByTestId(gridTestId.selectionColumnCheckbox("p1"))
	).closest("[col-id=ag-Grid-SelectionColumn]") as Element;
	await userEvent.click(tick);

	// Act
	const unprevented = fireEvent.keyDown(document.activeElement as Element, {
		key: "Delete",
	});

	// Assert
	expect(unprevented).toBe(true);
	expect(onCellRangeClear).not.toHaveBeenCalled();
});

test("Ctrl+A in a grid with no column that holds a value is left to the browser", async () => {
	// Arrange
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[{ colId: "open", headerName: "Open" }]}
			rows={PLANTS}
			cellRange
			onSelectionChange={() => {}}
		/>,
	);
	const open = await screen.findByTestId(gridTestId.cell("p1", "open"));
	await userEvent.click(open);

	// Act
	const unprevented = fireEvent.keyDown(document.activeElement as Element, {
		key: "a",
		ctrlKey: true,
	});

	// Assert
	expect(unprevented).toBe(true);
});

describe("a sheet", () => {
	const downloads = captureDownloads();

	const BASICS: DataGridColumnGroup<Plant> = {
		groupId: "basics",
		headerName: "Basics",
		band: "var(--color-foreground)",
		children: [
			{ colId: "technology", field: "technology", headerName: "technology" },
		],
	};

	const GROUPED: DataGridColumnOrGroup<Plant>[] = [
		{ colId: "name", field: "name", headerName: "name" },
		BASICS,
		{
			groupId: "capacity",
			headerName: "Capacity",
			band: "var(--color-brand)",
			children: [
				{
					colId: "capacity",
					field: "capacity",
					headerName: "capacity",
					numeric: true,
				},
			],
		},
	];

	test("draws a band over each group of columns", async () => {
		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={GROUPED}
				rows={PLANTS}
			/>,
		);

		// Assert
		await screen.findByText("Cestas");
		const capacity = screen.getByRole("columnheader", { name: "Capacity" });
		expect(capacity.getAttribute("style")).toContain("var(--color-brand)");
	});

	test("the empty cell over the tick column draws no band", async () => {
		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={[{ ...BASICS, band: "red" }]}
				rows={PLANTS}
				onSelectionChange={() => {}}
			/>,
		);

		// Assert
		await screen.findByText("solar");
		const [over] = document.querySelectorAll<HTMLElement>(
			".ag-header-row-group .ag-header-group-cell",
		);
		expect(over).toHaveTextContent("");
		expect(over).toHaveAttribute("aria-colindex", "1");
		expect(getComputedStyle(over as HTMLElement).boxShadow).not.toContain(
			"rgb(255, 0, 0)",
		);
	});

	test("the quick filter keeps the rows whose text holds it", async () => {
		// Arrange
		const { rerender } = render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={GROUPED}
				rows={PLANTS}
			/>,
		);
		await screen.findByText("Cestas");

		// Act
		rerender(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={GROUPED}
				rows={PLANTS}
				quickFilter="wind"
			/>,
		);

		// Assert
		await waitFor(() => expect(screen.queryByText("Cestas")).toBeNull());
		expect(screen.getByText("Tarifa")).toBeVisible();
	});

	test("reports how many rows it shows after a filter", async () => {
		// Arrange
		const onShownChange = vi.fn();
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={GROUPED}
				rows={PLANTS}
				quickFilter="l"
				onShownChange={onShownChange}
			/>,
		);

		// Assert
		await waitFor(() =>
			expect(onShownChange).toHaveBeenLastCalledWith(2, true),
		);
	});

	test("exports the rows it shows as CSV, the shown columns or all of them", async () => {
		// Arrange
		const ref = createRef<DataGridHandle>();
		const columns: DataGridColumnOrGroup<Plant>[] = [
			...GROUPED,
			{
				colId: "id",
				field: "id",
				headerName: "id",
				hide: true,
				exportValue: (plant) => `=${plant.id}`,
			},
		];
		render(
			<DataGrid
				ref={ref}
				aria-label="Plants"
				rowId={plantId}
				columns={columns}
				rows={PLANTS}
				quickFilter="l"
			/>,
		);
		await waitFor(() => expect(screen.queryByText("Tarifa")).toBeNull());

		// Act
		act(() =>
			ref.current?.exportCsv({ fileName: "plants", allColumns: false }),
		);
		act(() => ref.current?.exportCsv({ fileName: "all", allColumns: true }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(2));
		expect(downloads[0]?.fileName).toBe("plants.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","technology","capacity"',
			'"Alqueva","hydro","520"',
			'"Cestas","solar","300"',
		]);
		expect((await downloads[1]?.text)?.split(/\r?\n/)).toEqual([
			'"name","technology","capacity","id"',
			`"Alqueva","hydro","520","'=p1"`,
			`"Cestas","solar","300","'=p2"`,
		]);
	});

	test("a column keeps the width it opened at when its definition changes, until the widths are reset", async () => {
		// Arrange
		const ref = createRef<DataGridHandle>();
		const columns = (width: number): DataGridColumnOrGroup<Plant>[] => [
			{ colId: "name", field: "name", headerName: "name", initialWidth: width },
		];
		const { rerender } = render(
			<DataGrid
				ref={ref}
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={columns(150)}
				rows={PLANTS}
			/>,
		);
		const header = await screen.findByRole("columnheader", { name: "name" });
		expect(header.style.width).toBe("150px");

		// Act
		rerender(
			<DataGrid
				ref={ref}
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={columns(220)}
				rows={PLANTS}
			/>,
		);

		// Assert
		expect(header.style.width).toBe("150px");

		// Act
		act(() => ref.current?.resetColumnWidths());

		// Assert
		await waitFor(() =>
			expect(
				screen.getByRole("columnheader", { name: "name" }).style.width,
			).toBe("220px"),
		);
	});

	test("rows a row filter leaves out show the no-match note", async () => {
		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={GROUPED}
				rows={PLANTS}
				rowFilter={() => false}
				noRows="Nothing here"
			/>,
		);

		// Assert
		expect(await screen.findByText("No matching rows")).toBeVisible();
		expect(screen.queryByText("Nothing here")).toBeNull();
	});

	test("a header's hint is its tooltip, and its end sits beside its name", async () => {
		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={[
					{
						colId: "name",
						field: "name",
						headerName: "name",
						headerHint: "Plant name",
						headerEnd: <span role="img" aria-label="Locked" />,
					},
				]}
				rows={PLANTS}
			/>,
		);

		// Assert
		const header = await screen.findByRole("columnheader", { name: /^name/ });
		expect(await within(header).findByTitle("Plant name")).toBeVisible();
		expect(within(header).getByRole("img", { name: "Locked" })).toBeVisible();
	});

	test("fitted to content, a column opens at its content's width, not its definition's", async () => {
		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				fitContent
				rowId={plantId}
				columns={[
					{
						colId: "name",
						field: "name",
						headerName: "name",
						initialWidth: 150,
					},
				]}
				rows={PLANTS}
			/>,
		);

		// Assert
		const header = await screen.findByRole("columnheader", { name: "name" });
		await waitFor(() => expect(header.style.width).not.toBe("150px"));
	});

	test.each([
		[true, "300px"],
		[false, "100px"],
	])(
		"with fillWidth %s, a column narrower than the grid opens at %s",
		async (fillWidth, width) => {
			// Arrange
			// AG Grid reads the body's computed width, which jsdom takes only from a stylesheet.
			const style = document.createElement("style");
			style.textContent = ".ag-root { width: 600px !important; }";
			document.head.append(style);
			onTestFinished(() => style.remove());

			// Act
			render(
				<DataGrid
					aria-label="Plants"
					look="sheet"
					fillWidth={fillWidth}
					rowId={plantId}
					columns={[
						{ colId: "name", field: "name", headerName: "name", width: 100 },
						{
							colId: "technology",
							field: "technology",
							headerName: "technology",
							width: 100,
						},
					]}
					rows={PLANTS}
				/>,
			);

			// Assert
			const header = await screen.findByRole("columnheader", { name: "name" });
			await waitFor(() => expect(header.style.width).toBe(width));
		},
	);

	test("with fillWidth, a selectable sheet keeps its checkbox column at 44px", async () => {
		// Arrange
		const style = document.createElement("style");
		style.textContent = ".ag-root { width: 600px !important; }";
		document.head.append(style);
		onTestFinished(() => style.remove());

		// Act
		const { container } = render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				fillWidth
				rowId={plantId}
				columns={[
					{ colId: "name", field: "name", headerName: "name", width: 100 },
					{
						colId: "technology",
						field: "technology",
						headerName: "technology",
						width: 100,
					},
				]}
				rows={PLANTS}
				onSelectionChange={vi.fn()}
			/>,
		);

		// Assert
		const header = await screen.findByRole("columnheader", { name: "name" });
		await waitFor(() => expect(header.style.width).toBe("278px"));
		const checkbox = container.querySelector<HTMLElement>(
			'.ag-header-cell[col-id="ag-Grid-SelectionColumn"]',
		);
		expect(checkbox?.style.width).toBe("44px");
	});

	test("a column's default width is at most 85% of the window", async () => {
		// Arrange
		const cap = Math.floor(window.innerWidth * 0.85);

		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={[
					{
						colId: "name",
						field: "name",
						headerName: "name",
						initialWidth: window.innerWidth * 3,
					},
				]}
				rows={PLANTS}
			/>,
		);

		// Assert
		const header = await screen.findByRole("columnheader", { name: "name" });
		await waitFor(() => expect(header.style.width).toBe(`${cap}px`));
	});

	test("a column whose minimum width is above the cap does not stop the others being capped", async () => {
		// Arrange
		const cap = Math.floor(window.innerWidth * 0.85);

		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={[
					{
						colId: "name",
						field: "name",
						headerName: "name",
						initialWidth: window.innerWidth * 3,
					},
					{
						colId: "technology",
						field: "technology",
						headerName: "technology",
						initialWidth: window.innerWidth * 3,
						minWidth: cap + 50,
					},
				]}
				rows={PLANTS}
			/>,
		);

		// Assert
		const header = await screen.findByRole("columnheader", { name: "name" });
		await waitFor(() => expect(header.style.width).toBe(`${cap}px`));
		expect(
			screen.getByRole("columnheader", { name: "technology" }).style.width,
		).toBe(`${cap + 50}px`);
	});

	test("a muted group's header is marked muted", async () => {
		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={[
					{
						groupId: "id",
						headerName: "Identity",
						muted: true,
						children: [{ colId: "name", field: "name", headerName: "name" }],
					},
					...GROUPED.slice(1),
				]}
				rows={PLANTS}
			/>,
		);

		// Assert
		expect(
			await screen.findByRole("columnheader", { name: "Identity" }),
		).toHaveClass("ag-header-group-muted");
		expect(
			screen.getByRole("columnheader", { name: "Capacity" }),
		).not.toHaveClass("ag-header-group-muted");
	});

	test("a host that keeps what the grid reports settles, with a row filter set", async () => {
		// Arrange
		let reports = 0;

		// Act
		render(<ReportingHost onReport={() => reports++} />);
		await screen.findByText("Tarifa");
		await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));

		// Assert
		expect(reports).toBeLessThan(5);
		expect(screen.queryByText("Cestas")).toBeNull();
	});

	test("fitted to content, a column far to the right is fitted too", async () => {
		// Act
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				fitContent
				rowId={plantId}
				columns={[
					...Array.from({ length: 30 }, (_, index) => ({
						colId: `c${index}`,
						headerName: `c${index}`,
						initialWidth: 150,
					})),
					{ colId: "far", field: "name", headerName: "far", initialWidth: 150 },
				]}
				rows={PLANTS}
			/>,
		);

		// Assert
		const header = await screen.findByRole("columnheader", { name: "far" });
		await waitFor(() => expect(header.style.width).not.toBe("150px"));
	});

	test("Reset column widths fits a column again after a person resized it", async () => {
		// Arrange
		const ref = createRef<DataGridHandle>();
		render(
			<DataGrid
				ref={ref}
				aria-label="Plants"
				look="sheet"
				fitContent
				rowId={plantId}
				columns={[
					{
						colId: "name",
						field: "name",
						headerName: "name",
						initialWidth: 150,
					},
				]}
				rows={PLANTS}
			/>,
		);
		const header = await screen.findByRole("columnheader", { name: "name" });
		await waitFor(() => expect(header.style.width).not.toBe("150px"));
		const fitted = header.style.width;
		const handle = header.querySelector(".ag-header-cell-resize");
		if (!(handle instanceof HTMLElement)) throw new Error("no resize handle");
		fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: 400, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: 420, clientY: 10 });
		fireEvent.mouseUp(document, { button: 0, clientX: 420, clientY: 10 });
		await waitFor(() => expect(header.style.width).not.toBe(fitted));

		// Act
		act(() => ref.current?.resetColumnWidths());

		// Assert
		await waitFor(() => expect(header.style.width).toBe(fitted));
	});

	test("a column with neither colId nor field still exports its own value", async () => {
		// Arrange
		const ref = createRef<DataGridHandle>();
		render(
			<DataGrid
				ref={ref}
				aria-label="Plants"
				rowId={plantId}
				columns={[
					{ colId: "name", field: "name", headerName: "name" },
					{
						headerName: "code",
						valueGetter: ({ data }) => data?.id,
						exportValue: (plant) => `code-${plant.id}`,
					},
					{
						colId: "column-0",
						headerName: "zero",
						valueGetter: () => 0,
						exportValue: () => "zero",
					},
				]}
				rows={PLANTS.slice(0, 1)}
			/>,
		);
		await screen.findByText("Alqueva");

		// Act
		act(() =>
			ref.current?.exportCsv({ fileName: "plants", allColumns: false }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","code","zero"',
			'"Alqueva","code-p1","zero"',
		]);
	});

	test("fitted to content, a column that opens hidden is fitted when first shown", async () => {
		// Arrange
		const columns = (hide: boolean): DataGridColumnOrGroup<Plant>[] => [
			{ colId: "name", field: "name", headerName: "name", initialWidth: 150 },
			{
				colId: "technology",
				field: "technology",
				headerName: "technology",
				initialWidth: 150,
				hide,
			},
		];
		const { rerender } = render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				fitContent
				rowId={plantId}
				columns={columns(true)}
				rows={PLANTS}
			/>,
		);
		const name = await screen.findByRole("columnheader", { name: "name" });
		await waitFor(() => expect(name.style.width).not.toBe("150px"));

		// Act
		rerender(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				fitContent
				rowId={plantId}
				columns={columns(false)}
				rows={PLANTS}
			/>,
		);

		// Assert
		const header = await screen.findByRole("columnheader", {
			name: "technology",
		});
		await waitFor(() => expect(header.style.width).not.toBe("150px"));
	});

	test("a column a person drags past the cap stays where it was dragged", async () => {
		// Arrange
		render(
			<DataGrid
				aria-label="Plants"
				look="sheet"
				fitContent
				rowId={plantId}
				columns={[{ colId: "name", field: "name", headerName: "name" }]}
				rows={PLANTS}
			/>,
		);
		const header = await screen.findByRole("columnheader", { name: "name" });
		await screen.findByText("Alqueva");
		await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
		const handle = header.querySelector(".ag-header-cell-resize");
		if (!(handle instanceof HTMLElement)) throw new Error("no resize handle");
		const far = 100 + window.innerWidth * 2;

		// Act
		fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: 200, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: far, clientY: 10 });
		fireEvent.mouseUp(document, { button: 0, clientX: far, clientY: 10 });

		// Assert
		await waitFor(() =>
			expect(Number.parseInt(header.style.width, 10)).toBeGreaterThan(
				window.innerWidth * 0.85,
			),
		);
		await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
		expect(Number.parseInt(header.style.width, 10)).toBeGreaterThan(
			window.innerWidth * 0.85,
		);
	});

	test("Reset column widths puts a column with no width of its own back to the grid's default", async () => {
		// Arrange
		const ref = createRef<DataGridHandle>();
		render(
			<DataGrid
				ref={ref}
				aria-label="Plants"
				look="sheet"
				rowId={plantId}
				columns={[{ colId: "name", field: "name", headerName: "name" }]}
				rows={PLANTS}
			/>,
		);
		const header = await screen.findByRole("columnheader", { name: "name" });
		const opened = header.style.width;
		const handle = header.querySelector(".ag-header-cell-resize");
		if (!(handle instanceof HTMLElement)) throw new Error("no resize handle");
		fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: 400, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: 420, clientY: 10 });
		fireEvent.mouseUp(document, { button: 0, clientX: 420, clientY: 10 });
		await waitFor(() => expect(header.style.width).not.toBe(opened));

		// Act
		act(() => ref.current?.resetColumnWidths());

		// Assert
		await waitFor(() => expect(header.style.width).toBe(opened));
	});
});

test("a paste with focus on a select in a cell is the select's own", async () => {
	// Arrange
	const onPaste = vi.fn();
	const user = userEvent.setup();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{
					field: "name",
					headerName: "Name",
					cellRenderer: () => (
						<select aria-label="Status">
							<option>Open</option>
						</select>
					),
				},
			]}
			rows={PLANTS}
			cellRange
			onPaste={onPaste}
		/>,
	);
	const [status] = await screen.findAllByRole("combobox", { name: "Status" });
	if (status === undefined) throw new Error("No select");
	await user.click(status);

	// Act
	await user.paste("1");

	// Assert
	expect(onPaste).not.toHaveBeenCalled();
});

test("a paste on a column that takes no range does nothing", async () => {
	// Arrange
	const onPaste = vi.fn();
	const user = userEvent.setup();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				...COLUMNS,
				{ colId: "open", headerName: "Open", cellRenderer: () => "Open" },
			]}
			rows={PLANTS}
			cellRange
			onPaste={onPaste}
		/>,
	);
	await user.click(await screen.findByTestId(gridTestId.cell("p1", "open")));

	// Act
	await user.paste("1\t2");

	// Assert
	expect(onPaste).not.toHaveBeenCalled();
});

test("the sheet's tick column stays pinned however narrow the window", () => {
	// Assert
	expect(SHEET_SELECTION_COLUMN).toMatchObject({
		pinned: "left",
		lockPinned: true,
	});
});

test("a paste with focus on a column header writes nothing, though a cell was focused before", async () => {
	// Arrange
	const onPaste = vi.fn();
	const user = userEvent.setup();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onPaste={onPaste}
		/>,
	);
	await user.click(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	);
	const header = screen.getByRole("columnheader", { name: /^Capacity/ });
	act(() => header.focus());

	// Act
	await user.paste("1");

	// Assert
	expect(onPaste).not.toHaveBeenCalled();
});

type PasteResult = {
	cells: { rowId: string; colId: string }[];
	wrote: boolean;
};

function renderPasteTarget(onPaste: () => PasteResult) {
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onPaste={onPaste}
		/>,
	);
}

test("a paste selects the cells the page reports written, not the cells it was laid over", async () => {
	// Arrange
	const user = userEvent.setup();
	renderPasteTarget(() => ({
		cells: [{ rowId: "p1", colId: "capacity" }],
		wrote: true,
	}));
	await user.click(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	);

	// Act
	await user.paste("1\n2");

	// Assert
	await waitFor(() => expect(inRange("p1", "capacity")).toBe(true));
	expect(inRange("p2", "capacity")).toBe(false);
});

test("of two pastes that wait to be written, the later one leaves its cells selected", async () => {
	// Arrange
	const user = userEvent.setup();
	const answers: ((wrote: boolean) => void)[] = [];
	const results = [
		[
			{ rowId: "p1", colId: "capacity" },
			{ rowId: "p2", colId: "capacity" },
		],
		[{ rowId: "p1", colId: "capacity" }],
	];
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onPaste={() => ({
				cells: results[answers.length] ?? [],
				wrote: new Promise<boolean>((resolve) => {
					answers.push(resolve);
				}),
			})}
		/>,
	);
	await user.click(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	);
	await user.paste("1\n2");
	await user.paste("1\n2");

	// Act
	await act(async () => answers[0]?.(true));
	await act(async () => answers[1]?.(true));

	// Assert
	await waitFor(() => expect(inRange("p1", "capacity")).toBe(true));
	expect(inRange("p2", "capacity")).toBe(false);
});

test("a paste the page reports wrote nothing ends the range it was laid over", async () => {
	// Arrange
	const user = userEvent.setup();
	renderPasteTarget(() => ({ cells: [], wrote: false }));
	await user.click(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	);
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("p2", "capacity")).toBe(true));

	// Act
	await user.paste("1\n2");

	// Assert
	await waitFor(() => expect(inRange("p2", "capacity")).toBe(false));
});

test("a paste the page reports a very large number of cells written selects them", async () => {
	// Arrange
	const user = userEvent.setup();
	renderPasteTarget(() => ({
		cells: Array.from({ length: 200_000 }, () => ({
			rowId: "p1",
			colId: "capacity",
		})),
		wrote: true,
	}));
	await user.click(
		await screen.findByTestId(gridTestId.cell("p2", "capacity")),
	);

	// Act
	await user.paste("1");

	// Assert
	await waitFor(() => expect(inRange("p1", "capacity")).toBe(true));
});

test("a paste that wrote nothing leaves no selection for a later model update to apply", async () => {
	// Arrange
	const user = userEvent.setup();
	const onPaste = () => ({
		cells: [{ rowId: "p1", colId: "capacity" }],
		wrote: false,
	});
	const grid = (columns: DataGridColumn<Plant>[]) => (
		<>
			<button type="button">Undo</button>
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={columns}
				rows={PLANTS}
				cellRange
				onPaste={onPaste}
			/>
		</>
	);
	const { rerender } = render(grid(COLUMNS));
	await user.click(
		await screen.findByTestId(gridTestId.cell("p2", "capacity")),
	);
	await user.paste("520");
	const undo = screen.getByRole("button", { name: "Undo" });
	act(() => undo.focus());

	// Act
	rerender(grid(COLUMNS.slice(0, 1).concat(COLUMNS.slice(1))));
	rerender(
		grid([{ field: "technology", headerName: "Technology" }, ...COLUMNS]),
	);

	// Assert
	await screen.findByRole("columnheader", { name: /^Technology/ });
	await act(async () => {});
	expect(undo).toHaveFocus();
});

function renderTakePaste(takePaste: (text: string) => boolean) {
	const onPaste = vi.fn(() => ({ cells: [], wrote: false }));
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onPaste={onPaste}
			takePaste={takePaste}
		/>,
	);
	return onPaste;
}

test("a paste on one cell the page takes whole lays out no cells", async () => {
	// Arrange
	const user = userEvent.setup();
	const takePaste = vi.fn(() => true);
	const onPaste = renderTakePaste(takePaste);
	await user.click(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	);

	// Act
	await user.paste("time,G1\n2019-01-01 00:00,1");

	// Assert
	expect(takePaste).toHaveBeenCalledWith("time,G1\n2019-01-01 00:00,1");
	expect(onPaste).not.toHaveBeenCalled();
});

test("a paste the page declines is laid out over the cells as usual", async () => {
	// Arrange
	const user = userEvent.setup();
	const takePaste = vi.fn(() => false);
	const onPaste = renderTakePaste(takePaste);
	await user.click(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	);

	// Act
	await user.paste("520");

	// Assert
	expect(takePaste).toHaveBeenCalledWith("520");
	expect(onPaste).toHaveBeenCalledTimes(1);
});

test("a paste over a block of cells is not offered to the page", async () => {
	// Arrange
	const user = userEvent.setup();
	const takePaste = vi.fn(() => true);
	const onPaste = renderTakePaste(takePaste);
	await user.click(
		await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	);
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("p2", "capacity")).toBe(true));

	// Act
	await user.paste("520");

	// Assert
	expect(takePaste).not.toHaveBeenCalled();
	expect(onPaste).toHaveBeenCalledTimes(1);
});

test("a menu Paste offers the page as it stands when the clipboard answers", async () => {
	// Arrange
	const user = userEvent.setup();
	let answer = (_text: string) => {};
	vi.spyOn(navigator.clipboard, "readText").mockReturnValue(
		new Promise<string>((resolve) => {
			answer = resolve;
		}),
	);
	const opened = vi.fn(() => true);
	const now = vi.fn(() => true);
	const grid = (takePaste: (text: string) => boolean) => (
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			cellRange
			onPaste={() => ({ cells: [], wrote: false })}
			takePaste={takePaste}
		/>
	);
	const { rerender } = render(grid(opened));
	await user.pointer({
		keys: "[MouseRight]",
		target: await screen.findByTestId(gridTestId.cell("p1", "capacity")),
	});
	await user.click(await screen.findByRole("menuitem", { name: /^Paste/ }));
	rerender(grid(now));

	// Act
	await act(async () => answer("520"));

	// Assert
	expect(now).toHaveBeenCalledWith("520");
	expect(opened).not.toHaveBeenCalled();
});

const ABSENT_ROW = { rowId: "p3", colId: "name" };

function FocusHost({ onFocusCellUsed }: { onFocusCellUsed: () => void }) {
	const [rows, setRows] = useState(PLANTS.slice(0, 2));
	return (
		<>
			<button type="button" onClick={() => setRows(PLANTS)}>
				Add Tarifa
			</button>
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={rows}
				focusCell={ABSENT_ROW}
				onFocusCellUsed={onFocusCellUsed}
			/>
		</>
	);
}

test("a focus target for a row the grid does not hold is let go, not kept for a later row of that name", async () => {
	// Arrange
	const onFocusCellUsed = vi.fn();
	render(<FocusHost onFocusCellUsed={onFocusCellUsed} />);
	await screen.findByText("Cestas");
	await waitFor(() => expect(onFocusCellUsed).toHaveBeenCalledTimes(1));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add Tarifa" }));

	// Assert
	await screen.findByText("Tarifa");
	expect(screen.getByTestId(gridTestId.cell("p3", "name"))).not.toHaveClass(
		"ag-cell-focus",
	);
});

const MANY: Plant[] = Array.from({ length: 40 }, (_, i) => ({
	id: `p${i}`,
	name: `Plant ${i}`,
	technology: "solar",
	capacity: i,
}));

test("scrollToRow scrolls to a row the grid holds, and to no other", async () => {
	// Arrange
	const scrolled = watchScroll();
	const grid = createRef<DataGridHandle>();
	const { rerender } = render(
		<DataGrid
			ref={grid}
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={MANY}
		/>,
	);
	await screen.findByText("Plant 0");

	// Act
	let found: boolean | undefined;
	act(() => {
		found = grid.current?.scrollToRow("p30");
	});

	// Assert
	expect(found).toBe(true);
	const far = scrolled.at(-1) ?? 0;
	expect(far).toBeGreaterThan(0);

	// Act
	act(() => {
		found = grid.current?.scrollToRow("q5");
	});
	rerender(
		<DataGrid
			ref={grid}
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={MANY.map((plant) => ({ ...plant, id: `q${plant.capacity}` }))}
		/>,
	);

	// Assert
	expect(found).toBe(false);
	await screen.findByText("Plant 5");
	expect(scrolled.at(-1)).toBe(far);
});

test("scrollToRow finds no row a filter has hidden", async () => {
	// Arrange
	const grid = createRef<DataGridHandle>();
	render(
		<DataGrid
			ref={grid}
			aria-label="Plants"
			rowId={plantId}
			columns={[{ field: "name", headerName: "Name", filter: "text" }]}
			rows={PLANTS}
		/>,
	);
	await userEvent.click(
		await screen.findByTestId(gridTestId.headerFilterButton("name")),
	);
	await userEvent.type(
		await screen.findByTestId(
			gridTestId.textFilterInstanceInput({ source: "column-filter" }),
		),
		"Tarifa",
	);
	await waitFor(() => expect(screen.queryByText("Alqueva")).toBeNull());

	// Act
	let hidden: boolean | undefined;
	let shown: boolean | undefined;
	act(() => {
		hidden = grid.current?.scrollToRow("p1");
		shown = grid.current?.scrollToRow("p3");
	});

	// Assert
	expect(hidden).toBe(false);
	expect(shown).toBe(true);
});

test("scrollTo scrolls once its row arrives, and says so", async () => {
	// Arrange
	const scrolled = watchScroll();
	const onScrolledTo = vi.fn();
	const { rerender } = render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={[]}
			empty={<p>Loading</p>}
			scrollTo="p30"
			onScrolledTo={onScrolledTo}
		/>,
	);

	// Act
	rerender(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={MANY}
			empty={<p>Loading</p>}
			scrollTo="p30"
			onScrolledTo={onScrolledTo}
		/>,
	);

	// Assert
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));
	expect(onScrolledTo).toHaveBeenCalled();
});

test("a compact grid draws shorter rows than the default", async () => {
	// Arrange
	const heightOf = async () =>
		Number.parseFloat(
			(await screen.findByTestId(gridTestId.rowNode("p1"))).style.height,
		);
	const { rerender } = render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
		/>,
	);
	const tall = await heightOf();

	// Act
	rerender(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			compact
		/>,
	);

	// Assert
	await waitFor(async () => expect(await heightOf()).toBeLessThan(tall));
});

test("the selected row reads as selected, follows selectRow, and holds when rows arrive", async () => {
	// Arrange
	const grid = createRef<DataGridHandle>();
	const { rerender } = render(
		<DataGrid
			ref={grid}
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			selectOnArrival="p2"
		/>,
	);
	const rowOf = (id: string) => screen.findByTestId(gridTestId.rowNode(id));
	await waitFor(async () =>
		expect(await rowOf("p2")).toHaveAttribute("aria-selected", "true"),
	);

	// Act
	act(() => grid.current?.selectRow("p3"));

	// Assert
	await waitFor(async () => {
		expect(await rowOf("p3")).toHaveAttribute("aria-selected", "true");
		expect(await rowOf("p2")).toHaveAttribute("aria-selected", "false");
	});

	// Act
	rerender(
		<DataGrid
			ref={grid}
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={[...PLANTS].reverse()}
			selectOnArrival="p1"
		/>,
	);

	// Assert
	await waitFor(async () =>
		expect(await rowOf("p1")).toHaveAttribute("aria-selected", "true"),
	);
});

test("scrollTo is not acknowledged until its row is there", async () => {
	// Arrange
	const onScrolledTo = vi.fn();

	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={COLUMNS}
			rows={PLANTS}
			scrollTo="gone"
			onScrolledTo={onScrolledTo}
		/>,
	);
	await screen.findByText("Cestas");

	// Assert
	expect(onScrolledTo).not.toHaveBeenCalled();
});

test("a cell still measures once the test environment's DOMRect is gone, as when a grid timer fires after teardown", () => {
	// Arrange
	const cell = document.createElement("div");
	cell.className = "ag-cell";
	vi.stubGlobal("DOMRect", undefined);
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});

	// Act
	const measured = cell.getBoundingClientRect();

	// Assert
	expect(measured.width).toBe(120);
});

test("column filters set from outside hide the rows they leave out", async () => {
	// Act
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{ field: "name", headerName: "Name" },
				{
					field: "technology",
					headerName: "Technology",

					filter: "text",
					filterOptions: ["equals", "notEqual", "blank", "notBlank"],
				},
				{ field: "capacity", headerName: "Capacity", filter: "number" },
			]}
			rows={PLANTS}
			filters={{
				technology: { filterType: "text", type: "notEqual", filter: "solar" },
				capacity: { filterType: "number", type: "greaterThan", filter: 100 },
			}}
		/>,
	);

	// Assert
	expect(await screen.findByText("Alqueva")).toBeVisible();
	await waitFor(() => expect(screen.queryByText("Cestas")).toBeNull());
	expect(screen.queryByText("Tarifa")).toBeNull();
});

test("a filter a person sets is handed back as the grid's whole model, with only the options a column offers", async () => {
	// Arrange
	const changed = vi.fn();
	render(
		<DataGrid
			aria-label="Plants"
			rowId={plantId}
			columns={[
				{ field: "name", headerName: "Name", filter: "text" },
				{
					field: "capacity",
					headerName: "Capacity",
					filter: "number",
					filterOptions: ["equals", "inRange", "blank"],
				},
			]}
			rows={PLANTS}
			filters={{ name: { filterType: "text", type: "contains", filter: "a" } }}
			onFiltersChange={changed}
		/>,
	);
	await userEvent.click(
		await screen.findByTestId(gridTestId.headerFilterButton("capacity")),
	);

	// Act
	await userEvent.type(
		await screen.findByTestId(
			gridTestId.numberFilterInstanceInput({ source: "column-filter" }),
		),
		"90",
	);

	// Assert
	await waitFor(() =>
		expect(changed).toHaveBeenLastCalledWith({
			name: { filterType: "text", type: "contains", filter: "a" },
			capacity: { filterType: "number", type: "equals", filter: 90 },
		}),
	);
	expect(
		[
			...document.querySelectorAll(
				".ag-filter select, .ag-picker-field-display",
			),
		]
			.map((each) => each.textContent)
			.join(" "),
	).not.toMatch(/Less than|Contains/);
	await waitFor(() => expect(screen.queryByText("Alqueva")).toBeNull());
});

// jsdom has no layout: the viewport is placed by `placeViewport`, and this places what
// floats over it.
function floatingAt(rect: DOMRect) {
	const element = document.createElement("div");
	element.getBoundingClientRect = () => rect;
	return element;
}

const viewportPadding = () =>
	document.querySelector<HTMLElement>(".ag-grid-viewport")?.style.paddingBottom;

test.each([
	["rows reaching under it get room to scroll clear", 260, 0, "56px"],
	["rows ending above it get none", 320, 0, ""],
	["rows beside it get none", 260, 500, ""],
])(
	"a grid clear of something floating over it: %s",
	async (_, top, left, padding) => {
		// Arrange
		placeViewport();

		// Act
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={PLANTS}
				clearOf={floatingAt(new DOMRect(left, top, 200, 44))}
			/>,
		);
		await screen.findByTestId(gridTestId.cell("p3", "name"));

		// Assert
		await waitFor(() => expect(viewportPadding()).toBe(padding));
	},
);

describe("usage", () => {
	test("each header click is told as a sort, the end of its cycle as none", async () => {
		// Arrange
		const onUsage = vi.fn();
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={SORT_COLUMNS}
				rows={PLANTS}
				onUsage={onUsage}
			/>,
		);
		const name = await screen.findByRole("columnheader", { name: /^Name/ });

		// Act
		for (let click = 0; click < 3; click++)
			await userEvent.click(within(name).getByText("Name"));

		// Assert
		await waitFor(() =>
			expect(onUsage.mock.calls).toEqual([
				[{ event: "sorted", direction: "asc" }],
				[{ event: "sorted", direction: "desc" }],
				[{ event: "sorted", direction: "none" }],
			]),
		);
	});

	test("a header click under a controlled sort is told as the sort it asks for", async () => {
		// Arrange
		const onUsage = vi.fn();
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={SORT_COLUMNS}
				rows={PLANTS}
				sort={null}
				onSortChange={() => {}}
				onUsage={onUsage}
			/>,
		);
		const capacity = await screen.findByRole("columnheader", {
			name: /^Capacity/,
		});

		// Act
		await userEvent.click(within(capacity).getByText("Capacity"));

		// Assert
		await waitFor(() =>
			expect(onUsage.mock.calls).toEqual([
				[{ event: "sorted", direction: "desc" }],
			]),
		);
	});

	test("the quick filter is told once the rows it keeps show, and its clearing too", async () => {
		// Arrange
		const onUsage = vi.fn();
		const grid = (quickFilter: string) => (
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={PLANTS}
				quickFilter={quickFilter}
				onUsage={onUsage}
			/>
		);
		const { rerender } = render(grid(""));
		await screen.findByTestId(gridTestId.cell("p3", "name"));

		// Act
		rerender(grid("tarifa"));
		await waitFor(() => expect(onUsage).toHaveBeenCalledTimes(1));
		rerender(grid(""));

		// Assert
		await waitFor(() =>
			expect(onUsage.mock.calls).toEqual([
				[
					{
						event: "filtered",
						kind: "search",
						filters: 1,
						shown: 1,
						cleared: false,
					},
				],
				[
					{
						event: "filtered",
						kind: "search",
						filters: 0,
						shown: 3,
						cleared: true,
					},
				],
			]),
		);
	});

	test("a column's number filter is told as a number filter with the rows it leaves", async () => {
		// Arrange
		const onUsage = vi.fn();
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={[
					{ field: "name", headerName: "Name", filter: "text" },
					{ field: "capacity", headerName: "Capacity", filter: "number" },
				]}
				rows={PLANTS}
				onUsage={onUsage}
			/>,
		);
		await userEvent.click(
			await screen.findByTestId(gridTestId.headerFilterButton("capacity")),
		);

		// Act
		await userEvent.type(
			await screen.findByTestId(
				gridTestId.numberFilterInstanceInput({ source: "column-filter" }),
			),
			"300",
		);

		// Assert
		await waitFor(() =>
			expect(onUsage).toHaveBeenLastCalledWith({
				event: "filtered",
				kind: "number",
				filters: 1,
				shown: 1,
				cleared: false,
			}),
		);
	});

	test("a column's text filter is told as a filter by value, and its clearing too", async () => {
		// Arrange
		const onUsage = vi.fn();
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={[{ field: "name", headerName: "Name", filter: "text" }]}
				rows={PLANTS}
				onUsage={onUsage}
			/>,
		);
		await userEvent.click(
			await screen.findByTestId(gridTestId.headerFilterButton("name")),
		);
		const input = await screen.findByTestId(
			gridTestId.textFilterInstanceInput({ source: "column-filter" }),
		);
		await userEvent.type(input, "ta");
		await waitFor(() =>
			expect(onUsage).toHaveBeenLastCalledWith(
				expect.objectContaining({ kind: "values", cleared: false }),
			),
		);

		// Act
		await userEvent.clear(input);

		// Assert
		await waitFor(() =>
			expect(onUsage).toHaveBeenLastCalledWith({
				event: "filtered",
				kind: "values",
				filters: 0,
				shown: 3,
				cleared: true,
			}),
		);
	});

	test("filters the page sets are not told", async () => {
		// Arrange
		const onUsage = vi.fn();
		const grid = (filters: DataGridFilters) => (
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={[{ field: "name", headerName: "Name", filter: "text" }]}
				rows={PLANTS}
				filters={filters}
				onUsage={onUsage}
			/>
		);
		const { rerender } = render(grid({}));
		await screen.findByTestId(gridTestId.cell("p3", "name"));

		// Act
		rerender(
			grid({ name: { filterType: "text", type: "contains", filter: "ta" } }),
		);

		// Assert
		await waitFor(() =>
			expect(screen.queryByTestId(gridTestId.cell("p1", "name"))).toBeNull(),
		);
		expect(onUsage).not.toHaveBeenCalled();
	});

	test("a column dragged wider is told once its drag ends", async () => {
		// Arrange
		const onUsage = vi.fn();
		render(
			<DataGrid
				aria-label="Plants"
				rowId={plantId}
				columns={COLUMNS}
				rows={PLANTS}
				onUsage={onUsage}
			/>,
		);
		const name = await screen.findByRole("columnheader", { name: /^Name/ });
		const handle = name.querySelector(".ag-header-cell-resize") as Element;

		// Act
		fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 5 });
		fireEvent.mouseMove(document, { clientX: 140, clientY: 5 });
		fireEvent.mouseMove(document, { clientX: 180, clientY: 5 });
		expect(onUsage).not.toHaveBeenCalled();
		fireEvent.mouseUp(document, { clientX: 180, clientY: 5 });

		// Assert
		await waitFor(() =>
			expect(onUsage.mock.calls).toEqual([[{ event: "resized" }]]),
		);
	});
});
