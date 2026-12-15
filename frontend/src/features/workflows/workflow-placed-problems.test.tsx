import type { PlacedError } from "@tz-ps-conductor/sdk/generated/model/placedError";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getCheckWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { expect, onTestFinished, test, vi } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";
import {
	BOUNDED_STEP,
	DEMO_NETWORKS,
	EXTRA_STEPS,
	pressOpen,
	RAISE_GAS,
	RAISE_GAS_CODE,
	TOP_UP_GAS,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const refuse = (refusal: PlacedError) =>
	server.use(
		getCheckWorkflowMockHandler({ code: null, refusal, functions: null }),
	);

const AMOUNT: PlacedError = {
	message: "Amount needs a number.",
	step_id: "raise",
	parameter: "p_nom",
	location: "body.workflow.steps.1.body.2.keywords.p_nom",
};

const WITH_COST: WorkflowForm = {
	...RAISE_GAS,
	steps: [
		...RAISE_GAS.steps,
		{
			kind: "step",
			id: "cost",
			step: "workflow.calculate",
			keywords: { expression: "sum(Generatr.p)" },
		},
	],
};

const openDraft = async (form: WorkflowForm = RAISE_GAS, search = "") => {
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", form);
	return renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas?draft=true${search}`,
	});
};

const pill = (name: string) => screen.findByRole("treeitem", { name });

const openPillList = async () => {
	await userEvent.click(
		await screen.findByRole("button", { name: "1 problem" }),
	);
	return screen.findByRole("dialog", { name: "Problems" });
};

test("marks the refused step and the chip of its parameter", async () => {
	// Arrange
	refuse(AMOUNT);

	// Act
	await openDraft();

	// Assert
	const change = await pill("Change step raise");
	await expect.poll(() => change.getAttribute("aria-invalid")).toBe("true");
	expect(screen.getByText("Amount needs a number.")).toBeVisible();
	const amount = within(change).getByRole("button", {
		name: "Amount of p_nom",
	});
	expect(amount).toHaveAttribute("aria-invalid", "true");
	expect(amount).toHaveAccessibleDescription("Amount needs a number.");
	expect(
		within(await pill("Load step load")).queryByText("Amount needs a number."),
	).toBeNull();

	// Act
	await userEvent.click(amount);

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "Amount of p_nom" }),
	).toHaveAccessibleDescription("Amount needs a number.");
});

test("keeps a refused step's message inside its tree item", async () => {
	// Arrange
	refuse(AMOUNT);

	// Act
	await openDraft();

	// Assert
	const change = await pill("Change step raise");
	expect(
		await within(change).findByText("Amount needs a number."),
	).toBeVisible();
	expect(change).toHaveAccessibleDescription(
		"Amount needs a number. Drag with the pointer to move this step. Its menu moves it from the keyboard.",
	);
});

test("describes a refused frame with its message and how to move it", async () => {
	// Arrange
	refuse({
		message: "The loop gives no network.",
		step_id: "raise-loop",
		parameter: null,
		location: "body.workflow.steps.1",
	});

	// Act
	await openDraft();

	// Assert
	await screen.findByText("The loop gives no network.");
	expect(await pill("Loop until raise-loop")).toHaveAccessibleDescription(
		"The loop gives no network. Drag with the pointer to move this step. Its menu moves it from the keyboard.",
	);
});

test("underlines the refused span of an expression", async () => {
	// Arrange
	refuse({
		message: "Refused on PyPSA at position 4: no component Generatr.",
		step_id: "cost",
		parameter: "expression",
		location: "body.workflow.steps.3.keywords.expression",
	});

	// Act
	await openDraft(WITH_COST);

	// Assert
	const chip = within(await pill("Calculate step cost")).getByRole("button", {
		name: "Expression",
	});
	await expect
		.poll(() => chip.querySelector("[data-severity=error]")?.textContent)
		.toBe("Generatr");
	expect(chip).toHaveAttribute("aria-invalid", "true");
});

test("marks the whole expression when the refusal gives no position", async () => {
	// Arrange
	refuse({
		message: "This expression gives no number.",
		step_id: "cost",
		parameter: "expression",
		location: "body.workflow.steps.3.keywords.expression",
	});

	// Act
	await openDraft(WITH_COST);

	// Assert
	const chip = within(await pill("Calculate step cost")).getByRole("button", {
		name: "Expression",
	});
	await expect.poll(() => chip.getAttribute("aria-invalid")).toBe("true");
	expect(chip.querySelector("[data-severity]")).toBeNull();
	expect(chip).toHaveClass("border-destructive");
});

test("marks a loop that a refusal names", async () => {
	// Arrange
	refuse({
		message: "A loop needs a test that finishes it.",
		step_id: "raise-loop",
		parameter: null,
		location: "body.workflow.steps.1",
	});

	// Act
	await openDraft();

	// Assert
	const loop = await pill("Loop until raise-loop");
	await expect.poll(() => loop.getAttribute("aria-invalid")).toBe("true");
	expect(
		within(loop).getByText("A loop needs a test that finishes it."),
	).toBeVisible();
	expect(
		within(await pill("Change step raise")).queryByText(
			"A loop needs a test that finishes it.",
		),
	).toBeNull();
});

test("marks the refused field in the Step tab", async () => {
	// Arrange
	refuse(AMOUNT);

	// Act
	await openDraft(RAISE_GAS, "&tab=step&step=raise");

	// Assert
	const change = await screen.findByRole("group", {
		name: "The change of p_nom",
	});
	expect(
		await within(change).findByText("Amount needs a number."),
	).toBeVisible();
});

test("describes a refused field of the Step tab with its message", async () => {
	// Arrange
	refuse({
		message: "Choose what happens when it cannot be solved.",
		step_id: "solve",
		parameter: "on_infeasible",
		location: "body.workflow.steps.1.body.0.keywords.on_infeasible",
	});

	// Act
	await openDraft(RAISE_GAS, "&tab=step&step=solve");

	// Assert
	const choice = await within(await screen.findByRole("tabpanel")).findByRole(
		"combobox",
		{ name: "On infeasible" },
	);
	await expect.poll(() => choice.getAttribute("aria-invalid")).toBe("true");
	expect(choice).toHaveAccessibleDescription(
		"Choose what happens when it cannot be solved.",
	);
});

test("describes a refused network field of the Step tab with its message", async () => {
	// Arrange
	refuse({
		message: "No network named base.",
		step_id: "load",
		parameter: "version",
		location: "body.workflow.steps.0.input",
	});
	const loadsBase: WorkflowForm = {
		...RAISE_GAS,
		steps: RAISE_GAS.steps.map((step) =>
			step.kind === "step" && step.id === "load"
				? { ...step, input: { project: "Demo", name: "base" } }
				: step,
		),
	};

	// Act
	await openDraft(loadsBase, "&tab=step&step=load");

	// Assert
	const version = await within(await screen.findByRole("tabpanel")).findByRole(
		"button",
		{ name: "Version" },
	);
	await expect.poll(() => version.getAttribute("aria-invalid")).toBe("true");
	expect(version).toHaveAccessibleDescription("No network named base.");
});

test("describes a refused network field that reads a value with its message", async () => {
	// Arrange
	refuse({
		message: "The pass's input is not a network.",
		step_id: "raise",
		parameter: "net",
		location: "body.workflow.steps.1.body.2.input",
	});

	// Act
	await openDraft(RAISE_GAS, "&tab=step&step=raise");

	// Assert
	const net = await within(await screen.findByRole("tabpanel")).findByRole(
		"button",
		{ name: /^Net:/ },
	);
	await expect.poll(() => net.getAttribute("aria-invalid")).toBe("true");
	expect(net).toHaveAccessibleDescription("The pass's input is not a network.");
});

test("describes a refused reference on the canvas with its message", async () => {
	// Arrange
	refuse({
		message: "The pass's input is not a network.",
		step_id: "raise",
		parameter: "net",
		location: "body.workflow.steps.1.body.2.input",
	});

	// Act
	await openDraft();

	// Assert
	const net = await within(await pill("Change step raise")).findByRole(
		"button",
		{ name: /^Net:/ },
	);
	await expect.poll(() => net.getAttribute("aria-invalid")).toBe("true");
	expect(net).toHaveAccessibleDescription("The pass's input is not a network.");
});

test("describes a refused choice on the canvas with its message", async () => {
	// Arrange
	refuse({
		message: "Choose what happens when it cannot be solved.",
		step_id: "solve",
		parameter: "on_infeasible",
		location: "body.workflow.steps.1.body.0.keywords.on_infeasible",
	});

	// Act
	await openDraft();

	// Assert
	const choice = await within(await pill("Solve step solve")).findByRole(
		"combobox",
	);
	await expect.poll(() => choice.getAttribute("aria-invalid")).toBe("true");
	expect(choice).toHaveAccessibleDescription(
		"Choose what happens when it cannot be solved.",
	);
});

test("describes a refused bound's amount in the Step tab with its message", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, BOUNDED_STEP],
		}),
	);
	refuse({
		message: "A bound needs a number.",
		step_id: "bounded",
		parameter: "bound",
		location: "body.workflow.steps.1.keywords.bound",
	});
	const bounded: WorkflowForm = {
		...RAISE_GAS,
		steps: [
			...RAISE_GAS.steps.slice(0, 1),
			{
				kind: "step",
				id: "bounded",
				step: "extra.bounded",
				keywords: { bound: { $add: 5 } },
			},
		],
	};

	// Act
	await openDraft(bounded, "&tab=step&step=bounded");

	// Assert
	const amount = await within(await screen.findByRole("tabpanel")).findByRole(
		"button",
		{ name: /^Amount of bound/ },
	);
	await expect.poll(() => amount.getAttribute("aria-invalid")).toBe("true");
	expect(amount).toHaveAccessibleDescription("A bound needs a number.");
});

test.each([
	{ parameter: "options", controls: ["Options, name 1", "Options, value 1"] },
	{ parameter: "years", controls: ["Add to Years"] },
	{ parameter: "bounds", controls: ["Bounds, low", "Bounds, high"] },
])(
	"describes each control of a refused $parameter in the Step tab with its message",
	async ({ parameter, controls }) => {
		// Arrange
		server.use(
			getListWorkflowStepsMockHandler({
				items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
			}),
		);
		refuse({
			message: "Tune refuses this.",
			step_id: "tune",
			parameter,
			location: `body.workflow.steps.1.keywords.${parameter}`,
		});
		const tuned: WorkflowForm = {
			...RAISE_GAS,
			steps: [
				...RAISE_GAS.steps.slice(0, 1),
				{
					kind: "step",
					id: "tune",
					step: "extra.tune",
					keywords: { options: { threads: 4 }, bounds: { low: 1 } },
				},
			],
		};

		// Act
		await openDraft(tuned, "&tab=step&step=tune");

		// Assert
		const panel = await screen.findByRole("tabpanel");
		for (const name of controls) {
			const control = await within(panel).findByLabelText(name);
			await expect
				.poll(() => control.getAttribute("aria-invalid"))
				.toBe("true");
			expect(control).toHaveAccessibleDescription("Tune refuses this.");
		}
	},
);

test("places a loop's refusal on the field that shows its parameter", async () => {
	// Arrange
	refuse({
		message: "A loop needs at least one pass.",
		step_id: "raise-loop",
		parameter: "max_passes",
		location: "body.workflow.steps.1",
	});

	// Act
	await openDraft(RAISE_GAS, "&tab=step&step=raise-loop");

	// Assert
	const most = await screen.findByLabelText("At most");
	await expect.poll(() => most.getAttribute("aria-describedby")).not.toBeNull();
	expect(most).toHaveAccessibleDescription("A loop needs at least one pass.");
	expect(
		within(screen.getByRole("tabpanel")).getAllByText(
			"A loop needs at least one pass.",
		),
	).toHaveLength(1);
});

test("shows the step a refusal names from the pill, and scrolls to it", async () => {
	// Arrange
	refuse(AMOUNT);
	const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
	onTestFinished(() => scroll.mockRestore());
	const { router } = await openDraft();
	const list = await openPillList();

	// Act
	await userEvent.click(
		within(list).getByRole("button", { name: "Show the step" }),
	);

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.toHaveProperty("step", "raise");
	await expect
		.poll(() =>
			scroll.mock.contexts.map((element) =>
				(element as Element).getAttribute("data-workflow-node"),
			),
		)
		.toContain("raise");
});

test("scrolls to the step a refusal names though it is already selected", async () => {
	// Arrange
	refuse(AMOUNT);
	const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
	onTestFinished(() => scroll.mockRestore());
	await openDraft(RAISE_GAS, "&step=raise");
	const list = await openPillList();
	scroll.mockClear();

	// Act
	await userEvent.click(
		within(list).getByRole("button", { name: "Show the step" }),
	);

	// Assert
	await expect
		.poll(() =>
			scroll.mock.contexts.map((element) =>
				(element as Element).getAttribute("data-workflow-node"),
			),
		)
		.toContain("raise");
});

test("unfolds the frame around the step a refusal names", async () => {
	// Arrange
	refuse(AMOUNT);
	await openDraft(RAISE_GAS, "&step=raise");
	await pill("Change step raise");
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);
	const list = await openPillList();

	// Act
	await userEvent.click(
		within(list).getByRole("button", { name: "Show the step" }),
	);

	// Assert
	expect(await pill("Change step raise")).toBeVisible();
});

test("shows the step from the Code tab when the refusal names only a location", async () => {
	// Arrange
	refuse({ ...AMOUNT, step_id: null });
	const { router } = await openDraft(RAISE_GAS, "&tab=code");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Show the step" }),
	);

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.toHaveProperty("step", "raise");
});

test("lists a refusal whose step is gone under the pill", async () => {
	// Arrange
	refuse({ ...AMOUNT, step_id: "gone" });
	await openDraft();

	// Act
	const list = await openPillList();

	// Assert
	expect(within(list).getByText("Amount needs a number.")).toBeVisible();
	expect(
		within(list).queryByRole("button", { name: "Show the step" }),
	).toBeNull();
	expect(
		document.querySelector("[aria-invalid=true][role=treeitem]"),
	).toBeNull();
});

test("marks a Save step that saves to no network", async () => {
	// Arrange
	server.use(
		getCheckWorkflowMockHandler({
			code: RAISE_GAS_CODE,
			refusal: null,
			functions: [],
		}),
		getListNetworksMockHandler({ items: DEMO_NETWORKS }),
	);
	await openDraft();
	const save = await pill("Save step save");

	// Act
	await pressOpen(within(save).getByRole("combobox", { name: "Save as" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "as new network" }),
	);

	// Assert
	expect(
		await screen.findByText("Choose the network this step saves to."),
	).toBeVisible();
	expect(
		within(save).getByRole("button", { name: "As new network" }),
	).toHaveAttribute("aria-invalid", "true");
});

test("selects the function a refusal names from the pill", async () => {
	// Arrange
	refuse({
		message: "add-gas gives what it does not hold.",
		step_id: null,
		parameter: null,
		location: "body.workflow.functions.0.result",
	});
	const { router } = await openDraft({ ...TOP_UP_GAS, name: "raise-gas" });
	const list = await openPillList();

	// Act
	await userEvent.click(
		within(list).getByRole("button", { name: "Show the function" }),
	);

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.toHaveProperty("function", "add-gas");
});

test("describes a refused expression of the Step tab with its message, under its label", async () => {
	// Arrange
	refuse({
		message: "This expression gives no number.",
		step_id: "cost",
		parameter: "expression",
		location: "body.workflow.steps.3.keywords.expression",
	});

	// Act
	await openDraft(WITH_COST, "&tab=step&step=cost");

	// Assert
	const panel = within(await screen.findByRole("tabpanel"));
	const expression = await panel.findByRole("textbox", { name: "Expression" });
	expect(panel.getAllByText("Expression")).toHaveLength(1);
	await expect.poll(() => expression.getAttribute("aria-invalid")).toBe("true");
	expect(expression).toHaveAccessibleDescription(
		expect.stringContaining("This expression gives no number."),
	);
});

test.each([
	{
		parameter: "title",
		step: "save",
		role: "textbox",
		name: "Title",
		form: RAISE_GAS,
		steps: WORKFLOW_STEPS,
		location: "body.workflow.steps.1.body.3.keywords.title",
	},
	{
		parameter: "limit",
		step: "cap",
		role: "textbox",
		name: "Limit",
		form: {
			...RAISE_GAS,
			steps: [
				...RAISE_GAS.steps.slice(0, 1),
				{ kind: "step", id: "cap", step: "extra.capped" },
			],
		} satisfies WorkflowForm,
		steps: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		location: "body.workflow.steps.1.keywords.limit",
	},
])(
	"describes a refused $parameter of the Step tab with its message",
	async ({ parameter, step, role, name, form, steps, location }) => {
		// Arrange
		server.use(getListWorkflowStepsMockHandler({ items: steps }));
		refuse({
			message: "Refused for a test.",
			step_id: step,
			parameter,
			location,
		});

		// Act
		await openDraft(form, `&tab=step&step=${step}`);

		// Assert
		const control = await within(
			await screen.findByRole("tabpanel"),
		).findByRole(role, { name });
		await expect.poll(() => control.getAttribute("aria-invalid")).toBe("true");
		expect(control).toHaveAccessibleDescription("Refused for a test.");
	},
);
