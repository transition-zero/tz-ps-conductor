import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import axe from "axe-core";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { renderWithQuery as render, screen, userEvent } from "@/test/render";
import { DataGrid, type DataGridColumn, gridEdition } from ".";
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

const plantId = (plant: Plant) => plant.id;

const COLUMNS: DataGridColumn<Plant>[] = [
	{ field: "name", headerName: "Name" },
	{ field: "capacity", headerName: "Capacity" },
];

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

test("a sortable header announces its hint in Composer's words", async () => {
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

test("an empty table says so in Composer's words", async () => {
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
		token("--muted-foreground"),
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
