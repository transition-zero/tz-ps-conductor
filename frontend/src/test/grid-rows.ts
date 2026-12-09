import { gridTestId } from "@/components/data-grid/testing";
import { savedRowId } from "@/features/components/utils";
import { screen, waitFor, within } from "@/test/render";

/**
 * The grid's ID for the row whose name cell shows `name`. A row the draft creates is
 * keyed by its create's id, which a test that adds it through the page cannot know.
 */
export function rowIdOf(name: string): string {
	for (const cell of document.querySelectorAll<HTMLElement>(
		'[role="gridcell"][col-id="name"]',
	)) {
		if (within(cell).queryAllByText(name, { exact: true }).length === 0)
			continue;
		const id = cell.closest("[row-id]")?.getAttribute("row-id");
		if (id != null) return id;
	}
	return savedRowId(name);
}

export const cellOf = (name: string, column: string) =>
	screen.getByTestId(gridTestId.cell(rowIdOf(name), column));

export const findCellOf = (name: string, column: string) =>
	waitFor(() => cellOf(name, column));

export const queryCellOf = (name: string, column: string) =>
	screen.queryByTestId(gridTestId.cell(rowIdOf(name), column));

export const checkboxOf = (name: string) =>
	screen.getByTestId(gridTestId.selectionColumnCheckbox(rowIdOf(name)));

// A true/false cell draws a box named as its editor's is, and the header a select-all box;
// the editor's sits outside both.
export const queryBoolEditor = (name?: string) =>
	screen
		.queryAllByRole("checkbox", name === undefined ? {} : { name })
		.find(
			(each) =>
				each.closest('[role="gridcell"], [role="columnheader"]') === null,
		) ?? null;

export const findBoolEditor = (name?: string) =>
	waitFor(() => {
		const editor = queryBoolEditor(name);
		if (editor === null) throw new Error("No true/false editor is open");
		return editor;
	});
