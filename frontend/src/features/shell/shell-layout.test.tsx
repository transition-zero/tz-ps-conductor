import { expect, test } from "vitest";
import { renderWithRouter, screen } from "#/test/render";

test("the root sends the browser to the projects page", async () => {
	// Arrange
	const location = "/";

	// Act
	const { router } = await renderWithRouter({ initialLocation: location });

	// Assert
	expect(router.state.location.pathname).toBe("/projects");
	expect(
		await screen.findByRole("heading", { name: "Projects" }),
	).toBeInTheDocument();
});
