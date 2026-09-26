import { expect, test } from "vitest";
import { renderWithQuery, screen, userEvent, waitFor } from "#/test/render";
import { DataGrid, type DataGridColumn } from ".";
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
	{
		field: "technology",
		headerName: "Technology",
		filter: "set",
		groupBy: true,
	},
	{ field: "capacity", headerName: "Capacity", numeric: true, sort: "desc" },
];

const plantId = (plant: Plant) => plant.id;

test("each row renders under its id", async () => {
	// Arrange
	const rows = PLANTS;

	// Act
	renderWithQuery(<DataGrid columns={COLUMNS} rows={rows} rowId={plantId} />);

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
	renderWithQuery(<DataGrid columns={COLUMNS} rows={rows} rowId={plantId} />);

	// Assert
	await screen.findByTestId(gridTestId.rowNode("p1"));
	const order = ["p1", "p2", "p3"].map((id) =>
		screen.getByTestId(gridTestId.rowNode(id)).getAttribute("row-index"),
	);
	expect(order).toEqual(["0", "1", "2"]);
});

test("a set filter and grouping render flat under community without a diagnostic", async () => {
	// Arrange
	const rows = PLANTS;

	// Act
	renderWithQuery(<DataGrid columns={COLUMNS} rows={rows} rowId={plantId} />);

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("p3", "technology")),
	).toHaveTextContent("wind");
});

test("the quick filter hides the rows that do not match", async () => {
	// Arrange
	renderWithQuery(
		<DataGrid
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

test("no rows shows the empty slot instead of the grid", () => {
	// Arrange
	const rows: Plant[] = [];

	// Act
	renderWithQuery(
		<DataGrid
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
