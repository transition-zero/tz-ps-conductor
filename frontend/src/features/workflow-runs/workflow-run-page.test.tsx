import { expect, test } from "vitest";
import { getGetWorkflowRunMockHandler } from "#/sdk/generated/workflow-runs/workflow-runs.msw";
import { workflowRun } from "#/test/fixtures";
import { renderWithRouter, screen } from "#/test/render";
import { server } from "#/test/server";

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
	await renderWithRouter({ initialLocation: "/workflow-runs/3f2a9c0d5e" });

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
	expect(asked).toEqual([]);
});
