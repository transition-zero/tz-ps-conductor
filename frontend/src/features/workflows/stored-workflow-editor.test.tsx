import type { WorkflowNode } from "@tz-ps-composer/sdk/generated/model/workflowNode";
import { getGetProjectMockHandler } from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getRestoreWorkflowVersionMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-composer/sdk/generated/workflows/workflows.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	project,
	storedWorkflow,
	storedWorkflowVersion,
	workflowRun,
	workflowStepDescription,
	workflowStepPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { storedWorkflowListQueryOptions } from "./stored-workflow";
import { draftKey } from "./workflow-draft-store";

const SOLVE = workflowStepDescription("workflow.solve", {
	output: {
		kind: "model",
		is_optional: false,
		fields: [
			{ name: "is_feasible", type: { kind: "boolean", is_optional: false } },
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

const FORM = {
	name: "raise-gas",
	variables: [{ name: "base", type: "NetworkRef" }],
	// The solve reads the network variable, so the draft needs no other argument and the
	// editor marks no gap on it.
	steps: [
		{
			kind: "step" as const,
			id: "solve",
			step: "workflow.solve",
			input: { $var: "base" },
		},
	],
};

const EDITOR = "/projects/Demo/workflows/raise-gas";

async function openStored(...handlers: Parameters<typeof server.use>) {
	// A handler a test gives comes first, because the first match answers.
	server.use(
		...handlers,
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", "v7", FORM)),
		getCheckWorkflowMockHandler({ code: "# raise_gas.py\n", refusal: null }),
	);
	localStorage.removeItem(draftKey("Demo", "raise-gas"));
	return await renderWithRouter({ initialLocation: EDITOR });
}

// A save writes only a draft that differs from the stored workflow, so a test of a save
// opens the editor on a draft that already holds a change.
const EDITED_FORM = {
	...FORM,
	variables: [...FORM.variables, { name: "head_room", type: "float" }],
};

async function openStoredEdited(...handlers: Parameters<typeof server.use>) {
	const opened = await openStored(...handlers);
	localStorage.setItem(
		draftKey("Demo", "raise-gas"),
		JSON.stringify({
			workflow: EDITED_FORM,
			layout: {},
			baseVersionId: "v7",
		}),
	);
	return opened;
}

test("a stored workflow opens as its graph", async () => {
	// Arrange and act
	await openStored();

	// Assert
	expect(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
	).toBeVisible();
});

test("the editor's first paint names a variable's type by its label", async () => {
	// Arrange and act
	await openStored(
		http.get("*/api/workflow-variable-types", async () => {
			// The answer is late, so a panel that asked for it itself would still be
			// waiting at the first paint.
			await delay(50);
			return HttpResponse.json({
				items: [{ name: "NetworkRef", label: "Network" }],
			});
		}),
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", "v7", {
				...FORM,
				variables: [{ name: "base", type: "NetworkRef" }],
			}),
		),
	);

	// Assert
	// No wait: the route reads the catalog, so no paint shows the class name.
	expect(
		within(screen.getByRole("combobox", { name: /type/ })).getByText(
			/^Network$/,
		),
	).toBeVisible();
});

test("a refusal shows on the field the check names", async () => {
	// Arrange
	await openStored(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: {
				message: "on_infeasible takes 'fail' or 'continue'",
				location: "steps.0.keywords.on_infeasible",
				step_id: "solve",
				parameter: "on_infeasible",
			},
		}),
	);

	// Act
	fireEvent.click(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
	);

	// Assert
	const panel = screen.getByRole("region", { name: "Node" });
	expect(
		await within(panel).findByText(/takes 'fail' or 'continue'/),
	).toBeVisible();
});

test("a refusal that names no step shows beside Save, with the place it names", async () => {
	// Arrange and act
	await openStored(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: {
				message:
					"the variable 'input_network' names a network; add it with add_network_variable",
				location: "variables.0",
				step_id: null,
				parameter: null,
			},
		}),
	);

	// Assert
	// No node holds this refusal, so the editor shows it where a save is made.
	const refusal = await screen.findByRole("alert");
	expect(refusal).toHaveTextContent(/add it with add_network_variable/);
	expect(refusal).toHaveTextContent(/Variables/);
});

test("the code view shows the code the check answered", async () => {
	// Arrange and act
	await openStored(
		getCheckWorkflowMockHandler({
			code: "# raise_gas.py\n\ndef raise_gas():\n    pass\n",
			refusal: null,
		}),
	);

	// Act
	await userEvent.click(await screen.findByRole("tab", { name: "Code" }));

	// Assert
	expect(await screen.findByText(/def raise_gas/)).toBeVisible();
});

test("a save sends the version the editor opened", async () => {
	// Arrange
	let sent: string | null = null;
	await openStoredEdited(
		getSaveWorkflowMockHandler(async ({ request }) => {
			sent = request.headers.get("If-Match");
			return storedWorkflow("raise-gas", "v8", FORM);
		}),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save workflow" }),
	);

	// Assert
	await waitFor(() => expect(sent).toBe('"v7"'));
});

test("a save from an out-of-date copy tells the modeller to reload", async () => {
	// Arrange
	await openStoredEdited(
		http.put("*/projects/:project/workflows/:name", () =>
			problemResponse(412, "precondition-failed", "someone else saved it"),
		),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save workflow" }),
	);

	// Assert
	expect(await screen.findByText(/Reload it/)).toBeVisible();
});

test("the Run dialog starts a run of the stored workflow", async () => {
	// Arrange
	let sent: unknown;
	await openStored(
		http.post(
			"*/projects/:project/workflows/:name/runs",
			async ({ request }) => {
				sent = await request.json();
				return HttpResponse.json(workflowRun("run-1"), { status: 202 });
			},
		),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));

	// Act
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Run",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(sent).toEqual({
			values: {},
			up_to: null,
			from_run_id: null,
			from_step_key: null,
		}),
	);
});

test("a run stops after the step the modeller picks", async () => {
	// Arrange
	let sent: { up_to?: unknown } | undefined;
	await openStored(
		http.post(
			"*/projects/:project/workflows/:name/runs",
			async ({ request }) => {
				sent = (await request.json()) as { up_to?: unknown };
				return HttpResponse.json(workflowRun("run-1"), { status: 202 });
			},
		),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");

	// Act
	await userEvent.selectOptions(
		within(dialog).getByRole("combobox", { name: "Stop after" }),
		"solve",
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));

	// Assert
	await waitFor(() => expect(sent?.up_to).toBe("solve"));
});

test("a refused run shows the sentence the server gives", async () => {
	// Arrange
	await openStored(
		http.post("*/projects/:project/workflows/:name/runs", () =>
			problemResponse(
				409,
				"workflow-run-in-progress",
				"the workflow already has a run in progress",
			),
		),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"the workflow already has a run in progress",
	);
});

test("a run starts from a step of the run the editor shows", async () => {
	// Arrange
	const sent: Array<Record<string, unknown>> = [];
	await openStored(
		http.post(
			"*/projects/:project/workflows/:name/runs",
			async ({ request }) => {
				sent.push((await request.json()) as Record<string, unknown>);
				return HttpResponse.json(workflowRun("run-1"), { status: 202 });
			},
		),
		http.get("*/workflow-runs/:id", () =>
			HttpResponse.json(
				workflowRun("run-1", {
					status: "succeeded",
					finished_at: "2026-11-20T09:05:00Z",
				}),
			),
		),
	);
	await startTheWholeWorkflow();
	await screen.findByText("Succeeded");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");
	await userEvent.selectOptions(
		within(dialog).getByRole("combobox", { name: "Start from" }),
		"solve",
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]).toMatchObject({
		from_run_id: "run-1",
		from_step_key: "solve",
	});
});

test("a start from a step is offered for no run that has not ended", async () => {
	// Arrange
	await openStored(
		http.post("*/projects/:project/workflows/:name/runs", () =>
			HttpResponse.json(workflowRun("run-1"), { status: 202 }),
		),
		http.get("*/workflow-runs/:id", () =>
			HttpResponse.json(workflowRun("run-1")),
		),
	);

	// Act
	await startTheWholeWorkflow();
	await screen.findByText("Running");
	await userEvent.click(screen.getByRole("button", { name: "Run" }));

	// Assert
	const dialog = await screen.findByRole("dialog");
	expect(
		within(dialog).queryByRole("combobox", { name: "Start from" }),
	).toBeNull();
});

test("a refusal of a start from a step names the step it refused", async () => {
	// Arrange
	let starts = 0;
	await openStored(
		http.post("*/projects/:project/workflows/:name/runs", () => {
			starts += 1;
			if (starts === 1) {
				return HttpResponse.json(workflowRun("run-1"), { status: 202 });
			}
			return problemResponse(
				422,
				"step-key-not-found",
				"the workflow holds no such step",
			);
		}),
		http.get("*/workflow-runs/:id", () =>
			HttpResponse.json(
				workflowRun("run-1", {
					status: "succeeded",
					finished_at: "2026-11-20T09:05:00Z",
				}),
			),
		),
	);
	await startTheWholeWorkflow();
	await screen.findByText("Succeeded");
	await userEvent.click(screen.getByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");

	// Act
	await userEvent.selectOptions(
		within(dialog).getByRole("combobox", { name: "Start from" }),
		"solve",
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));

	// Assert
	const refusal = await within(dialog).findByRole("alert");
	expect(refusal).toHaveTextContent("the workflow holds no such step");
	expect(refusal).toHaveTextContent("The run starts from solve.");
});

async function startTheWholeWorkflow(): Promise<void> {
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Run",
		}),
	);
	// The dialog holds a Run button of its own, so the next read of the page's own Run
	// button waits for the start to close it.
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

test("a refusal of a start clears when the modeller changes the start", async () => {
	// Arrange
	await openStored(
		http.post("*/projects/:project/workflows/:name/runs", () =>
			problemResponse(
				422,
				"step-key-not-found",
				"the workflow holds no such step",
			),
		),
		http.get("*/workflow-runs/:id", () =>
			HttpResponse.json(
				workflowRun("run-1", {
					status: "succeeded",
					finished_at: "2026-11-20T09:05:00Z",
				}),
			),
		),
	);
	localStorage.setItem(
		draftKey("Demo", "raise-gas"),
		JSON.stringify({ workflow: FORM, layout: {}, baseVersionId: "v7" }),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));
	await within(dialog).findByRole("alert");

	// Act
	await userEvent.selectOptions(
		within(dialog).getByRole("combobox", { name: "Stop after" }),
		"solve",
	);

	// Assert
	expect(within(dialog).queryByRole("alert")).toBeNull();
});

test("a start the dialog no longer offers is left out of the run", async () => {
	// Arrange
	const sent: Array<Record<string, unknown>> = [];
	await openStored(
		http.post(
			"*/projects/:project/workflows/:name/runs",
			async ({ request }) => {
				sent.push((await request.json()) as Record<string, unknown>);
				// The first start answers a run that has ended, and every later one a run
				// in flight, so the dialog offers a start and then offers none.
				const id = sent.length === 1 ? "run-1" : "run-2";
				return HttpResponse.json(workflowRun(id), { status: 202 });
			},
		),
		http.get("*/workflow-runs/:id", ({ params }) =>
			HttpResponse.json(
				params.id === "run-1"
					? workflowRun("run-1", {
							status: "succeeded",
							finished_at: "2026-11-20T09:05:00Z",
						})
					: workflowRun("run-2"),
			),
		),
	);
	await startTheWholeWorkflow();
	await screen.findByText("Succeeded");
	await userEvent.click(screen.getByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");
	await userEvent.selectOptions(
		within(dialog).getByRole("combobox", { name: "Start from" }),
		"solve",
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await screen.findByText("Running");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Run" }));
	const again = await screen.findByRole("dialog");
	await userEvent.click(within(again).getByRole("button", { name: "Run" }));

	// Assert
	// The run in flight offers no start, so the start it sends is no start at all.
	await waitFor(() => expect(sent).toHaveLength(3));
	expect(sent[2]).toMatchObject({ from_run_id: null, from_step_key: null });
});

test("a stop-after pick the save removed is left out of the run", async () => {
	// Arrange
	const sent: Array<Record<string, unknown>> = [];
	const renamed = {
		...FORM,
		steps: [{ kind: "step" as const, id: "run-it", step: "workflow.solve" }],
	};
	await openStoredEdited(
		http.post(
			"*/projects/:project/workflows/:name/runs",
			async ({ request }) => {
				sent.push((await request.json()) as Record<string, unknown>);
				return HttpResponse.json(workflowRun("run-1"), { status: 202 });
			},
		),
		getSaveWorkflowMockHandler(storedWorkflow("raise-gas", "v8", renamed)),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");
	await userEvent.selectOptions(
		within(dialog).getByRole("combobox", { name: "Stop after" }),
		"solve",
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save workflow" }),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	const again = await screen.findByRole("dialog");
	await within(again).findByRole("option", { name: "run-it" });
	await userEvent.click(within(again).getByRole("button", { name: "Run" }));

	// Assert
	// The saved workflow holds no step called solve, so the pick goes with it.
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({ up_to: null });
});

test("a run in flight can be cancelled", async () => {
	// Arrange
	let cancelled = false;
	await openStored(
		http.post("*/projects/:project/workflows/:name/runs", () =>
			HttpResponse.json(workflowRun("run-1"), { status: 202 }),
		),
		http.get("*/workflow-runs/:id", () =>
			HttpResponse.json(workflowRun("run-1")),
		),
		http.post("*/workflow-runs/:id/cancel", () => {
			cancelled = true;
			return HttpResponse.json(
				workflowRun("run-1", { is_cancel_requested: true }),
			);
		}),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Run",
		}),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Cancel run" }),
	);

	// Assert
	await waitFor(() => expect(cancelled).toBe(true));
});

test("a refusal on the step alone shows on the node", async () => {
	// Arrange
	await openStored(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: {
				message: "a step of this name is already in the workflow",
				location: "steps.0",
				step_id: "solve",
				parameter: null,
			},
		}),
	);

	// Act
	fireEvent.click(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
	);

	// Assert
	const panel = screen.getByRole("region", { name: "Node" });
	expect(
		await within(panel).findByText(/already in the workflow/),
	).toBeVisible();
});

test("a new workflow's first paint holds the variables panel", async () => {
	// Arrange
	server.use(
		http.get("*/api/workflow-variable-types", async () => {
			await delay(50);
			return HttpResponse.json({ items: [{ name: "float", label: "Number" }] });
		}),
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getCheckWorkflowMockHandler({ code: "# raise_gas.py\n", refusal: null }),
	);
	localStorage.removeItem(draftKey("Demo", "new"));

	// Act
	await renderWithRouter({ initialLocation: "/projects/Demo/workflows/new" });

	// Assert
	expect(screen.getByRole("button", { name: "Add a variable" })).toBeVisible();
});

test("a first save stores the name the modeller gave, and moves the editor to it", async () => {
	// Arrange
	let sent: { workflow?: { name?: unknown } } | undefined;
	await openNew(
		http.post("*/projects/:project/workflows", async ({ request }) => {
			sent = (await request.json()) as { workflow?: { name?: unknown } };
			return HttpResponse.json(storedWorkflow("raise-gas", "v1", FORM), {
				status: 201,
			});
		}),
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", "v1", FORM)),
	);

	// Act
	await save();

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(localStorage.getItem(draftKey("Demo", "raise-gas")) ?? "{}"),
		).toMatchObject({ baseVersionId: "v1" }),
	);
	expect(localStorage.getItem(draftKey("Demo", "new"))).toBeNull();
	expect(sent?.workflow?.name).toBe("raise-gas");
});

test("a workflow the project does not hold shows the not-found page", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		http.get("*/projects/:project/workflows/:name", () =>
			problemResponse(404, "workflow-not-found", "no workflow 'ghost'"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/ghost",
	});

	// Assert
	expect(await screen.findByText("Workflow not found")).toBeVisible();
});

test("the first Undo restores the workflow that was opened", async () => {
	// Arrange
	await openStored();
	fireEvent.click(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
	);
	await userEvent.click(
		within(screen.getByRole("region", { name: "Node" })).getByRole("button", {
			name: "Remove",
		}),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("group", { name: /Solve \(solve\)/ }),
		).not.toBeInTheDocument(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
	).toBeVisible();
	expect(
		JSON.parse(localStorage.getItem(draftKey("Demo", "raise-gas")) ?? "{}"),
	).toMatchObject({ baseVersionId: "v7" });
});

test("a save keeps the edit a modeller makes while it is in flight", async () => {
	// Arrange
	let answer: (() => void) | undefined;
	await openStoredEdited(
		http.put("*/projects/:project/workflows/:name", async () => {
			await new Promise<void>((settle) => {
				answer = settle;
			});
			return HttpResponse.json(storedWorkflow("raise-gas", "v8", FORM));
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Save workflow" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add a loop" }));
	answer?.();

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(localStorage.getItem(draftKey("Demo", "raise-gas")) ?? "{}"),
		).toMatchObject({ baseVersionId: "v8" }),
	);
	const held = JSON.parse(
		localStorage.getItem(draftKey("Demo", "raise-gas")) ?? "{}",
	);
	expect(held.workflow.steps).toHaveLength(2);
});

async function nameTheWorkflow(name: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: /^Edit name/ }),
	);
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), name);
	await userEvent.keyboard("{Enter}");
}

async function openNew(...handlers: Parameters<typeof server.use>) {
	server.use(
		...handlers,
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getCheckWorkflowMockHandler({ code: "# raise_gas.py\n", refusal: null }),
	);
	localStorage.removeItem(draftKey("Demo", "new"));
	localStorage.removeItem(draftKey("Demo", "raise-gas"));
	const rendered = await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/new",
	});
	await nameTheWorkflow("raise-gas");
	return rendered;
}

async function save() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save workflow" }),
	);
}

test("a first save of a name the project holds tells the modeller to pick another", async () => {
	// Arrange
	await openNew(
		http.post("*/projects/:project/workflows", () =>
			problemResponse(409, "workflow-exists", "workflow 'raise-gas' exists"),
		),
	);

	// Act
	await save();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"This project already stores a workflow of that name. Give it another name.",
	);
});

test("a save the builder refuses shows the sentence the server gives", async () => {
	// Arrange
	await openStoredEdited(
		http.put("*/projects/:project/workflows/:name", () =>
			problemResponse(
				422,
				"invalid-workflow",
				"step 'solve': missing a required argument: 'net'",
			),
		),
	);

	// Act
	await save();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"step 'solve': missing a required argument: 'net'",
	);
});

test("a save of a workflow the project no longer holds shows the sentence the server gives", async () => {
	// Arrange
	await openStoredEdited(
		http.put("*/projects/:project/workflows/:name", () =>
			problemResponse(404, "workflow-not-found", "no workflow 'raise-gas'"),
		),
	);

	// Act
	await save();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"no workflow 'raise-gas'",
	);
});

test("a save that names no version tells the modeller to reload the page", async () => {
	// Arrange
	await openStoredEdited(
		http.put("*/projects/:project/workflows/:name", () =>
			problemResponse(428, "precondition-required", "If-Match is required"),
		),
	);

	// Act
	await save();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"The editor does not know which version it opened. Reload the page, and make the edit again.",
	);
});

test("a save refused for a reason the editor does not know says the save failed", async () => {
	// Arrange
	await openStoredEdited(
		http.put("*/projects/:project/workflows/:name", () =>
			HttpResponse.json({}, { status: 503 }),
		),
	);

	// Act
	await save();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"The workflow could not be saved.",
	);
});

test("a first save keeps the draft of a workflow the modeller named new", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/workflows", () =>
			HttpResponse.json(storedWorkflow("new", "v1", { ...FORM, name: "new" }), {
				status: 201,
			}),
		),
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getCheckWorkflowMockHandler({ code: "# new.py\n", refusal: null }),
	);
	localStorage.removeItem(draftKey("Demo", "new"));
	await renderWithRouter({ initialLocation: "/projects/Demo/workflows/new" });
	await nameTheWorkflow("new");

	// Act
	await save();

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(localStorage.getItem(draftKey("Demo", "new")) ?? "{}"),
		).toMatchObject({ baseVersionId: "v1" }),
	);
});

const MOVED_NAME = "raise-gas-fast";
const MOVED_FORM = { ...FORM, name: MOVED_NAME };

async function renameTheWorkflow(name: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: /^Edit name/ }),
	);
	const input = screen.getByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, name);
	await userEvent.keyboard("{Enter}");
}

test("a save under a new name moves the editor to the new workflow", async () => {
	// Arrange
	const { router } = await openStored(
		getSaveWorkflowMockHandler(storedWorkflow(MOVED_NAME, "v8", MOVED_FORM)),
	);
	await renameTheWorkflow(MOVED_NAME);

	// Act
	await save();

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			`/projects/Demo/workflows/${MOVED_NAME}`,
		),
	);
});

test("a save under a new name leaves the new name holding the version", async () => {
	// Arrange
	await openStored(
		getSaveWorkflowMockHandler(storedWorkflow(MOVED_NAME, "v8", MOVED_FORM)),
	);
	await renameTheWorkflow(MOVED_NAME);

	// Act
	await save();

	// Assert
	await waitFor(() =>
		expect(
			JSON.parse(localStorage.getItem(draftKey("Demo", MOVED_NAME)) ?? "{}"),
		).toMatchObject({ baseVersionId: "v8" }),
	);
	expect(localStorage.getItem(draftKey("Demo", "raise-gas"))).toBeNull();
});

test("a save onto a name the project holds tells the modeller to pick another", async () => {
	// Arrange
	await openStored(
		http.put("*/projects/:project/workflows/:name", () =>
			problemResponse(
				409,
				"workflow-exists",
				`workflow '${MOVED_NAME}' exists`,
			),
		),
	);
	await renameTheWorkflow(MOVED_NAME);

	// Act
	await save();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"This project already stores a workflow of that name. Give it another name.",
	);
});

test("a save under a new name marks the project's workflow listing stale", async () => {
	// Arrange
	const { queryClient } = await openStored(
		getSaveWorkflowMockHandler(storedWorkflow(MOVED_NAME, "v8", MOVED_FORM)),
	);
	const listing = storedWorkflowListQueryOptions("Demo").queryKey;
	queryClient.setQueryData(listing, { items: [] });
	await renameTheWorkflow(MOVED_NAME);

	// Act
	await save();

	// Assert
	await waitFor(() =>
		expect(queryClient.getQueryState(listing)?.isInvalidated).toBe(true),
	);
});

test("the stop-after list holds the saved steps and no step inside a loop", async () => {
	// Arrange
	const loop: WorkflowNode = {
		kind: "loop_until",
		id: "raise-loop",
		max_passes: 10,
		on_limit: "stop",
		body: [{ kind: "step", id: "solve", step: "workflow.solve" }],
	};
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", "v7", {
				name: "raise-gas",
				variables: [],
				steps: [{ kind: "step", id: "load", step: "workflow.solve" }, loop],
			}),
		),
		getGetProjectMockHandler(project("Demo")),
		getListWorkflowStepsMockHandler(workflowStepPage([SOLVE])),
		getCheckWorkflowMockHandler({ code: "# raise_gas.py\n", refusal: null }),
	);
	localStorage.removeItem(draftKey("Demo", "raise-gas"));
	await renderWithRouter({ initialLocation: EDITOR });

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));

	// Assert
	const dialog = await screen.findByRole("dialog");
	expect(
		within(within(dialog).getByRole("combobox", { name: "Stop after" }))
			.getAllByRole("option")
			.map((option) => option.textContent),
	).toEqual(["The whole workflow", "load", "raise-loop"]);
});

test("the stop-after list leaves out a step the draft holds and the save does not", async () => {
	// Arrange
	await openStored();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a loop" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Run" }));

	// Assert
	const dialog = await screen.findByRole("dialog");
	expect(
		within(within(dialog).getByRole("combobox", { name: "Stop after" }))
			.getAllByRole("option")
			.map((option) => option.textContent),
	).toEqual(["The whole workflow", "solve"]);
});

test("the versions of a stored workflow are listed, and one restores", async () => {
	// Arrange
	let restored: string | null = null;
	await openStored(
		getListWorkflowVersionsMockHandler({
			items: [
				storedWorkflowVersion("v6", 1, "first"),
				storedWorkflowVersion("v7", 2, "second"),
			],
		}),
		getRestoreWorkflowVersionMockHandler(async ({ params }) => {
			restored = String(params.versionId);
			return storedWorkflow("raise-gas", "v8", FORM);
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Versions" }),
	);
	const dialog = await screen.findByRole("dialog");

	// Act
	await within(dialog).findByText("2. second");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Restore" }),
	);

	// Assert
	await waitFor(() => expect(restored).toBe("v6"));
});

test("a refused run names the value it refused, beside that value", async () => {
	// Arrange
	await openStored(
		http.post("*/projects/:project/workflows/:name/runs", () =>
			HttpResponse.json(
				{
					type: "/problems/invalid-run-values",
					title: "Invalid run values",
					status: 422,
					detail: "the run values hold 1 problem",
					errors: [
						{
							location: "body.values.head_room",
							message: "head_room takes a number, not 'lots'",
						},
					],
				},
				{ status: 422 },
			),
		),
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", "v7", {
				...FORM,
				variables: [{ name: "head_room", type: "float" }],
			}),
		),
	);
	await userEvent.click(await screen.findByRole("button", { name: "Run" }));
	const dialog = await screen.findByRole("dialog");
	await userEvent.type(within(dialog).getByLabelText("head_room"), "lots");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));

	// Assert
	expect(
		await within(dialog).findByText("head_room takes a number, not 'lots'"),
	).toBeVisible();
});
