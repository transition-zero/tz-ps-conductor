import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { expect, test } from "vitest";
import { findNode } from "@/features/workflows/form";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";
import {
	GENERATOR_HANDLERS,
	RAISE_GAS,
	storedWorkflow,
} from "@/test/workflows";

const serve = (steps: WorkflowForm["steps"]) =>
	server.use(
		...GENERATOR_HANDLERS,
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", { ...RAISE_GAS, steps }),
		),
	);

const open = () =>
	renderWithRouter({ initialLocation: "/projects/Demo/workflows/raise-gas" });

const load = {
	kind: "step",
	id: "load",
	step: "workflow.load",
	input: { $var: "base" },
} as const;

const calculate = {
	kind: "step",
	id: "calculate",
	step: "workflow.calculate",
	keywords: { expression: "1" },
} as const;

const change = {
	kind: "step",
	id: "change",
	step: "workflow.change",
	keywords: { component_type: "Generator", name: "gas" },
} as const;

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

test("says when a step reads by position a value it does not take", async () => {
	// Arrange
	serve([load, calculate, change]);

	// Act
	await open();

	// Assert
	const pill = await screen.findByRole("treeitem", {
		name: "Change step change",
	});
	expect(
		within(pill).getByRole("button", {
			name: "Change reads a number, and takes a network; choose what it reads",
		}),
	).toHaveTextContent("reads a number");
});

test("chooses what the step reads from the chip", async () => {
	// Arrange
	serve([load, calculate, change]);
	await open();
	const pill = await screen.findByRole("treeitem", {
		name: "Change step change",
	});

	// Act
	await userEvent.click(
		within(pill).getByRole("button", { name: /^Change reads a number/ }),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^load/ }));

	// Assert
	const form = draftForm();
	expect(form && findNode(form, "change")).toMatchObject({
		input: { $output: "load" },
	});
	expect(
		within(pill).queryByRole("button", { name: /^Change reads/ }),
	).toBeNull();
});

test("says nothing when what flows in is unknown, or fits", async () => {
	// Arrange
	serve([change, load, { ...change, id: "change-2" }]);

	// Act
	await open();

	// Assert
	await screen.findByRole("treeitem", { name: "Change step change-2" });
	expect(screen.queryByRole("button", { name: /reads a/ })).toBeNull();
});
