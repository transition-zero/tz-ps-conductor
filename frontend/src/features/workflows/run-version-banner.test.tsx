import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { expect, test } from "vitest";
import { renderWithQuery, screen } from "#/test/render";
import { RunVersionBanner } from "./run-version-banner";

// The banner holds a Link, which needs a router around it, as shell-error.test.tsx does.
function renderBanner(
	runVersionId: string | undefined,
	currentVersionId: string | undefined,
) {
	const router = createRouter({
		routeTree: createRootRoute({
			// The heading renders beside the banner, so a test can wait for the router
			// before it asserts that the banner says nothing.
			component: () => (
				<>
					<h1>Editor</h1>
					<RunVersionBanner
						runId="run-1"
						runVersionId={runVersionId}
						currentVersionId={currentVersionId}
					/>
				</>
			),
		}),
		history: createMemoryHistory(),
	});
	return renderWithQuery(<RouterProvider router={router} />);
}

function banner() {
	return screen.queryByRole("alert");
}

test("a run of the open version says nothing", async () => {
	// Arrange and act
	renderBanner("v2", "v2");
	await screen.findByRole("heading");

	// Assert
	expect(banner()).not.toBeInTheDocument();
});

test("a run whose version is not yet known says nothing", async () => {
	// Arrange and act
	renderBanner(undefined, "v2");
	await screen.findByRole("heading");

	// Assert
	expect(banner()).not.toBeInTheDocument();
});

test("a run of an earlier version says the statuses are of that run", async () => {
	// Arrange and act
	renderBanner("v1", "v2");
	await screen.findByRole("alert");

	// Assert
	expect(banner()).toBeVisible();
	expect(banner()).toHaveTextContent(/another version/);
});

test("the banner links to the run", async () => {
	// Arrange and act
	renderBanner("v1", "v2");

	// Assert
	expect(await screen.findByRole("link", { name: /run/i })).toHaveAttribute(
		"href",
		"/workflow-runs/run-1",
	);
});
