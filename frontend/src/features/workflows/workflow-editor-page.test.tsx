import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { getGetProjectMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse, http } from "msw";
import { expect, test, vi } from "vitest";
import {
	project,
	storedWorkflow,
	workflowRun,
	workflowRunGraph,
	workflowRunNode,
	workflowRunNodes,
	workflowStepDescription,
	workflowStepPage,
} from "#/test/fixtures";
import {
	fireEvent,
	renderWithQuery,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { ThemeProvider } from "#/ui/components/theme-provider";
import { draftKey } from "./workflow-draft-store";
import { WorkflowEditorPage } from "./workflow-editor-page";
import { runNodesQueryOptions } from "./workflow-run-statuses";

const EDITOR = "/projects/Demo/workflows/new";

const SOLVE = workflowStepDescription("workflow.solve", {
	output: {
		kind: "model",
		is_optional: false,
		fields: [
			{ name: "is_feasible", type: { kind: "boolean", is_optional: false } },
			{ name: "network", type: { kind: "network", is_optional: false } },
		],
	},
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
			name: "keep_log",
			type: { kind: "boolean", is_optional: false },
			is_required: false,
			is_keyword_only: true,
			default: true,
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
	return await renderWithRouter({ initialLocation: EDITOR });
}

async function openStoredEditor(stored: unknown) {
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
	);
	localStorage.setItem(draftKey("Demo", "new"), JSON.stringify(stored));
	return await renderWithRouter({ initialLocation: EDITOR });
}

function readDraft(name = "new") {
	const raw = localStorage.getItem(draftKey("Demo", name));
	return raw === null ? undefined : JSON.parse(raw);
}

async function addSolve() {
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));
}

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
	const first = await openEditor();
	await addSolve();
	await waitFor(() => expect(readDraft().workflow.steps).toHaveLength(1));
	first.unmount();

	// Act
	await renderWithRouter({ initialLocation: EDITOR });

	// Assert
	expect(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
	).toBeVisible();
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

test("the node panel names each loop field and explains it on an icon", async () => {
	// Arrange
	await openEditor();
	await userEvent.click(screen.getByRole("button", { name: "Add a loop" }));
	fireEvent.click(screen.getByRole("group", { name: /Loop until/ }));
	const panel = screen.getByRole("region", { name: "Node" });

	// Act
	await userEvent.hover(
		within(panel).getByRole("button", { name: "What At the pass limit means" }),
	);

	// Assert
	expect(
		await screen.findByText(/Stop ends the run as not converged/),
	).toBeVisible();
});

test("the node panel edits what a loop does at its pass limit", async () => {
	// Arrange
	await openEditor();
	await userEvent.click(screen.getByRole("button", { name: "Add a loop" }));
	fireEvent.click(screen.getByRole("group", { name: /Loop until/ }));
	const panel = screen.getByRole("region", { name: "Node" });

	// Act
	await userEvent.click(
		within(panel).getByRole("combobox", { name: "At the pass limit" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "continue" }),
	);

	// Assert
	await waitFor(() =>
		expect(readDraft().workflow.steps[0].on_limit).toBe("continue"),
	);
});

const CHANGE = workflowStepDescription("workflow.change", {
	label: "Change",
	group: "Model",
	parameters: [
		{
			name: "net",
			type: { kind: "network", is_optional: false },
			is_required: true,
			is_keyword_only: false,
		},
		{
			name: "attributes",
			type: { kind: "attribute_changes", is_optional: false },
			is_required: false,
			is_keyword_only: true,
		},
	],
});

const SAVE = workflowStepDescription("workflow.save", {
	label: "Save",
	group: "Persistence",
	parameters: [
		{
			name: "net",
			type: { kind: "network", is_optional: false },
			is_required: true,
			is_keyword_only: false,
		},
		{
			name: "as_new_version_of",
			type: { kind: "network_ref", is_optional: true },
			is_required: false,
			is_keyword_only: true,
			default: null,
		},
	],
});

test("a change step writes each attribute under its own keyword", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([CHANGE])),
	);
	localStorage.removeItem(draftKey("Demo", "new"));
	await renderWithRouter({ initialLocation: EDITOR });
	await userEvent.click(await screen.findByRole("button", { name: "Change" }));
	fireEvent.click(
		await screen.findByRole("group", { name: /Change \(change\)/ }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Add an attribute" }),
	);
	await userEvent.type(
		screen.getByRole("textbox", { name: "Attribute" }),
		"p_nom",
	);

	// Assert
	await waitFor(() =>
		expect(readDraft().workflow.steps[0].keywords).toEqual({
			p_nom: { $set: null },
		}),
	);
});

test("a reference that a step may leave out can be cleared", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SAVE])),
	);
	localStorage.setItem(
		draftKey("Demo", "new"),
		JSON.stringify({
			workflow: {
				name: "new",
				variables: [{ name: "base", type: "NetworkRef" }],
				steps: [],
			},
			layout: {},
		}),
	);
	await renderWithRouter({ initialLocation: EDITOR });
	await userEvent.click(await screen.findByRole("button", { name: "Save" }));
	fireEvent.click(await screen.findByRole("group", { name: /Save \(save\)/ }));

	// Act
	await userEvent.click(
		await screen.findByRole("combobox", { name: "as_new_version_of" }),
	);

	// Assert
	expect(await screen.findByRole("option", { name: "None" })).toBeVisible();
});

test("a step added while a node the form does not hold is picked still joins", async () => {
	// Arrange
	await openEditor();
	await userEvent.click(screen.getByRole("button", { name: "Add a loop" }));
	// The loop input is drawn by the graph and is no node of the form.
	fireEvent.click(screen.getByRole("group", { name: "Loop input" }));

	// Act
	await addSolve();

	// Assert
	await waitFor(() => expect(readDraft().workflow.steps).toHaveLength(2));
});

test("a loop takes a finished-when test from the node panel", async () => {
	// Arrange
	await openEditor();
	await userEvent.click(screen.getByRole("button", { name: "Add a loop" }));
	fireEvent.click(screen.getByRole("group", { name: /Loop until/ }));
	await addSolve();
	fireEvent.click(screen.getByRole("group", { name: /Loop until/ }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a finished-when test" }),
	);

	// Assert
	await waitFor(() => {
		const [loop] = readDraft().workflow.steps;
		const kinds = loop.body.map((node: { kind: string }) => node.kind);
		expect(kinds).toContain("finished_when");
	});
});

test("an edit survives a browser that keeps no draft", async () => {
	// Arrange
	await openEditor();
	const setItem = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(() => {
			throw new DOMException("quota", "QuotaExceededError");
		});

	// Act
	await addSolve();

	// Assert
	expect(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
	).toBeVisible();
	setItem.mockRestore();
});

test("a stored draft whose steps are not nodes opens an empty workflow", async () => {
	// Arrange and act
	await openStoredEditor({
		workflow: { name: "new", variables: [], steps: [null] },
		layout: {},
	});

	// Assert
	expect(
		(await screen.findAllByRole("region", { name: "Steps" }))[0],
	).toBeVisible();
});

test("a stored draft with no layout opens an empty workflow", async () => {
	// Arrange and act
	await openStoredEditor({
		workflow: {
			name: "new",
			variables: [],
			steps: [{ kind: "step", id: "solve", step: "workflow.solve" }],
		},
		layout: null,
	});

	// Assert
	expect(
		(await screen.findAllByRole("region", { name: "Steps" }))[0],
	).toBeVisible();
});

test("a parameter the step leaves out shows the default of the step", async () => {
	// Arrange
	await openEditor();
	await addSolve();

	// Act
	fireEvent.click(screen.getByRole("group", { name: /Solve \(solve\)/ }));

	// Assert
	expect(
		await screen.findByRole("checkbox", { name: "keep_log" }),
	).toBeChecked();
});

test("the editor tells the modeller when the workflow changed since their draft", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
	);
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", "v2", null)),
	);
	localStorage.setItem(
		draftKey("Demo", "raise-gas"),
		JSON.stringify({
			workflow: { name: "raise-gas", variables: [], steps: [] },
			layout: {},
			baseVersionId: "v1",
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/raise-gas",
	});

	// Assert
	expect(
		await screen.findByText(/changed since your draft began/),
	).toBeVisible();
});

test("discarding the draft from the banner empties it", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
	);
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", "v2", null)),
	);
	localStorage.setItem(
		draftKey("Demo", "raise-gas"),
		JSON.stringify({
			workflow: {
				name: "raise-gas",
				variables: [],
				steps: [{ kind: "step", id: "solve", step: "workflow.solve" }],
			},
			layout: {},
			baseVersionId: "v1",
		}),
	);
	await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/raise-gas",
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard my draft" }),
	);

	// Assert
	await waitFor(() => expect(readDraft("raise-gas")).toBeUndefined());
});

function seedSolveDraft() {
	localStorage.setItem(
		draftKey("Demo", "new"),
		JSON.stringify({
			workflow: {
				name: "new",
				variables: [],
				steps: [{ kind: "step", id: "solve", step: "workflow.solve" }],
			},
			layout: {},
		}),
	);
}

function renderEditorInRouter(props: {
	runId?: string;
	runVersionId?: string;
}) {
	const router = createRouter({
		routeTree: createRootRoute({
			component: () => (
				<ThemeProvider>
					<WorkflowEditorPage project="Demo" {...props} />
				</ThemeProvider>
			),
		}),
		history: createMemoryHistory(),
	});
	return renderWithQuery(<RouterProvider router={router} />);
}

test("the editor marks a node with the status of the run", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getListWorkflowRunNodesMockHandler(
			workflowRunNodes({
				status: "running",
				nodes: [workflowRunNode("solve", { status: "running" })],
				passes: [],
			}),
		),
	);
	seedSolveDraft();

	// Act
	renderEditorInRouter({ runId: "run-1" });

	// Assert
	const solve = await screen.findByRole("group", { name: /Solve \(solve\)/ });
	expect(await within(solve).findByText("Running")).toBeVisible();
});

test("the editor marks no node while the run is of another version", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getListWorkflowRunNodesMockHandler(
			workflowRunNodes({
				status: "running",
				nodes: [workflowRunNode("solve", { status: "running" })],
				passes: [],
			}),
		),
	);
	// The draft began on v1, and the stored workflow has moved on to v2. The graph on
	// screen is the v1 draft, so a run of v2 is a run of another version, whatever version
	// the stored workflow has reached.
	localStorage.setItem(
		draftKey("Demo", "new"),
		JSON.stringify({
			workflow: {
				name: "new",
				variables: [],
				steps: [{ kind: "step", id: "solve", step: "workflow.solve" }],
			},
			layout: {},
			baseVersionId: "v1",
		}),
	);

	// Act
	renderEditorInRouter({ runId: "run-1", runVersionId: "v2" });

	// Assert
	expect(await screen.findByText(/another version/)).toBeVisible();
	// The run's own pill reads Running in the header, which is right for a run of any
	// version, so the node is where this reads. findBy waits, so a status that arrives
	// late fails here rather than passing.
	const solve = await screen.findByRole("group", { name: /Solve \(solve\)/ });
	await expect(within(solve).findByText("Running")).rejects.toThrow();
});

test("a pass the modeller selects sets the statuses of the body's nodes", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getListWorkflowRunNodesMockHandler(workflowRunNodes()),
	);
	localStorage.setItem(
		draftKey("Demo", "new"),
		JSON.stringify({
			workflow: workflowRunGraph("run-1").workflow,
			layout: {},
		}),
	);
	renderEditorInRouter({ runId: "run-1" });
	// A loop draws collapsed, and its strip of passes is inside it.
	await fireEvent.click(
		await screen.findByRole("button", {
			name: "Expand Loop until (raise-loop)",
		}),
	);
	const loop = await screen.findByRole("group", {
		name: /Loop until \(raise-loop\)/,
	});
	const passes = within(loop).getByRole("group", { name: "Passes" });

	// Act
	await fireEvent.click(
		within(passes).getByRole("button", { name: "Pass 1: Infeasible" }),
	);

	// Assert
	expect(
		within(passes).getByRole("button", { pressed: true }),
	).toHaveAccessibleName("Pass 1: Infeasible");
});

test("the status poll stops when the run ends", () => {
	// Arrange
	const { refetchInterval } = runNodesQueryOptions("run-1");
	const poll = refetchInterval as (argument: {
		state: { data: { status: string } | undefined; error: unknown };
	}) => number | false;

	// Act and assert
	expect(
		poll({ state: { data: { status: "running" }, error: null } }),
	).toBeGreaterThan(0);
	expect(poll({ state: { data: { status: "succeeded" }, error: null } })).toBe(
		false,
	);
});

test("the editor says when the statuses could not be refreshed", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getGetWorkflowRunMockHandler(workflowRun("run-1")),
		getListWorkflowRunNodesMockHandler(
			workflowRunNodes({
				status: "running",
				nodes: [workflowRunNode("solve", { status: "running" })],
				passes: [],
			}),
		),
	);
	seedSolveDraft();
	renderEditorInRouter({ runId: "run-1" });
	// The node's own pill, not the header's: the run and the node both read Running.
	const solve = await screen.findByRole("group", { name: /Solve \(solve\)/ });
	await within(solve).findByText("Running");

	// Act
	server.use(
		http.get("*/workflow-runs/:id/nodes", () =>
			HttpResponse.json({}, { status: 500 }),
		),
	);

	// Assert
	expect(
		await screen.findByText(/statuses could not be refreshed/, undefined, {
			timeout: 10_000,
		}),
	).toBeVisible();
	expect(within(solve).getByText("Running")).toBeVisible();
	// The poll runs every 5 seconds, so this test waits longer than the default 5.
}, 20_000);

async function nameTheWorkflow(name: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: /^Edit name/ }),
	);
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), name);
	await userEvent.keyboard("{Enter}");
}

test("a new workflow opens with no name, so the editor asks for one", async () => {
	// Arrange and act
	await openEditor();

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Edit name: Name this workflow",
		}),
	).toBeVisible();
});

test("a new workflow cannot be saved until the modeller names it", async () => {
	// Arrange
	await openEditor();
	expect(
		await screen.findByRole("button", { name: "Save workflow" }),
	).toBeDisabled();

	// Act
	await nameTheWorkflow("raise-gas");

	// Assert
	expect(screen.getByRole("button", { name: "Save workflow" })).toBeEnabled();
});

test("a name of spaces alone does not count as a name", async () => {
	// Arrange
	await openEditor();

	// Act
	await nameTheWorkflow("   ");

	// Assert
	expect(
		await screen.findByRole("button", { name: "Save workflow" }),
	).toBeDisabled();
});

test("the Code panel says the check could not run", async () => {
	// Arrange and act
	// No handler answers the check, so the request fails.
	await openEditor();

	await userEvent.click(await screen.findByRole("tab", { name: "Code" }));

	// Assert
	expect(
		await screen.findByText(
			"The check could not run, so there is no code to show.",
		),
	).toBeVisible();
});

test("the Code panel keeps the code of the last answer the check gave", async () => {
	// Arrange
	let checks = 0;
	server.use(
		getCheckWorkflowMockHandler(() => {
			checks += 1;
			return checks === 1
				? { code: "# raise_gas.py\n", refusal: null }
				: {
						code: null,
						refusal: {
							message: "step 'solve': missing a required argument: 'net'",
							location: "steps.0",
							step_id: "solve",
							parameter: null,
						},
					};
		}),
	);
	await openEditor();
	await userEvent.click(await screen.findByRole("tab", { name: "Code" }));
	expect(await screen.findByText(/# raise_gas.py/)).toBeVisible();

	// Act
	await addSolve();

	// Assert
	expect(
		await screen.findByText("This code is the answer to an earlier draft."),
	).toBeVisible();
	expect(screen.getByText(/# raise_gas.py/)).toBeVisible();
});

test("a workflow the check refuses cannot be saved", async () => {
	// Arrange
	server.use(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: {
				message: "step 'solve': missing a required argument: 'net'",
				location: "steps.0",
				step_id: "solve",
				parameter: "net",
			},
		}),
	);
	await openEditor();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a loop" }),
	);

	// Act
	await screen.findByText("Fix the errors, then save.");

	// Assert
	expect(screen.getByRole("button", { name: "Save workflow" })).toBeDisabled();
});

test("a step that needs an argument names it on its node, before a check answers", async () => {
	// Arrange
	await openEditor();

	// Act
	await addSolve();

	// Assert
	const node = await screen.findByRole("group", { name: /Solve/ });
	expect(within(node).getByText("net")).toBeVisible();
	expect(within(node).getByText("no value")).toBeVisible();
	expect(screen.getByRole("button", { name: "Save workflow" })).toBeDisabled();
});

test("the node panel picks which network a step reads", async () => {
	// Arrange
	await openEditor();
	await addSolve();
	await addSolve();
	fireEvent.click(
		await screen.findByRole("group", { name: /Solve \(solve-2\)/ }),
	);
	const panel = screen.getByRole("region", { name: "Node" });

	// Act
	await userEvent.click(within(panel).getByRole("combobox", { name: "net" }));
	await userEvent.click(
		await screen.findByRole("option", { name: /Solve \(solve\), its network/ }),
	);

	// Assert
	await waitFor(() =>
		expect(readDraft().workflow.steps[1].input).toEqual({
			$output: "solve",
			attributes: ["network"],
		}),
	);
});

test("a step that reads the node above it holds no input of its own", async () => {
	// Arrange
	await openEditor();
	await addSolve();
	await addSolve();
	fireEvent.click(
		await screen.findByRole("group", { name: /Solve \(solve-2\)/ }),
	);
	const panel = screen.getByRole("region", { name: "Node" });
	await userEvent.click(within(panel).getByRole("combobox", { name: "net" }));
	await userEvent.click(
		await screen.findByRole("option", { name: /Solve \(solve\), its network/ }),
	);
	await waitFor(() =>
		expect(readDraft().workflow.steps[1].input).not.toBeUndefined(),
	);

	// Act
	await userEvent.click(within(panel).getByRole("combobox", { name: "net" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "The node above" }),
	);

	// Assert
	await waitFor(() =>
		expect("input" in readDraft().workflow.steps[1]).toBe(false),
	);
});

test("an argument a draft cleared shows once, with no value beside it", async () => {
	// Arrange
	await openStoredEditor({
		workflow: {
			name: "raise-gas",
			variables: [],
			steps: [
				{ kind: "step", id: "solve", step: "workflow.solve", input: null },
			],
		},
		layout: null,
	});

	// Act
	const node = await screen.findByRole("group", { name: /Solve \(solve\)/ });

	// Assert
	expect(within(node).getAllByText("net")).toHaveLength(1);
	expect(within(node).getByText("no value")).toBeVisible();
});

test("a step inside a loop can read the input of the pass", async () => {
	// Arrange
	await openStoredEditor({
		workflow: {
			name: "raise-gas",
			variables: [],
			steps: [
				{
					kind: "loop_until",
					id: "loop",
					max_passes: 10,
					on_limit: "stop",
					body: [
						{ kind: "step", id: "solve", step: "workflow.solve" },
						{ kind: "step", id: "solve-2", step: "workflow.solve" },
					],
				},
			],
		},
		layout: null,
	});
	fireEvent.click(
		await screen.findByRole("group", { name: /Solve \(solve-2\)/ }),
	);
	const panel = screen.getByRole("region", { name: "Node" });

	// Act
	await userEvent.click(within(panel).getByRole("combobox", { name: "net" }));
	await userEvent.click(
		await screen.findByRole("option", { name: /The loop input/ }),
	);

	// Assert
	await waitFor(() =>
		expect(readDraft().workflow.steps[0].body[1].input).toEqual({
			$loop_input: {},
		}),
	);
});

test("the node panel says which argument a step still needs", async () => {
	// Arrange
	await openEditor();
	await addSolve();

	// Act
	fireEvent.click(await screen.findByRole("group", { name: /Solve/ }));

	// Assert
	const panel = screen.getByRole("region", { name: "Node" });
	expect(
		within(panel).getByText(/needs a value here before it can run/),
	).toBeVisible();
});

test("the node the check refuses is marked", async () => {
	// Arrange
	server.use(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: {
				message: "step 'solve': missing a required argument: 'net'",
				location: "steps.0",
				step_id: "solve",
				parameter: "net",
			},
		}),
	);
	await openEditor();

	// Act
	await addSolve();

	// Assert
	// The check runs after a pause, so the mark waits for its answer.
	await screen.findByText("Fix the errors, then save.", undefined, {
		timeout: 3000,
	});
	const node = await screen.findByRole("group", { name: /Solve/ });
	expect(node.querySelector(".ring-destructive")).not.toBeNull();
});
