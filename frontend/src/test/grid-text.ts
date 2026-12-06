import { within } from "@/test/render";

/**
 * A grid's header text, then each row's in the grid's own order, each cell found by its
 * column, as the grid places cells by column and rows by index, not by DOM order.
 */
export function gridText(grid: HTMLElement): string[][] {
	const headers = within(grid).getAllByRole("columnheader");
	const columns = headers.map((each) => each.getAttribute("col-id") ?? "");
	const rows = new Map<number, Element[]>();
	for (const cell of within(grid).queryAllByRole("gridcell")) {
		const row = cell.closest("[role=row]");
		const at = Number(row?.getAttribute("aria-rowindex"));
		rows.set(at, [...(rows.get(at) ?? []), cell]);
	}
	return [
		headers.map((each) => each.textContent?.trim() ?? ""),
		...[...rows.entries()]
			.sort(([a], [b]) => a - b)
			.map(([, cells]) =>
				columns.map(
					(id) =>
						cells
							.find((cell) => cell.getAttribute("col-id") === id)
							?.textContent?.trim() ?? "",
				),
			),
	];
}
