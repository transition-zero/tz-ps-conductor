import { getGetProjectMockHandler } from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import { expect, test } from "vitest";
import {
	project,
	workflowStepDescription,
	workflowStepPage,
} from "#/test/fixtures";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { draftKey } from "./workflow-draft-store";

const EDITOR = "/projects/Demo/workflows/new";

const SOLVE = workflowStepDescription("workflow.solve", {
	label: "Solve",
	group: "Model",
	parameters: [
		{
			name: "net",
			type: { kind: "network", is_optional: false },
			is_required: true,
			is_keyword_only: false,
		},
		{
			name: "on_infeasible",
			type: {
				kind: "enum",
				is_optional: false,
				allowed_values: ["fail", "continue"],
			},
			is_required: false,
			is_keyword_only: false,
			default: "fail",
		},
	],
});

async function openEditor() {
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
	);
	localStorage.removeItem(draftKey("Demo", "new"));
	await renderWithRouter({ initialLocation: EDITOR });
}

function readDraft() {
	const raw = localStorage.getItem(draftKey("Demo", "new"));
	return raw === null ? undefined : JSON.parse(raw);
}

async function addSolve() {
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));
}

test("the editor says that it keeps the workflow in the browser alone", async () => {
	// Arrange and act
	await openEditor();

	// Assert
	expect(await screen.findByText(/browser alone/)).toBeVisible();
});

test("a step picked from the palette joins the draft and the graph", async () => {
	// Arrange
	await openEditor();

	// Act
	await addSolve();

	// Assert
	await waitFor(() =>
		expect(readDraft().workflow.steps).toEqual([
			{ kind: "step", id: "solve", step: "workflow.solve" },
		]),
	);
	expect(screen.getByRole("group", { name: /Solve \(solve\)/ })).toBeVisible();
});

test("a loop takes a step into its body when the loop is picked", async () => {
	// Arrange
	await openEditor();
	await userEvent.click(screen.getByRole("button", { name: "Add a loop" }));

	// Act
	fireEvent.click(screen.getByRole("group", { name: /Loop until/ }));
	await addSolve();

	// Assert
	await waitFor(() => {
		const [loop] = readDraft().workflow.steps;
		expect(loop.body).toEqual([
			{ kind: "step", id: "solve", step: "workflow.solve" },
		]);
	});
});

test("the side panel writes a keyword of the picked step", async () => {
	// Arrange
	await openEditor();
	await addSolve();
	fireEvent.click(screen.getByRole("group", { name: /Solve \(solve\)/ }));

	// Act
	await userEvent.click(
		await screen.findByRole("combobox", { name: "on_infeasible" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "continue" }),
	);

	// Assert
	await waitFor(() =>
		expect(readDraft().workflow.steps[0].keywords).toEqual({
			on_infeasible: "continue",
		}),
	);
});

test("a variable joins the draft", async () => {
	// Arrange
	await openEditor();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a variable" }),
	);

	// Assert
	await waitFor(() =>
		expect(readDraft().workflow.variables).toEqual([
			{ name: "new_variable", type: "float" },
		]),
	);
});

test("Undo takes back the last change", async () => {
	// Arrange
	await openEditor();
	await addSolve();
	await waitFor(() => expect(readDraft().workflow.steps).toHaveLength(1));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() => expect(readDraft()?.workflow.steps ?? []).toEqual([]));
});

test("a draft stays after a reload", async () => {
	// Arrange
	await openEditor();
	await addSolve();
	await waitFor(() => expect(readDraft().workflow.steps).toHaveLength(1));

	// Act
	await renderWithRouter({ initialLocation: EDITOR });

	// Assert
	const graphs = await screen.findAllByRole("group", {
		name: /Solve \(solve\)/,
	});
	expect(graphs.length).toBeGreaterThan(0);
});

test("the node panel edits a loop's pass limit", async () => {
	// Arrange
	await openEditor();
	await userEvent.click(screen.getByRole("button", { name: "Add a loop" }));
	fireEvent.click(screen.getByRole("group", { name: /Loop until/ }));
	const panel = screen.getByRole("region", { name: "Node" });
	const limit = within(panel).getByRole("spinbutton", { name: "Pass limit" });
	expect(limit).toHaveValue(10);

	// Act
	await userEvent.clear(limit);
	await userEvent.type(limit, "5");

	// Assert
	await waitFor(() => expect(readDraft().workflow.steps[0].max_passes).toBe(5));
});
