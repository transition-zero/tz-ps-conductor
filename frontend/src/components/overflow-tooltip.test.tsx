import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { captureResizeObservers, clipEvery } from "@/test/clipping";
import { renderWithQuery as render } from "@/test/render";

test("a focusable title becomes a tab stop when a new text clips in a box that keeps its size", async () => {
	// Arrange
	captureResizeObservers();
	const title = (text: string) => (
		<OverflowTooltip
			focusable
			text={text}
			render={<span className="truncate">{text}</span>}
		/>
	);
	const { rerender } = render(title("Dispatch"));
	expect(screen.getByText("Dispatch")).not.toHaveAttribute("tabindex");

	// Act
	clipEvery(HTMLSpanElement);
	rerender(title("Dispatch by carrier across every bus in the network"));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByText("Dispatch by carrier across every bus in the network"),
		).toHaveAttribute("tabindex", "0"),
	);
});
