import { getGetProjectMockHandler } from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-composer/sdk/generated/workflows/workflows.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	project,
	storedWorkflow,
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
import { draftKey } from "./workflow-draft-store";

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

const FORM = {
	name: "raise-gas",
	variables: [],
	steps: [{ kind: "step" as const, id: "solve", step: "workflow.solve" }],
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

test("a stored workflow opens as its graph", async () => {
	// Arrange and act
	await openStored();

	// Assert
	expect(
		await screen.findByRole("group", { name: /Solve \(solve\)/ }),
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

test("the code view shows the code the check answered", async () => {
	// Arrange and act
	await openStored(
		getCheckWorkflowMockHandler({
			code: "# raise_gas.py\n\ndef raise_gas():\n    pass\n",
			refusal: null,
		}),
	);

	// Assert
	expect(await screen.findByText(/def raise_gas/)).toBeVisible();
});

test("a save sends the version the editor opened", async () => {
	// Arrange
	let sent: string | null = null;
	await openStored(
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
	await openStored(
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
	await waitFor(() => expect(sent).toEqual({ values: {}, up_to: null }));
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
