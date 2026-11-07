import { expect } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { screen, waitFor, within } from "#/test/render";

function byColumnIndex(a: Element, b: Element) {
	return (
		Number(a.getAttribute("aria-colindex")) -
		Number(b.getAttribute("aria-colindex"))
	);
}

// A grid's header text in the order it shows them; a pinned column's header sits in a
// container of its own, so DOM order is not display order.
export function headersOf(scope: HTMLElement = document.body) {
	return [...scope.querySelectorAll("[role=columnheader]")]
		.sort(byColumnIndex)
		.map((header) => header.textContent?.trim());
}

// A grid's cell text, row by row, in the order the grid shows them.
export function rowsOf(scope: HTMLElement = document.body) {
	const columns = [...scope.querySelectorAll("[role=columnheader][col-id]")]
		.sort(byColumnIndex)
		.map((header) => header.getAttribute("col-id") ?? "");
	const rows = new Map<string, number>();
	for (const row of scope.querySelectorAll("[row-id]")) {
		rows.set(
			row.getAttribute("row-id") ?? "",
			Number(row.getAttribute("row-index")),
		);
	}
	return [...rows]
		.sort(([, a], [, b]) => a - b)
		.map(([rowId]) =>
			columns.map(
				(colId) =>
					within(scope).getByTestId(gridTestId.cell(rowId, colId)).textContent,
			),
		);
}

// The grid in `region`, or the page's only grid, once its rows, headers and every
// row's cells have rendered: a subtitled header renders after the grid does, and a row
// element can exist before its cells do.
export async function findGrid(region?: string) {
	const scope =
		region === undefined
			? screen
			: within(await screen.findByRole("region", { name: region }));
	const grid = await scope.findByRole("grid");
	await waitFor(() => {
		expect(grid.querySelector("[row-id]")).not.toBeNull();
		expect(headersOf(grid)).not.toContain("");
		const columns = grid.querySelectorAll("[role=columnheader][col-id]");
		for (const row of grid.querySelectorAll("[row-id]")) {
			const rowId = row.getAttribute("row-id") ?? "";
			for (const column of columns) {
				const colId = column.getAttribute("col-id") ?? "";
				expect(
					within(grid).queryByTestId(gridTestId.cell(rowId, colId)),
				).not.toBeNull();
			}
		}
	});
	return grid;
}
