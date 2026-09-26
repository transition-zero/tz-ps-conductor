import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { expect, test } from "vitest";
import { ApiError } from "#/sdk/client";
import { renderWithQuery, screen } from "#/test/render";
import { ShellError } from "./shell-error";

function renderShellError(error: Error) {
	const router = createRouter({
		routeTree: createRootRoute({
			component: () => <ShellError error={error} reset={() => {}} />,
		}),
		history: createMemoryHistory(),
	});
	return renderWithQuery(<RouterProvider router={router} />);
}

test("an error with no problem document says the server could not be reached", async () => {
	// Arrange
	const error = new ApiError(502, "<html>Bad Gateway</html>");

	// Act
	renderShellError(error);

	// Assert
	expect(
		await screen.findByText("The server could not be reached."),
	).toBeInTheDocument();
});
