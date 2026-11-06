import { expect, test } from "vitest";
import { renderWithRouter, screen, userEvent } from "@/test/render";

test("the index's toggle switches to the dark theme", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Switch to dark theme" }),
	);

	// Assert
	expect(document.documentElement).toHaveClass("dark");
});
