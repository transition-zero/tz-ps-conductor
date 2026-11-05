import { http } from "msw";
import { expect, test } from "vitest";
import { turnBetaModeOff, turnBetaModeOn } from "#/features/beta/beta-mode";
import { getGetWorkflowRunMockHandler } from "#/sdk/generated/workflow-runs/workflow-runs.msw";
import { workflowRun } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { act, renderWithRouter, screen } from "#/test/render";
import { server } from "#/test/server";

const PAGE = "/workflow-runs/3f2a9c0d5e";

function breadcrumbs() {
	return screen.getByRole("navigation", { name: "breadcrumb" });
}

test("the run page is not found, and reads no run, while beta mode is off", async () => {
	// Arrange
	const asked: string[] = [];
	server.use(
		getGetWorkflowRunMockHandler(({ request }) => {
			asked.push(request.url);
			return workflowRun("3f2a9c0d5e");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
	expect(asked).toEqual([]);
});

test("while beta mode is off, the run page has the breadcrumbs of any page that is not found", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByText("Page not found");
	expect(breadcrumbs()).toHaveTextContent(/^Projects$/);
});

test("the run page is not found once beta mode turns off", async () => {
	// Arrange
	turnBetaModeOn();
	server.use(
		getGetWorkflowRunMockHandler(
			workflowRun("3f2a9c0d5e", { name: "raise-gas" }),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { level: 1, name: "raise-gas" });

	// Act
	act(() => turnBetaModeOff());

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
	expect(
		screen.queryByRole("heading", { level: 1, name: "raise-gas" }),
	).not.toBeInTheDocument();
	expect(breadcrumbs()).toHaveTextContent(/^Projects$/);
});

test("a missing run shows that the workflow run is not found, naming it", async () => {
	// Arrange
	turnBetaModeOn();
	server.use(
		http.get("*/workflow-runs/:id", () =>
			problemResponse(
				404,
				"workflow-run-not-found",
				"no workflow run '3f2a9c0d5e'",
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("Workflow run not found")).toBeInTheDocument();
	expect(
		screen.getByText("3f2a9c0d5e", {
			selector: "[data-slot=empty-description]",
		}),
	).toBeInTheDocument();
});
