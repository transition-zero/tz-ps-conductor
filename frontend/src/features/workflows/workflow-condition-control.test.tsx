import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { findNode } from "@/features/workflows/form";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";
import {
	conditionNode,
	DEMO_NETWORKS,
	pressOpen,
	RAISE_GAS,
	storedWorkflow,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const feasible = { $output: "solve", attributes: ["is_feasible"] };

const cost = { $output: "cost" };

const load: WorkflowNode = {
	kind: "step",
	id: "load",
	step: "workflow.load",
	input: { $var: "base" },
};

const solve: WorkflowNode = {
	kind: "step",
	id: "solve",
	step: "workflow.solve",
	keywords: { on_infeasible: "continue" },
};

const withCondition = (condition: WorkflowValue | null): WorkflowForm => ({
	...RAISE_GAS,
	steps: [load, solve, conditionNode("check", condition, [])],
});

const raiseLoop = RAISE_GAS.steps[1] as WorkflowLoopUntilNode;

const [loopSolve, , loopRaise] = raiseLoop.body;

// A Calculate gives a number that is never null, which a test may order.
const loopCost: WorkflowNode = {
	kind: "step",
	id: "cost",
	step: "workflow.calculate",
	input: { $output: "solve", attributes: ["network"] },
	keywords: { expression: "sum(Generator.p_nom)" },
};

// raise-loop with a Calculate after its Solve, an If between its test and raise, and its
// test's condition as given.
const withLoopedCondition = (
	condition: WorkflowValue | null,
	test: WorkflowValue = feasible,
): WorkflowForm => ({
	...RAISE_GAS,
	steps: RAISE_GAS.steps.map((node) =>
		node.kind === "loop_until"
			? {
					...node,
					body: [
						loopSolve as WorkflowNode,
						loopCost,
						{
							kind: "finished_when",
							condition: test,
							value: { $output: "solve", attributes: ["network"] },
						},
						conditionNode("check", condition, []),
						loopRaise as WorkflowNode,
					],
				}
			: node,
	),
});

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));

const open = () =>
	renderWithRouter({ initialLocation: "/projects/Demo/workflows/raise-gas" });

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

const conditionOf = (id: string) => {
	const form = draftForm();
	return (form && (findNode(form, id) as WorkflowConditionNode))?.condition;
};

const loopTestOf = (form: WorkflowForm | undefined) =>
	(form && (findNode(form, "raise-loop") as WorkflowLoopUntilNode))?.body.find(
		(node) => node.kind === "finished_when",
	);

const frame = (name: string) => screen.findByRole("treeitem", { name });

beforeEach(() => {
	server.use(getListWorkflowStepsMockHandler({ items: WORKFLOW_STEPS }));
});

test("reads a test from an earlier step's yes-or-no output", async () => {
	// Arrange
	serve(withCondition(null));
	await open();
	const check = await frame("If check");

	// Act
	await userEvent.click(
		within(check).getByRole("button", {
			name: "Choose what condition of check reads",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^solve\.is_feasible/ }),
	);

	// Assert
	expect(
		await within(check).findByRole("button", {
			name: "Condition of check: solve.is_feasible",
		}),
	).toHaveClass("text-success");
	expect(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	).toHaveTextContent("is true");
	expect(conditionOf("check")).toEqual(feasible);
});

test("compares a number with a value", async () => {
	// Arrange
	serve(withCondition({ $var: "gas_price" }));
	await open();
	const check = await frame("If check");

	// Act
	await pressOpen(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: ">" }));
	await userEvent.click(
		await within(check).findByRole("button", {
			name: "What condition of check compares with",
		}),
	);
	await userEvent.type(
		await screen.findByRole("textbox", {
			name: "What condition of check compares with",
		}),
		"100{Enter}",
	);

	// Assert
	await expect
		.poll(() => conditionOf("check"))
		.toEqual({
			$compare: { left: { $var: "gas_price" }, operator: ">", right: 100 },
		});
});

test("offers only the orderings for a number", async () => {
	// Arrange
	serve(withCondition({ $var: "gas_price" }));
	await open();
	const check = await frame("If check");

	// Act
	await pressOpen(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	);

	// Assert
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		"<",
		"≤",
		">",
		"≥",
		"=",
		"≠",
	]);
});

test("offers only equality for a number that may be null", async () => {
	// Arrange
	serve(withCondition({ $output: "solve", attributes: ["objective"] }));
	await open();
	const check = await frame("If check");

	// Act
	await pressOpen(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	);

	// Assert
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual(["=", "≠"]);
});

test("turns a test around with not, and back", async () => {
	// Arrange
	serve(withCondition(feasible));
	await open();
	const check = await frame("If check");

	// Act
	await userEvent.click(
		within(check).getByRole("button", {
			name: "Turn condition of check around",
		}),
	);

	// Assert
	const not = within(check).getByRole("button", {
		name: "Turn condition of check around",
	});
	expect(not).toHaveAttribute("aria-pressed", "true");
	expect(not).toHaveClass("text-brand");
	expect(conditionOf("check")).toEqual({ $not: feasible });

	// Act
	await userEvent.click(not);

	// Assert
	expect(
		within(check).getByRole("button", {
			name: "Turn condition of check around",
		}),
	).not.toHaveAttribute("aria-pressed", "true");
	expect([undefined, feasible]).toContainEqual(conditionOf("check"));
});

test("joins two tests with and, then switches to or", async () => {
	// Arrange
	serve(withCondition(feasible));
	await open();
	const check = await frame("If check");

	// Act
	await userEvent.click(
		within(check).getByRole("button", {
			name: "Add a test to condition of check",
		}),
	);

	// Assert
	expect(conditionOf("check")).toEqual({ $all: [feasible, null] });

	// Act
	await pressOpen(
		await within(check).findByRole("combobox", {
			name: "Join the tests of condition of check",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: "or" }));

	// Assert
	expect(conditionOf("check")).toEqual({ $any: [feasible, null] });
	expect(
		within(check).getByRole("button", {
			name: "Add another test to condition of check",
		}),
	).toHaveTextContent("or");
});

test("moves focus to the new test's chooser when a test is added", async () => {
	// Arrange
	serve(withCondition(feasible));
	await open();
	const check = await frame("If check");

	// Act
	within(check)
		.getByRole("button", { name: "Add a test to condition of check" })
		.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await within(check).findByRole("button", {
			name: "Choose what test 2 of condition of check reads",
		}),
	).toHaveFocus();

	// Act
	within(check)
		.getByRole("button", { name: "Add another test to condition of check" })
		.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await within(check).findByRole("button", {
			name: "Choose what test 3 of condition of check reads",
		}),
	).toHaveFocus();
});

test("keeps focus on a joined test as it is edited", async () => {
	// Arrange
	serve(withCondition({ $all: [feasible, feasible] }));
	await open();
	const check = await frame("If check");
	const not = within(check).getByRole("button", {
		name: "Turn test 2 of condition of check around",
	});

	// Act
	not.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(conditionOf("check")).toEqual({
		$all: [feasible, { $not: feasible }],
	});
	expect(
		within(check).getByRole("button", {
			name: "Turn test 2 of condition of check around",
		}),
	).toHaveFocus();
});

test("removes a part of a join, leaving one plain test", async () => {
	// Arrange
	serve(withCondition({ $all: [feasible, { $var: "gas_price" }] }));
	await open();
	const check = await frame("If check");

	// Act
	await userEvent.click(
		within(check).getByRole("button", {
			name: "Remove test 2 of condition of check",
		}),
	);

	// Assert
	expect(conditionOf("check")).toEqual(feasible);
	expect(
		await within(check).findByRole("button", {
			name: "Condition of check: solve.is_feasible",
		}),
	).toBeVisible();
});

test("moves focus to a remaining test when a test is removed", async () => {
	// Arrange
	serve(withCondition({ $all: [feasible, { $var: "gas_price" }] }));
	await open();
	const check = await frame("If check");

	// Act
	within(check)
		.getByRole("button", { name: "Remove test 2 of condition of check" })
		.focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await within(check).findByRole("button", {
			name: "Condition of check: solve.is_feasible",
		}),
	).toHaveFocus();
});

test("offers the pass number only in a loop's test", async () => {
	// Arrange
	serve(withLoopedCondition(null));
	await open();
	const loop = await frame("Loop until raise-loop");

	// Act
	await userEvent.click(
		within(loop).getByRole("button", {
			name: "Choose what condition of check reads",
		}),
	);

	// Assert
	expect(
		within(await screen.findByRole("dialog")).queryByRole("option", {
			name: /The pass number/,
		}),
	).toBeNull();

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		within(loop).getByRole("button", {
			name: "Test of raise-loop: solve.is_feasible",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("option", { name: /The pass number/ }),
	).toBeVisible();
});

test("offers a pass before only in a loop's test", async () => {
	// Arrange
	const compared = {
		$compare: { left: cost, operator: "<", right: 5 },
	};
	serve(withLoopedCondition(compared, compared));
	await open();
	const loop = await frame("Loop until raise-loop");

	// Act
	await userEvent.click(
		within(loop).getByRole("button", {
			name: "Compare test of raise-loop with its value a pass before",
		}),
	);

	// Assert
	expect(
		within(loop).queryByRole("button", {
			name: "Compare condition of check with its value a pass before",
		}),
	).toBeNull();
	expect(loopTestOf(draftForm())?.condition).toEqual({
		$compare: {
			left: cost,
			operator: "<",
			right: { $previous: cost },
		},
	});
	expect(
		await within(loop).findByRole("button", {
			name: "Compare test of raise-loop with a value instead",
		}),
	).toHaveTextContent("a pass before");
});

test("keeps a decimal a loop's pass number is ordered by", async () => {
	// Arrange
	const pass = { $pass_number: {} };
	serve(
		withLoopedCondition(null, {
			$compare: { left: pass, operator: "<" },
		}),
	);
	await open();
	const loop = await frame("Loop until raise-loop");

	// Act
	await userEvent.click(
		within(loop).getByRole("button", {
			name: "What test of raise-loop compares with",
		}),
	);
	await userEvent.type(
		await screen.findByRole("textbox", {
			name: "What test of raise-loop compares with",
		}),
		"2.5{Enter}",
	);

	// Assert
	await expect
		.poll(() => loopTestOf(draftForm())?.condition)
		.toEqual({ $compare: { left: pass, operator: "<", right: 2.5 } });
});

test("refuses a decimal a loop's pass number is compared equal to", async () => {
	// Arrange
	const pass = { $pass_number: {} };
	serve(
		withLoopedCondition(null, {
			$compare: { left: pass, operator: "==" },
		}),
	);
	await open();
	const loop = await frame("Loop until raise-loop");

	// Act
	await userEvent.click(
		within(loop).getByRole("button", {
			name: "What test of raise-loop compares with",
		}),
	);
	await userEvent.type(
		await screen.findByRole("textbox", {
			name: "What test of raise-loop compares with",
		}),
		"1.5{Enter}",
	);

	// Assert
	expect(await screen.findByText("Enter a whole number.")).toBeVisible();
	expect(loopTestOf(draftForm())).toBeUndefined();
});

test("offers a pass before only for a step of the loop's own body", async () => {
	// Arrange
	const compare = (left: WorkflowValue) => ({
		$compare: { left, operator: "<", right: 5 },
	});
	serve(
		withLoopedCondition(null, {
			$any: [
				compare(cost),
				compare({ $output: "check" }),
				compare({ $output: "load" }),
			],
		}),
	);
	await open();
	const loop = await frame("Loop until raise-loop");

	// Assert
	const offers = (n: number) =>
		within(loop).queryByRole("button", {
			name: `Compare test ${n} of test of raise-loop with its value a pass before`,
		});
	expect(offers(1)).not.toBeNull();
	expect(offers(2)).toBeNull();
	expect(offers(3)).toBeNull();
});

test("points a test's pass before at the read it is changed to", async () => {
	// Arrange
	const gap = { $output: "gap" };
	const compared = {
		$compare: { left: cost, operator: "<", right: { $previous: cost } },
	};
	serve({
		...withLoopedCondition(null, compared),
		steps: withLoopedCondition(null, compared).steps.map((node) =>
			node.kind === "loop_until"
				? { ...node, body: [{ ...loopCost, id: "gap" }, ...node.body] }
				: node,
		),
	});
	await open();
	const loop = await frame("Loop until raise-loop");

	// Act
	await userEvent.click(
		within(loop).getByRole("button", { name: "Test of raise-loop: cost" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^gap/ }));

	// Assert
	expect(loopTestOf(draftForm())?.condition).toEqual({
		$compare: { left: gap, operator: "<", right: { $previous: gap } },
	});

	// Act
	await userEvent.click(
		within(loop).getByRole("button", { name: "Test of raise-loop: gap" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^solve\.is_feasible/ }),
	);

	// Assert
	expect(loopTestOf(draftForm())?.condition).toEqual({
		$output: "solve",
		attributes: ["is_feasible"],
	});
});

test("names the step a pass before reads when it is not the test's own", async () => {
	// Arrange
	serve(
		withLoopedCondition(null, {
			$compare: {
				left: cost,
				operator: "<",
				right: { $previous: { $output: "solve", attributes: ["objective"] } },
			},
		}),
	);

	// Act
	await open();

	// Assert
	expect(
		await within(await frame("Loop until raise-loop")).findByRole("button", {
			name: "Compare test of raise-loop with a value instead",
		}),
	).toHaveTextContent("solve.objective a pass before");
});

test("marks a pass before whose step is gone as needing a source", async () => {
	// Arrange
	serve(
		withLoopedCondition(null, {
			$compare: {
				left: cost,
				operator: "<",
				right: { $previous: { $output: "gone", attributes: ["objective"] } },
			},
		}),
	);

	// Act
	await open();

	// Assert
	const chip = await within(await frame("Loop until raise-loop")).findByRole(
		"button",
		{ name: "Compare test of raise-loop with a value instead" },
	);
	expect(chip).toHaveTextContent(
		"gone.objective a pass before· needs a source",
	);
	expect(chip).toHaveClass("border-dashed", "text-destructive");
	expect(chip).toHaveAttribute("aria-invalid", "true");
});

test("clears a condition it cannot build", async () => {
	// Arrange
	serve(
		withCondition({
			$compare: {
				left: { $abs: { $var: "gas_price" } },
				operator: "<",
				right: 1,
			},
		}),
	);
	await open();
	const check = await frame("If check");
	expect(within(check).getByText("abs(gas_price) < 1")).toBeVisible();

	// Act
	await userEvent.click(
		within(check).getByRole("button", { name: "Clear condition of check" }),
	);

	// Assert
	expect(conditionOf("check")).toBeNull();
});

test("marks a read whose source is gone", async () => {
	// Arrange
	serve(withCondition({ $output: "gone" }));

	// Act
	await open();

	// Assert
	const chip = await within(await frame("If check")).findByRole("button", {
		name: "Condition of check: needs a source; gone is gone",
	});
	expect(chip).toHaveClass("border-dashed", "text-destructive");
	expect(chip).toHaveTextContent("needs a source");
});

const objective = { $output: "solve", attributes: ["objective"] };

test("leaves a comparison with nothing on its right unfinished, never compared with none", async () => {
	// Arrange
	serve(withCondition(objective));
	await open();
	const check = await frame("If check");

	// Act
	await pressOpen(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: "≠" }));

	// Assert
	await expect
		.poll(() => conditionOf("check"))
		.toEqual({ $compare: { left: objective, operator: "!=" } });
});

test("compares a read that may be null with none when none is chosen", async () => {
	// Arrange
	serve(withCondition({ $compare: { left: objective, operator: "==" } }));
	await open();
	const check = await frame("If check");
	expect(conditionOf("check")).toBeUndefined();

	// Act
	await userEvent.click(
		within(check).getByRole("button", {
			name: "Compare condition of check with none",
		}),
	);

	// Assert
	await expect
		.poll(() => conditionOf("check"))
		.toEqual({ $compare: { left: objective, operator: "==", right: null } });
});

test("offers none only where equality is of a read that may be null", async () => {
	// Arrange
	serve(
		withCondition({
			$compare: { left: { $var: "gas_price" }, operator: "==" },
		}),
	);
	await open();

	// Assert
	const check = await frame("If check");
	await within(check).findByRole("button", {
		name: "What condition of check compares with",
	});
	expect(
		within(check).queryByRole("button", {
			name: "Compare condition of check with none",
		}),
	).toBeNull();
});

test("shows a comparison with none as none", async () => {
	// Arrange
	serve(
		withCondition({
			$compare: { left: objective, operator: "==", right: null },
		}),
	);

	// Act
	await open();

	// Assert
	expect(
		await within(await frame("If check")).findByRole("button", {
			name: "What condition of check compares with",
		}),
	).toHaveTextContent("none");
});

test("clears and stops offering a read the new operator cannot compare with", async () => {
	// Arrange
	serve({
		...withCondition({
			$compare: {
				left: { $var: "gas_price" },
				operator: "==",
				right: { $var: "strict" },
			},
		}),
		variables: [
			...RAISE_GAS.variables,
			{ name: "strict", type: "bool", default: true },
		],
	});
	await open();
	const check = await frame("If check");

	// Act
	await pressOpen(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: ">" }));
	await userEvent.click(
		await within(check).findByRole("button", {
			name: "Read what condition of check compares with from…",
		}),
	);

	// Assert
	await expect
		.poll(() => conditionOf("check"))
		.toEqual({ $compare: { left: { $var: "gas_price" }, operator: ">" } });
	const menu = await screen.findByRole("dialog");
	expect(
		within(menu).getByRole("option", { name: /^gas_price/ }),
	).toBeVisible();
	expect(within(menu).queryByRole("option", { name: /^strict/ })).toBeNull();
});

test("reads the pass number on the right of a loop's test without marking it gone", async () => {
	// Arrange
	serve(
		withLoopedCondition(null, {
			$compare: { left: cost, operator: "<", right: { $pass_number: {} } },
		}),
	);

	// Act
	await open();

	// Assert
	const chip = await within(await frame("Loop until raise-loop")).findByRole(
		"button",
		{ name: "What test of raise-loop compares with: pass" },
	);
	expect(chip).not.toHaveClass("text-destructive");
	expect(chip).not.toHaveAttribute("aria-invalid", "true");
});

test("compares an item of unknown type with a text as typed", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			load,
			{
				kind: "for_each",
				id: "each",
				items: { $var: "base" },
				body: [conditionNode("check", { $loop_item: {} }, [])],
			},
		],
	});
	await open();
	const check = await frame("If check");

	// Act
	await pressOpen(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	);
	await userEvent.click(await screen.findByRole("option", { name: "=" }));
	await userEvent.click(
		await within(check).findByRole("button", {
			name: "What condition of check compares with",
		}),
	);
	await userEvent.type(
		await screen.findByRole("textbox", {
			name: "What condition of check compares with",
		}),
		"high{Enter}",
	);

	// Assert
	await expect
		.poll(() => conditionOf("check"))
		.toEqual({
			$compare: { left: { $loop_item: {} }, operator: "==", right: "high" },
		});
});

test("refuses a yes or no typed for an item it orders", async () => {
	// Arrange
	const ordered = {
		$compare: { left: { $loop_item: {} }, operator: "<" },
	};
	serve({
		...RAISE_GAS,
		steps: [
			load,
			{
				kind: "for_each",
				id: "each",
				items: { $var: "base" },
				body: [conditionNode("check", ordered, [])],
			},
		],
	});
	await open();
	const check = await frame("If check");

	// Act
	await userEvent.click(
		await within(check).findByRole("button", {
			name: "What condition of check compares with",
		}),
	);
	await userEvent.type(
		await screen.findByRole("textbox", {
			name: "What condition of check compares with",
		}),
		"false{Enter}",
	);

	// Assert
	expect(await screen.findByText("Enter a number or a text.")).toBeVisible();
	expect(conditionOf("check")).toBeUndefined();
});

test("keeps a comparison with a network picked on its right editable", async () => {
	// Arrange
	server.use(getListNetworksMockHandler({ items: DEMO_NETWORKS }));
	serve(
		withCondition({ $compare: { left: { $var: "base" }, operator: "==" } }),
	);
	await open();
	const check = await frame("If check");

	// Act
	await userEvent.click(
		await within(check).findByRole("button", {
			name: "What condition of check compares with",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ hub/ }),
	);

	// Assert
	await expect
		.poll(() => conditionOf("check"))
		.toEqual({
			$compare: {
				left: { $var: "base" },
				operator: "==",
				right: { project: "Demo", name: "hub" },
			},
		});
	expect(
		within(check).getByRole("combobox", {
			name: "How condition of check compares",
		}),
	).toBeVisible();
});

test("offers a network to pick on the right of a comparison with a step's whole network output", async () => {
	// Arrange
	server.use(getListNetworksMockHandler({ items: DEMO_NETWORKS }));
	serve({
		...RAISE_GAS,
		steps: [
			load,
			{
				kind: "step",
				id: "save",
				step: "workflow.save",
				keywords: { as_new_version_of: { $var: "base" } },
			},
			conditionNode(
				"check",
				{ $compare: { left: { $output: "save" }, operator: "==" } },
				[],
			),
		],
	});
	await open();
	const check = await frame("If check");

	// Act
	await userEvent.click(
		await within(check).findByRole("button", {
			name: "What condition of check compares with",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ hub/ }),
	);

	// Assert
	await expect
		.poll(() => conditionOf("check"))
		.toEqual({
			$compare: {
				left: { $output: "save" },
				operator: "==",
				right: { project: "Demo", name: "hub" },
			},
		});
});

test("disables an input in a loop's test whose name the loop takes as a keyword", async () => {
	// Arrange
	const form = withLoopedCondition(null);
	serve({
		...form,
		variables: [...form.variables, { name: "max_passes", type: "int" }],
	});
	await open();
	const loop = await frame("Loop until raise-loop");

	// Act
	await userEvent.click(
		within(loop).getByRole("button", {
			name: "Test of raise-loop: solve.is_feasible",
		}),
	);

	// Assert
	const option = await screen.findByRole("option", { name: /^max_passes/ });
	expect(option).toHaveAttribute("aria-disabled", "true");
	expect(option).toHaveTextContent("Taken by raise-loop");
});
