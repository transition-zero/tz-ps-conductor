import type { WorkflowCheck } from "@tz-ps-conductor/sdk/generated/model/workflowCheck";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { RAISE_GAS, RAISE_GAS_CODE, storedWorkflow } from "@/test/workflows";

const PASSED: WorkflowCheck = {
	code: RAISE_GAS_CODE,
	refusal: null,
	functions: [],
};

const REFUSED: WorkflowCheck = {
	code: null,
	functions: null,
	refusal: {
		message: "Amount needs a number.",
		step_id: "raise",
		parameter: "p_nom",
		location: "body.workflow.steps.1.body.2.keywords.p_nom",
	},
};

let checks = 0;

const serveChecks = (...answers: (WorkflowCheck | "fail")[]) =>
	server.use(
		getCheckWorkflowMockHandler(() => {
			const answer = answers[Math.min(checks, answers.length - 1)];
			checks += 1;
			if (answer === "fail" || answer === undefined)
				throw HttpResponse.json({ detail: "down" }, { status: 500 });
			return answer;
		}),
	);

const openDraft = async (form: WorkflowForm = RAISE_GAS) => {
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", form);
	return renderWithRouter({
		initialLocation: "/projects/Demo/workflows/raise-gas?draft=true",
	});
};

const editDraft = (change: (form: WorkflowForm) => WorkflowForm) =>
	act(() =>
		useWorkflowDrafts.getState().edit("Demo", "raise-gas", "draft", change),
	);

const setGasPrice = (price: number) => (form: WorkflowForm) => ({
	...form,
	variables: form.variables.map((variable) =>
		variable.name === "gas_price" ? { ...variable, default: price } : variable,
	),
});

beforeEach(() => {
	checks = 0;
});

afterEach(() => {
	vi.useRealTimers();
});

test("says No problems when the check passes", async () => {
	// Arrange
	serveChecks(PASSED);

	// Act
	await openDraft();

	// Assert
	expect(await screen.findByText("No problems")).toBeVisible();
});

test("counts the check's refusal and lists it", async () => {
	// Arrange
	serveChecks(REFUSED);
	await openDraft();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "1 problem" }),
	);

	// Assert
	const list = await screen.findByRole("dialog", { name: "Problems" });
	expect(within(list).getByText("Amount needs a number.")).toBeVisible();
});

test("lists a refusal with no place under the pill", async () => {
	// Arrange
	serveChecks({
		code: null,
		functions: null,
		refusal: {
			message: "Two inputs are named gas_price. Rename one.",
			step_id: null,
			parameter: null,
			location: "body.workflow.variables.1.name",
		},
	});
	await openDraft();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "1 problem" }),
	);

	// Assert
	const list = await screen.findByRole("dialog", { name: "Problems" });
	expect(
		within(list).getByText("Two inputs are named gas_price. Rename one."),
	).toBeVisible();
	expect(
		within(list).queryByRole("button", { name: "Show the step" }),
	).toBeNull();
});

test("counts a Save step that saves to no network", async () => {
	// Arrange
	serveChecks(PASSED);
	await openDraft({
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, -1),
			{ kind: "step", id: "save", step: "workflow.save" },
		],
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "1 problem" }),
	);

	// Assert
	expect(
		within(await screen.findByRole("dialog", { name: "Problems" })).getByText(
			"Choose the network this step saves to.",
		),
	).toBeVisible();
	expect(screen.getByRole("button", { name: /Save version/ })).toBeEnabled();
});

test("checks again after an edit, and shows Checking meanwhile", async () => {
	// Arrange
	serveChecks(REFUSED, PASSED);
	await openDraft();
	await screen.findByRole("button", { name: "1 problem" });
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	editDraft(setGasPrice(50));

	// Assert
	expect(screen.getByText("Checking…")).toBeVisible();
	expect(screen.queryByRole("button", { name: "1 problem" })).toBeNull();
	await act(async () => {
		vi.advanceTimersByTime(449);
	});
	expect(checks).toBe(1);
	expect(screen.getByText("Checking…")).toBeVisible();
	await act(async () => {
		vi.advanceTimersByTime(1);
	});
	vi.useRealTimers();
	expect(await screen.findByText("No problems")).toBeVisible();
	expect(checks).toBe(2);
});

test("says when the check could not be made, and tries again", async () => {
	// Arrange
	serveChecks("fail", PASSED);
	await openDraft();
	expect(
		await screen.findByText("Could not check the workflow."),
	).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await screen.findByText("No problems")).toBeVisible();
});

test("keeps the known problems listed when the check could not be made", async () => {
	// Arrange
	serveChecks("fail");
	await openDraft({
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, -1),
			{ kind: "step", id: "save", step: "workflow.save" },
		],
	});
	expect(
		await screen.findByText("Could not check the workflow."),
	).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "1 problem" }));

	// Assert
	expect(
		within(await screen.findByRole("dialog", { name: "Problems" })).getByText(
			"Choose the network this step saves to.",
		),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("shows no pill for a workflow the server cannot read", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", null, 1, {
				unreadable_reason: "No step package tz-extra is installed.",
			}),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/raise-gas",
	});

	// Assert
	expect(
		await screen.findByText("This workflow cannot be shown as steps."),
	).toBeVisible();
	expect(screen.queryByText("No problems")).toBeNull();
	expect(screen.queryByText("Checking…")).toBeNull();
});
