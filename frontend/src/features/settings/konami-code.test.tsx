import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent } from "#/test/render";
import { useKonamiCode } from "./konami-code";

const KONAMI_CODE =
	"{ArrowUp}{ArrowUp}{ArrowDown}{ArrowDown}{ArrowLeft}{ArrowRight}{ArrowLeft}{ArrowRight}ba";

function Listening({ onMatch }: { onMatch: () => void }) {
	const onKeyDown = useKonamiCode(onMatch);
	return (
		<section aria-label="Listening" onKeyDown={onKeyDown}>
			<input aria-label="Name" />
			<button type="button">Somewhere</button>
		</section>
	);
}

test("the Konami code typed in a text field does not count", async () => {
	// Arrange
	const onMatch = vi.fn();
	renderWithQuery(<Listening onMatch={onMatch} />);
	const user = userEvent.setup();
	await user.click(screen.getByRole("textbox", { name: "Name" }));

	// Act
	await user.keyboard(KONAMI_CODE);

	// Assert
	expect(onMatch).not.toHaveBeenCalled();
	screen.getByRole("button", { name: "Somewhere" }).focus();
	await user.keyboard(KONAMI_CODE);
	expect(onMatch).toHaveBeenCalledOnce();
});
