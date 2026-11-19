import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { expect, test, vi } from "vitest";
import { workflowStepDescription, workflowStepPage } from "#/test/fixtures";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { StepPalette } from "./step-palette";

function answerSteps(...steps: ReturnType<typeof workflowStepDescription>[]) {
	server.use(getListWorkflowStepsMockHandler(workflowStepPage(steps)));
}

function renderPalette(onAdd = vi.fn()) {
	renderWithQuery(<StepPalette onAdd={onAdd} />);
	return onAdd;
}

function groupNamed(name: string) {
	return screen.getByRole("group", { name });
}

test("the palette shows the steps the server lists, by group", async () => {
	// Arrange
	answerSteps(
		workflowStepDescription("workflow.solve", {
			label: "Solve",
			group: "Model",
		}),
		workflowStepDescription("workflow.save", {
			label: "Save",
			group: "Persistence",
		}),
	);

	// Act
	renderPalette();

	// Assert
	expect(
		within(await screen.findByRole("group", { name: "Model" })).getByRole(
			"button",
			{ name: "Solve" },
		),
	).toBeVisible();
	expect(
		within(groupNamed("Persistence")).getByRole("button", { name: "Save" }),
	).toBeVisible();
});

test("the palette holds no list of its own, so a step of another package shows", async () => {
	// Arrange
	answerSteps(
		workflowStepDescription("costs.add_one", {
			label: "Add one",
			group: "Costs",
			package: "my-cost-steps",
		}),
	);

	// Act
	renderPalette();

	// Assert
	expect(
		within(await screen.findByRole("group", { name: "Costs" })).getByRole(
			"button",
			{ name: "Add one" },
		),
	).toBeVisible();
	expect(
		screen.queryByRole("button", { name: "Solve" }),
	).not.toBeInTheDocument();
});

test("a step with no label shows its name, and a step with no group is in Other", async () => {
	// Arrange
	answerSteps(workflowStepDescription("costs.add_one"));

	// Act
	renderPalette();

	// Assert
	expect(
		within(await screen.findByRole("group", { name: "Other" })).getByRole(
			"button",
			{ name: "costs.add_one" },
		),
	).toBeVisible();
});

test("a step's description shows while the pointer is on it", async () => {
	// Arrange
	answerSteps(
		workflowStepDescription("workflow.solve", {
			label: "Solve",
			group: "Model",
			description: "Solves the network.",
		}),
	);
	renderPalette();

	// Act
	await userEvent.hover(await screen.findByRole("button", { name: "Solve" }));

	// Assert
	expect(await screen.findByText("Solves the network.")).toBeVisible();
});

test("a step the editor cannot build is left out of the steps a modeller can add", async () => {
	// Arrange
	answerSteps(
		workflowStepDescription("workflow.solve", {
			label: "Solve",
			group: "Model",
		}),
		workflowStepDescription("odd.shift", {
			label: "Shift",
			group: "Other",
			is_editable: false,
		}),
	);

	// Act
	renderPalette();

	// Assert
	await screen.findByRole("button", { name: "Solve" });
	expect(screen.queryByRole("button", { name: /Shift/ })).toBeNull();
	expect(screen.getByText("1 step this editor cannot add")).toBeVisible();
});

test("picking a step reports it", async () => {
	// Arrange
	const solve = workflowStepDescription("workflow.solve", {
		label: "Solve",
		group: "Model",
	});
	answerSteps(solve);
	const onAdd = renderPalette();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Solve" }));

	// Assert
	await waitFor(() => expect(onAdd).toHaveBeenCalledWith(solve));
});

test("the steps the editor cannot build open, and give their reason once", async () => {
	// Arrange
	answerSteps(
		workflowStepDescription("odd.shift", {
			label: "Shift",
			group: "Other",
			is_editable: false,
		}),
		workflowStepDescription("odd.bend", {
			label: "Bend",
			group: "Other",
			is_editable: false,
		}),
	);
	renderPalette();

	// Act
	await userEvent.click(
		await screen.findByText("2 steps this editor cannot add"),
	);

	// Assert
	expect(screen.getAllByText(/cannot build a control/)).toHaveLength(1);
	expect(screen.getByText("Shift")).toBeVisible();
	expect(screen.getByText("Bend")).toBeVisible();
});
