import { getGetWorkflowRunMockHandler } from "@tz-ps-composer/sdk/generated/workflow-runs/workflow-runs.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import { workflowRun } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { renderWithRouter, screen } from "#/test/render";
import { server } from "#/test/server";

const PAGE = "/workflow-runs/3f2a9c0d5e";

test("the run page shows the name of the run as its heading", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunMockHandler(
			workflowRun("3f2a9c0d5e", { name: "raise-gas" }),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "raise-gas" }),
	).toBeInTheDocument();
});

test("a missing run shows that the workflow run is not found, naming it", async () => {
	// Arrange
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
