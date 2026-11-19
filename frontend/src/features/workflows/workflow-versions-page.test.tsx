import { getGetProjectMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getRestoreWorkflowVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	project,
	storedWorkflow,
	storedWorkflowVersion,
	workflowStepDescription,
	workflowStepPage,
} from "#/test/fixtures";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const SOLVE = workflowStepDescription("workflow.solve", {
	label: "Solve",
	group: "Model",
});

const FORM = {
	name: "raise-gas",
	variables: [],
	steps: [{ kind: "step" as const, id: "solve", step: "workflow.solve" }],
};

const VERSIONS = "/projects/Demo/workflows/raise-gas/versions";

async function listVersionRows() {
	const list = await screen.findByRole("list", { name: "Versions" });
	const [newest, earlier] = within(list).getAllByRole("listitem");
	if (newest === undefined || earlier === undefined) {
		throw new Error("the page lists fewer than two versions");
	}
	return { newest, earlier };
}

async function openVersions(...handlers: Parameters<typeof server.use>) {
	server.use(
		...handlers,
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", "v7", FORM)),
		getListWorkflowVersionsMockHandler({
			items: [
				storedWorkflowVersion("v6", 1, "first"),
				storedWorkflowVersion("v7", 2, "second"),
			],
		}),
	);
	return await renderWithRouter({ initialLocation: VERSIONS });
}

test("every version of a workflow is listed, newest first", async () => {
	// Arrange and act
	await openVersions();

	// Assert
	const { newest, earlier } = await listVersionRows();
	expect(within(newest).getByText("2. second")).toBeVisible();
	expect(within(earlier).getByText("1. first")).toBeVisible();
});

test("the version the editor opened is marked as the current one", async () => {
	// Arrange and act
	await openVersions();

	// Assert
	const { newest } = await listVersionRows();
	expect(within(newest).getByText("Current")).toBeVisible();
	expect(within(newest).queryByRole("button", { name: "Restore" })).toBeNull();
});

test("an earlier version restores", async () => {
	// Arrange
	let restored: string | null = null;
	await openVersions(
		getRestoreWorkflowVersionMockHandler(async ({ params }) => {
			restored = String(params.versionId);
			return storedWorkflow("raise-gas", "v8", FORM);
		}),
	);
	const { earlier } = await listVersionRows();

	// Act
	await userEvent.click(
		within(earlier).getByRole("button", { name: "Restore" }),
	);

	// Assert
	await waitFor(() => expect(restored).toBe("v6"));
});

test("a version shows the code it stores", async () => {
	// Arrange
	await openVersions(
		http.get("*/projects/:project/workflows/:name", ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			return HttpResponse.json({
				...storedWorkflow("raise-gas", version ?? "v7", FORM),
				code: `# raise_gas.py of ${version}\n`,
			});
		}),
	);
	const { earlier } = await listVersionRows();

	// Act
	await userEvent.click(
		within(earlier).getByRole("button", { name: "Show the code" }),
	);

	// Assert
	expect(await screen.findByText(/# raise_gas.py of v6/)).toBeVisible();
});
