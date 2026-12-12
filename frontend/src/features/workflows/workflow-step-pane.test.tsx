import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { renderWithRouter, screen, within } from "@/test/render";
import { server } from "@/test/server";
import { EMPTY_WORKFLOW, RAISE_GAS, storedWorkflow } from "@/test/workflows";

const open = (step: string) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas?tab=step&step=${step}`,
	});

const pane = async () => within(await screen.findByRole("tabpanel"));

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS)));
});

test("shows the selected step's name, id, package step and description", async () => {
	// Act
	await open("raise");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("heading", { name: /^Change\s*raise$/ }),
	).toBeVisible();
	expect(step.getByText("workflow.change")).toBeVisible();
	expect(
		step.getByText(
			"Sets, adds to or multiplies one or more values of one component, but not a time series.",
		),
	).toBeVisible();
	expect(step.getByLabelText("Net · reads loop input")).toHaveValue(
		"loop input",
	);
	expect(step.getByLabelText("Component type")).toHaveValue("Generator");
	expect(step.getByLabelText("Name")).toHaveValue("gas");
	expect(step.getByLabelText("p_nom")).toHaveValue("add 20");
});

test("lists every parameter, including those the sentence leaves out", async () => {
	// Act
	await open("save");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("Net")).toHaveValue("");
	expect(step.getByLabelText("As new version of")).toHaveValue("base");
	expect(step.getByLabelText("As new network")).toHaveValue("");
	expect(step.getByLabelText("Title")).toHaveValue("");
	expect(step.getByLabelText("Title")).toHaveAttribute(
		"placeholder",
		"workflow save",
	);
});

test("offers no field to edit", async () => {
	// Act
	await open("solve");

	// Assert
	const step = await pane();
	await step.findByLabelText("On infeasible");
	for (const field of step.getAllByRole("textbox"))
		expect(field).toHaveAttribute("readonly");
	expect(step.queryByRole("button")).toBeNull();
});

test("shows a selected frame", async () => {
	// Act
	await open("raise-loop");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("heading", { name: /^Loop until\s*raise-loop$/ }),
	).toBeVisible();
	expect(step.getByLabelText("Finished when")).toHaveValue("solve.is_feasible");
	expect(step.getByLabelText("At most")).toHaveValue("10");
	expect(step.getByLabelText("At the limit")).toHaveValue("stop");
	expect(step.getByLabelText("Gives")).toHaveValue("solve.network");
});

test("selects nothing for a step the workflow lacks", async () => {
	// Act
	await open("gone");

	// Assert
	expect(await screen.findByText("Select a step.")).toBeVisible();
});

test("shows a step the catalog lacks by its name and id only", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{ kind: "step", id: "odd", step: "extra.odd", keywords: { size: 3 } },
				],
			}),
		),
	);

	// Act
	await open("odd");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("heading", { name: /^extra\.odd\s*odd$/ }),
	).toBeVisible();
	expect(step.queryByRole("textbox")).toBeNull();
});
