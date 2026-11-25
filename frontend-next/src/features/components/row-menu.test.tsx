import { expect, test, vi } from "vitest";
import { RowMenu, type RowMenuActions } from "@/features/components/row-menu";
import type { DraftRow } from "@/features/drafts/draft";
import { renderWithQuery, screen, userEvent, within } from "@/test/render";

const ROW: DraftRow = {
	key: "Z1",
	body: { component_type: "Bus", name: "Z1" },
	changed: [],
};

test("Delete reads whether a delete can start when the menu opens, not when the row was drawn", async () => {
	// Arrange
	const actions: { current: RowMenuActions | undefined } = {
		current: {
			onEdit: vi.fn(),
			onDuplicate: vi.fn(),
			onDelete: vi.fn(),
			onRestore: vi.fn(),
		},
	};
	renderWithQuery(<RowMenu row={ROW} actions={actions} />);
	actions.current = {
		...actions.current,
		onDelete: undefined,
	} as RowMenuActions;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Z1 row actions" }));

	// Assert
	expect(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Delete",
		}),
	).toHaveAttribute("aria-disabled", "true");
});
