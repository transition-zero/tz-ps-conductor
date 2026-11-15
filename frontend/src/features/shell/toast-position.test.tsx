import { toast } from "sonner";
import { expect, test } from "vitest";
import { renderWithRouter, screen } from "#/test/render";

test("toasts sit above the footer of a dialog or sheet", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });

	// Act
	toast("Imported p_set: 3 new.");
	await screen.findByText("Imported p_set: 3 new.");

	// Assert
	const toaster = document.querySelector<HTMLElement>("[data-sonner-toaster]");
	expect(toaster?.style.getPropertyValue("--offset-bottom")).toBe("96px");
	expect(toaster?.style.getPropertyValue("--mobile-offset-bottom")).toBe(
		"96px",
	);
});
