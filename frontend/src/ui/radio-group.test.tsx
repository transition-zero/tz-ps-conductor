import { expect, test } from "vitest";
import { renderWithQuery as render, screen } from "@/test/render";
import { RadioGroup, RadioGroupItem } from "./radio-group";

test("a disabled radio carries the attribute its disabled styling keys on", () => {
	// Arrange
	render(
		<RadioGroup>
			<RadioGroupItem value="a" disabled aria-label="A" />
		</RadioGroup>,
	);

	// Act
	const radio = screen.getByRole("radio", { name: "A" });

	// Assert
	expect(radio).toHaveAttribute("data-disabled");
	expect(radio.className).toContain("data-disabled:opacity-50");
	expect(radio.className).not.toMatch(/(^|\s)disabled:/);
});
