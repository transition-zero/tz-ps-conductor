import { expect, test } from "vitest";
import { render, screen, userEvent } from "#/test/render";
import { TextEditor } from "./editors";

function editor(caretIn: ((text: string) => number) | undefined) {
	return (
		<TextEditor
			label="P Nom"
			initial="3300"
			caretIn={caretIn}
			cell={{ width: 120, height: 32 }}
			check={(text) => ({ value: text })}
			onCommit={() => {}}
			close={() => {}}
		/>
	);
}

test("a re-render while editing keeps the double-click's caret, not a selection of everything typed", async () => {
	// Arrange
	const { rerender } = render(editor(() => 2));
	const input = screen.getByRole<HTMLInputElement>("textbox", {
		name: "P Nom",
	});
	await userEvent.keyboard("9");

	// Act
	rerender(editor(undefined));
	await userEvent.keyboard("8");

	// Assert
	expect(input).toHaveValue("339800");
});
