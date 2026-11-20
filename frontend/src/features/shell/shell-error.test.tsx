import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import { expect, test } from "vitest";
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

test("a failure to reach the server at all says so", async () => {
	// Arrange
	const error = new TypeError("Failed to fetch");

	// Act
	renderShellError(error);

	// Assert
	expect(
		await screen.findByText("The server could not be reached."),
	).toBeInTheDocument();
});

test("an error from the page itself blames no server", async () => {
	// Arrange
	const error = new Error("boom");

	// Act
	renderShellError(error);

	// Assert
	expect(
		await screen.findByText("Try again, or go back to Projects."),
	).toBeInTheDocument();
	expect(
		screen.queryByText("The server could not be reached."),
	).not.toBeInTheDocument();
});

test("a refusal without a problem document names its status, not the connection", async () => {
	// Arrange
	const error = new ApiError(403, "");

	// Act
	renderShellError(error);

	// Assert
	expect(
		await screen.findByText("The server answered 403."),
	).toBeInTheDocument();
	expect(
		screen.queryByText("The server could not be reached."),
	).not.toBeInTheDocument();
});
