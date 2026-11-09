import { expect, test } from "vitest";
import { renderWithRouter, screen, userEvent } from "@/test/render";

test("the index's theme menu switches to the dark theme", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Theme" }));
	await userEvent.click(await screen.findByRole("radio", { name: "Dark" }));

	// Assert
	expect(document.documentElement).toHaveClass("dark");
});
