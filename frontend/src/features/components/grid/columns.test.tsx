import { expect, test } from "vitest";
import { DataGrid } from "#/lib/data-grid";
import { gridTestId } from "#/lib/data-grid/testing";
import { field } from "#/test/fixtures";
import { renderWithQuery, screen, userEvent } from "#/test/render";
import type { DraftRow } from "../draft/draft";
import { componentColumns, type GridContext } from "./columns";
import type { TypeSeries } from "./grid-fields";
import { GridScopeContext } from "./grid-scope";

const FIELDS = [field("p_nom")];

const ROWS: DraftRow[] = [
	{
		key: "g1",
		body: { name: "g1", component_type: "Generator", p_nom: 100 },
		changed: [],
	},
];

const ignore = () => {};

function grid(series: TypeSeries) {
	const context: GridContext = {
		project: "iberia",
		network: "base",
		framework: "pypsa",
		type: "generators",
		componentType: "Generator",
		helpers: [],
		tokens: new Map(),
		series,
		edit: ignore,
		rename: ignore,
		writeCells: ignore,
		revert: ignore,
		remove: ignore,
		restore: ignore,
		reset: ignore,
		duplicate: ignore,
		editRow: ignore,
	};
	return (
		<GridScopeContext value={{ fields: FIELDS, context }}>
			<DataGrid
				aria-label="Components"
				columns={componentColumns(FIELDS, new Set(["p_nom"]), context)}
				rows={ROWS}
				rowId={(row) => row.key}
			/>
		</GridScopeContext>
	);
}

test("an open editor keeps what was typed when the columns are rebuilt", async () => {
	// Arrange
	const { rerender } = renderWithQuery(grid({}));
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("g1", "p_nom")),
	);
	await userEvent.keyboard("250");

	// Act
	rerender(grid({}));

	// Assert
	expect(await screen.findByRole("textbox", { name: "p_nom" })).toHaveValue(
		"250",
	);
});
