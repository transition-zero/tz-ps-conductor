import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import {
	getCreateWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test, vi } from "vitest";
import { ON_MAC } from "@/features/drafts/constants";
import { findNode, listIds } from "@/features/workflows/form";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import {
	afterLoad,
	conditionNode,
	EACH_YEAR,
	GENERATOR_HANDLERS,
	pressOpen,
	RAISE_GAS,
	RUN_ID,
	runNodes,
	runPage,
	SOLVE_CHECK,
	SOLVE_STEP,
	storedWorkflow,
	workflowRun,
	YEARS_STEP,
} from "@/test/workflows";

const madeFunctions = vi.hoisted(() => ({ count: 0 }));

// Counts the ⋯ menu's tries at making a node a function.
vi.mock("@/features/workflows/functions", async (original) => {
	const actual =
		await original<typeof import("@/features/workflows/functions")>();
	return {
		...actual,
		makeFunction: (...args: Parameters<typeof actual.makeFunction>) => {
			madeFunctions.count += 1;
			return actual.makeFunction(...args);
		},
	};
});

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const serve = (form: WorkflowForm | null) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

const rootIds = () =>
	draftForm()?.steps.map((node) => ("id" in node ? node.id : node.kind));

const ids = () => {
	const form = draftForm();
	return form === undefined ? undefined : listIds(form);
};

async function choose(id: string, item: RegExp) {
	await pressOpen(
		await screen.findByRole("button", { name: `More for ${id}` }),
	);
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

const MOD = ON_MAC ? { metaKey: true } : { ctrlKey: true };

beforeEach(() => {
	serve(RAISE_GAS);
});

test("moves a step up and down from its menu", async () => {
	// Arrange
	await open();

	// Act
	await choose("raise-loop", /^Move up/);

	// Assert
	expect(rootIds()).toEqual(["raise-loop", "load", "save"]);
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
	await choose("raise-loop", /^Move down/);
	expect(rootIds()).toEqual(["load", "raise-loop", "save"]);
});

test("disables Move up at the top of the workflow and Move down at its foot", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen(await screen.findByRole("button", { name: "More for load" }));

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: /^Move up/ }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		screen.getByRole("menuitem", { name: /^Move down/ }),
	).not.toHaveAttribute("aria-disabled");
});

test("enables Move up and Move down at a block's ends, where they leave the block", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen(
		await screen.findByRole("button", { name: "More for solve" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: /^Move up/ }),
	).not.toHaveAttribute("aria-disabled");
	await userEvent.keyboard("{Escape}");
	await pressOpen(
		await screen.findByRole("button", { name: "More for raise" }),
	);
	expect(
		await screen.findByRole("menuitem", { name: /^Move down/ }),
	).not.toHaveAttribute("aria-disabled");
});

test("moves a step from its menu into the loop above it", async () => {
	// Arrange
	await open();

	// Act
	await choose("save", /^Move up/);

	// Assert
	expect(rootIds()).toEqual(["load", "raise-loop"]);
	expect(ids()).toEqual(["load", "raise-loop", "solve", "raise", "save"]);
});

test("duplicates a step after itself and selects the copy", async () => {
	// Arrange
	const { router } = await open();

	// Act
	await choose("save", /^Duplicate/);

	// Assert
	expect(rootIds()).toEqual(["load", "raise-loop", "save", "save-2"]);
	expect(router.state.location.search).toMatchObject({ step: "save-2" });
	expect(
		await screen.findByRole("treeitem", { name: "Save step save-2" }),
	).toHaveFocus();
});

test("pins a copy of a step that reads by position to what flows into it", async () => {
	// Arrange
	await open();

	// Act
	await choose("solve", /^Duplicate/);

	// Assert
	const form = draftForm();
	expect(form && findNode(form, "solve-2")).toMatchObject({
		input: { $loop_input: {} },
	});
});

test("duplicates a loop with everything in it", async () => {
	// Arrange
	await open();

	// Act
	await choose("raise-loop", /^Duplicate/);

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: "Loop until raise-loop-2" }),
	).toBeVisible();
	expect(screen.getByRole("treeitem", { name: "Solve step solve-2" }));
	expect(screen.getByRole("treeitem", { name: "Change step raise-2" }));
});

test("says why a loop whose copy would not take what it gives cannot be duplicated", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: RAISE_GAS.steps.map((node) =>
			node.kind === "loop_until" ? { ...node, on_limit: "continue" } : node,
		),
	});
	await open();

	// Act
	await choose("raise-loop", /^Duplicate/);

	// Assert
	expect(
		await screen.findByText(
			"raise-loop cannot be duplicated: the first step of its copy would read what it gives.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("names the loop in a copied If's branch that its copy could not start", async () => {
	// Arrange
	const solve = (id: string) => ({
		kind: "step" as const,
		id,
		step: "workflow.solve",
	});
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowForm["steps"][number],
			conditionNode(
				"check",
				true,
				[
					{
						kind: "loop_until",
						id: "again",
						max_passes: 3,
						on_limit: "stop",
						body: [
							{
								kind: "step",
								id: "reload",
								step: "workflow.load",
								input: { $var: "base" },
							},
						],
					},
					solve("solve"),
				],
				[solve("other-solve")],
			),
		],
	});
	await open();

	// Act
	await choose("check", /^Duplicate/);

	// Assert
	expect(
		await screen.findByText(
			"check cannot be duplicated: again would start from what it gives, and its passes give something else.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("deletes a step from its menu, and Undo brings it back", async () => {
	// Arrange
	await open();

	// Act
	await choose("save", /^Delete/);

	// Assert
	expect(screen.queryByRole("treeitem", { name: "Save step save" })).toBeNull();
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));
	expect(
		await screen.findByRole("treeitem", { name: "Save step save" }),
	).toBeVisible();
});

test("deletes a loop and everything in it", async () => {
	// Arrange
	await open();

	// Act
	await choose("raise-loop", /^Delete/);

	// Assert
	expect(ids()).toEqual(["load", "save"]);
	expect(
		screen.queryByRole("treeitem", { name: "Solve step solve" }),
	).toBeNull();
});

test("says why a step a loop reads cannot be deleted", async () => {
	// Arrange
	await open();

	// Act
	await choose("load", /^Delete/);

	// Assert
	expect(
		await screen.findByText(
			"load cannot be deleted: raise-loop after it reads it.",
		),
	).toBeVisible();
	expect(screen.getByRole("treeitem", { name: "Load step load" }));
	expect(draftForm()).toBeUndefined();
});

test("says why a step a loop's stop test reads cannot be deleted", async () => {
	// Arrange
	await open();

	// Act
	await choose("solve", /^Delete/);

	// Assert
	expect(
		await screen.findByText(
			"solve cannot be deleted: the stop test of raise-loop reads it.",
		),
	).toBeVisible();
	expect(screen.getByRole("treeitem", { name: "Solve step solve" }));
	expect(draftForm()).toBeUndefined();
});

test.each([
	{
		form: afterLoad(SOLVE_STEP, SOLVE_CHECK),
		id: "solve",
		says: "solve cannot move there: the condition of check reads it.",
	},
	{
		form: afterLoad(SOLVE_STEP, YEARS_STEP, EACH_YEAR),
		id: "years",
		says: "years cannot move there: the items of each read it.",
	},
	{
		form: afterLoad(YEARS_STEP, SOLVE_STEP, EACH_YEAR),
		id: "solve",
		says: "solve cannot move there: the start of each reads it.",
	},
])(
	"refuses a move that leaves a frame reading what it cannot: $says",
	async ({ form, id, says }) => {
		// Arrange
		serve(form);
		await open();

		// Act
		await choose(id, /^Move down/);

		// Assert
		expect(await screen.findByText(says)).toBeVisible();
		expect(draftForm()).toBeUndefined();
	},
);

test.each([
	{
		form: afterLoad(SOLVE_STEP, YEARS_STEP, SOLVE_CHECK),
		id: "solve",
		says: "solve cannot be deleted: the condition of check reads it.",
	},
	{
		form: afterLoad(SOLVE_STEP, YEARS_STEP, EACH_YEAR),
		id: "years",
		says: "years cannot be deleted: the items of each read it.",
	},
	{
		form: afterLoad(SOLVE_STEP, YEARS_STEP, EACH_YEAR),
		id: "solve",
		says: "solve cannot be deleted: the start of each reads it.",
	},
])(
	"refuses a delete that leaves a frame reading what it cannot: $says",
	async ({ form, id, says }) => {
		// Arrange
		serve(form);
		await open();

		// Act
		await choose(id, /^Delete/);

		// Assert
		expect(await screen.findByText(says)).toBeVisible();
		expect(draftForm()).toBeUndefined();
	},
);

test("moves, duplicates and deletes with the keys on the focused step", async () => {
	// Arrange
	await open();
	const loop = await screen.findByRole("treeitem", {
		name: "Loop until raise-loop",
	});
	loop.focus();

	// Act
	fireEvent.keyDown(loop, { key: "ArrowUp", altKey: true });

	// Assert
	expect(rootIds()).toEqual(["raise-loop", "load", "save"]);
	const moved = screen.getByRole("treeitem", { name: "Loop until raise-loop" });
	fireEvent.keyDown(moved, { key: "ArrowDown", altKey: true });
	expect(rootIds()).toEqual(["load", "raise-loop", "save"]);
	fireEvent.keyDown(screen.getByRole("treeitem", { name: "Save step save" }), {
		key: "d",
		...MOD,
	});
	expect(rootIds()).toEqual(["load", "raise-loop", "save", "save-2"]);
	const copy = await screen.findByRole("treeitem", {
		name: "Save step save-2",
	});
	fireEvent.keyDown(copy, { key: "Backspace" });
	expect(rootIds()).toEqual(["load", "raise-loop", "save"]);
});

test("duplicates with the physical D key where the layout types no Latin letter", async () => {
	// Arrange
	await open();
	const save = await screen.findByRole("treeitem", { name: "Save step save" });

	// Act
	fireEvent.keyDown(save, { key: "в", code: "KeyD", ...MOD });

	// Assert
	expect(rootIds()).toEqual(["load", "raise-loop", "save", "save-2"]);
});

test("leaves the step alone on Backspace in a value's field", async () => {
	// Arrange
	server.use(...GENERATOR_HANDLERS);
	await open("?step=raise");
	const raise = await screen.findByRole("treeitem", {
		name: "Change step raise",
	});
	await userEvent.click(
		within(raise).getByRole("button", { name: "Amount of p_nom" }),
	);
	const field = await screen.findByRole("textbox", { name: "Amount of p_nom" });
	field.focus();

	// Act
	await userEvent.keyboard("{Backspace}");

	// Assert
	expect(field).toHaveValue("2");
	expect(screen.getByRole("treeitem", { name: "Change step raise" }));
	expect(listIds(draftForm() ?? RAISE_GAS)).toContain("raise");
});

test("lists the menu's shortcuts", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen(
		await screen.findByRole("button", { name: "More for solve" }),
	);

	// Assert
	const items = await screen.findAllByRole("menuitem");
	expect(items.map((item) => item.textContent)).toEqual(
		ON_MAC
			? [
					"Move up⌥↑",
					"Move down⌥↓",
					"Duplicate⌘D",
					"Add a step after",
					"Make a function",
					"Delete⌫",
				]
			: [
					"Move upAlt+↑",
					"Move downAlt+↓",
					"DuplicateCtrl+D",
					"Add a step after",
					"Make a function",
					"Delete⌫",
				],
	);
});

test("works out whether a node can become a function only once its menu opens", async () => {
	// Arrange
	await open();
	await screen.findByRole("button", { name: "More for solve" });
	madeFunctions.count = 0;

	// Act
	await pressOpen(
		await screen.findByRole("button", { name: "More for solve" }),
	);

	// Assert
	await screen.findByRole("menuitem", { name: "Make a function" });
	expect(madeFunctions.count).toBeGreaterThan(0);
	madeFunctions.count = 0;
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	await userEvent.click(
		await screen.findByRole("treeitem", { name: "Change step raise" }),
	);
	expect(madeFunctions.count).toBe(0);
});

test("adds a step after a node from its menu", async () => {
	// Arrange
	await open();

	// Act
	await choose("load", /^Add a step after/);
	const picker = within(await screen.findByRole("dialog"));
	await userEvent.keyboard("chan");
	expect(picker.getByLabelText("Find a step")).toHaveValue("chan");
	await userEvent.click(await picker.findByRole("option", { name: "Change" }));

	// Assert
	expect(rootIds()).toEqual(["load", "change", "raise-loop", "save"]);
	expect(
		await screen.findByRole("treeitem", { name: "Change step change" }),
	).toHaveFocus();
});

test("puts focus back on the node when its picker closes with nothing added", async () => {
	// Arrange
	await open();
	await choose("load", /^Add a step after/);
	await screen.findByRole("dialog");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await expect
		.poll(() => document.activeElement?.getAttribute("aria-label"))
		.toBe("Load step load");
	expect(draftForm()).toBeUndefined();
});

test("puts focus back on the node when its picker, reopened after an add, closes with nothing added", async () => {
	// Arrange
	await open();
	await choose("load", /^Add a step after/);
	await userEvent.click(
		await within(await screen.findByRole("dialog")).findByRole("option", {
			name: "Change",
		}),
	);
	await screen.findByRole("treeitem", { name: "Change step change" });
	await choose("load", /^Add a step after/);
	await screen.findByRole("dialog");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await expect
		.poll(() => document.activeElement?.getAttribute("aria-label"))
		.toBe("Load step load");
});

test("keeps the (+) between steps out of the tab order, as the menu adds there", async () => {
	// Act
	await open();

	// Assert
	expect(
		await screen.findByRole("button", { name: "Add a step after load" }),
	).toHaveAttribute("tabindex", "-1");
	expect(
		screen.getByRole("button", { name: "Add a step at the end" }),
	).toHaveAttribute("tabindex", "-1");
});

test("takes a drop at the first place of a block", async () => {
	// Act
	await open();

	// Assert
	const loop = await screen.findByRole("treeitem", {
		name: "Loop until raise-loop",
	});
	const solve = within(loop).getByRole("treeitem", {
		name: "Solve step solve",
	});
	const block = solve.parentElement?.parentElement;
	expect(
		block?.firstElementChild?.querySelector("[data-slot=workflow-add-gap]"),
	).not.toBeNull();
});

test("offers no menu in a workflow the server cannot read", async () => {
	// Arrange
	serve(null);

	// Act
	await open();

	// Assert
	expect(
		await screen.findByText("This workflow cannot be shown as steps."),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
});

function answerStarts() {
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push(await request.json());
			return workflowRun({
				status: "queued",
				started_at: null,
				finished_at: null,
			});
		}),
	);
	return sent;
}

const toolbarOf = async (name: RegExp) =>
	within(await screen.findByRole("treeitem", { name }));

test("runs to a step from its toolbar", async () => {
	// Arrange
	const sent = answerStarts();
	await open();
	const solve = await toolbarOf(/^Solve step solve/);

	// Act
	await userEvent.click(solve.getByRole("button", { name: "Run to here" }));

	// Assert
	await waitFor(() => expect(sent).toEqual([{ up_to: "raise-loop/1/solve" }]));
});

test("runs from a step from its toolbar", async () => {
	// Arrange
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "succeeded" },
			]),
		),
	);
	const sent = answerStarts();
	await open();
	const solve = await toolbarOf(/^Solve step solve, Succeeded/);

	// Act
	await userEvent.click(solve.getByRole("button", { name: "Run from here" }));

	// Assert
	await waitFor(() =>
		expect(sent).toEqual([
			{ from_run_id: RUN_ID, from_step_key: "raise-loop/1/solve" },
		]),
	);
});

test("runs to a loop from its header's toolbar", async () => {
	// Arrange
	const sent = answerStarts();
	await open();
	const loop = await toolbarOf(/^Loop until raise-loop/);

	// Act
	await userEvent.click(
		loop.getAllByRole("button", { name: "Run to here" })[0] as HTMLElement,
	);

	// Assert
	await waitFor(() => expect(sent).toEqual([{ up_to: "raise-loop" }]));
});

test("offers no run actions on a condition, nor while a run is live", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			conditionNode("check", { $var: "flag" }, [
				{ kind: "step", id: "inner", step: "workflow.solve" },
			]),
		],
	});
	const { unmount } = await open();
	const check = await screen.findByRole("treeitem", { name: /^If check/ });
	const inner = await toolbarOf(/^Solve step inner/);

	// Act
	const header = check.querySelector("[data-slot=workflow-node-toolbar]");

	// Assert
	expect(header).not.toBeNull();
	expect(
		within(header as HTMLElement).queryByRole("button", {
			name: "Run to here",
		}),
	).toBeNull();
	expect(inner.getByRole("button", { name: "Run to here" })).toBeVisible();
	unmount();
	serve(RAISE_GAS);
	server.use(
		getListWorkflowRunsMockHandler(
			runPage(workflowRun({ status: "running", finished_at: null })),
		),
		getListWorkflowRunNodesMockHandler(
			runNodes("running", [{ step_key: "load", status: "running" }]),
		),
	);
	await open();
	await screen.findByRole("button", { name: "Cancel run" });
	expect(screen.queryByRole("button", { name: "Run to here" })).toBeNull();
});

test("starts no second run from a held ⇧↵ once the first has ended", async () => {
	// Arrange
	const sent: WorkflowRunCreate[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			sent.push(await request.json());
			const run = workflowRun({ workflow_version_id: "raise-gas-v1" });
			server.use(getListWorkflowRunsMockHandler(runPage(run)));
			return run;
		}),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
	);
	const { queryClient } = await open();
	const load = await screen.findByRole("treeitem", { name: /^Load step load/ });
	fireEvent.keyDown(load, { key: "Enter", shiftKey: true });
	await screen.findByRole("treeitem", { name: /^Load step load, Succeeded/ });

	// Act
	fireEvent.keyDown(load, { key: "Enter", shiftKey: true, repeat: true });

	// Assert
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));
	expect(sent).toEqual([{ up_to: "load" }]);
});

test("runs to the focused step with ⇧↵, and not from a value's field", async () => {
	// Arrange
	const sent = answerStarts();
	await open();
	const save = await screen.findByRole("treeitem", { name: /^Save step save/ });
	const load = await screen.findByRole("treeitem", { name: /^Load step load/ });
	const value = within(save).getAllByRole("button")[0] as HTMLElement;

	// Act
	fireEvent.keyDown(value, { key: "Enter", shiftKey: true });
	fireEvent.keyDown(load, { key: "Enter", shiftKey: true });

	// Assert
	await waitFor(() => expect(sent).toEqual([{ up_to: "load" }]));
});

const item = (id: string) =>
	screen.findByRole("treeitem", { name: new RegExp(` ${id}$`) });

async function press(id: string, key: "ArrowUp" | "ArrowDown") {
	const node = await item(id);
	node.focus();
	fireEvent.keyDown(node, { key, altKey: true });
}

test("moves a step into the end of the loop above it and out again with the keys", async () => {
	// Arrange
	await open();

	// Act
	await press("save", "ArrowUp");

	// Assert
	expect(rootIds()).toEqual(["load", "raise-loop"]);
	expect(ids()).toEqual(["load", "raise-loop", "solve", "raise", "save"]);
	await waitFor(async () => expect(await item("save")).toHaveFocus());
	expect(screen.getByText("save was moved.")).toBeInTheDocument();
	await press("save", "ArrowDown");
	expect(rootIds()).toEqual(["load", "raise-loop", "save"]);
});

test("moves a step into the start of the loop below it and out again with the keys", async () => {
	// Arrange
	await open();

	// Act
	await press("load", "ArrowDown");

	// Assert
	expect(ids()).toEqual(["raise-loop", "load", "solve", "raise", "save"]);
	await waitFor(async () => expect(await item("load")).toHaveFocus());
	await press("load", "ArrowUp");
	expect(rootIds()).toEqual(["load", "raise-loop", "save"]);
});

test("refuses a key move out of a loop whose stop test reads the step, as a drop there is", async () => {
	// Arrange
	await open();

	// Act
	await press("solve", "ArrowUp");

	// Assert
	expect(
		await screen.findByText(
			"solve cannot move there: the stop test of raise-loop reads it.",
		),
	).toBeVisible();
	expect(screen.getByText("solve was put back.")).toBeInTheDocument();
	expect(draftForm()).toBeUndefined();
	expect(await item("solve")).toHaveFocus();
});

const IF_FORM: WorkflowForm = {
	...RAISE_GAS,
	steps: [
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		conditionNode(
			"if-cheap",
			{ $compare: { left: { $var: "gas_price" }, operator: "<", right: 50 } },
			[{ kind: "step", id: "a", step: "workflow.solve" }],
			[{ kind: "step", id: "b", step: "workflow.solve" }],
		),
		{
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_version_of: { $var: "base" } },
		},
	],
};

const branchesOf = (id: string) => {
	const node = findNode(draftForm() ?? IF_FORM, id);
	if (node?.kind !== "condition") throw new Error(`${id} is no If`);
	const of = (nodes: WorkflowForm["steps"]) =>
		nodes.map((held) => ("id" in held ? held.id : held.kind));
	return [of(node.then), of(node.otherwise)];
};

test("moves a step up through an If's Otherwise, then its Then, then out", async () => {
	// Arrange
	serve(IF_FORM);
	await open();

	// Act
	await press("save", "ArrowUp");

	// Assert
	expect(branchesOf("if-cheap")).toEqual([["a"], ["b", "save"]]);
	await press("save", "ArrowUp");
	expect(branchesOf("if-cheap")).toEqual([["a"], ["save", "b"]]);
	await press("save", "ArrowUp");
	expect(branchesOf("if-cheap")).toEqual([["a", "save"], ["b"]]);
	await press("save", "ArrowUp");
	await press("save", "ArrowUp");
	expect(branchesOf("if-cheap")).toEqual([["a"], ["b"]]);
	expect(rootIds()).toEqual(["load", "save", "if-cheap"]);
});

test("moves a step down into an If's Then, across to its Otherwise, then out", async () => {
	// Arrange
	serve(IF_FORM);
	await open();

	// Act
	await press("load", "ArrowDown");

	// Assert
	expect(branchesOf("if-cheap")).toEqual([["load", "a"], ["b"]]);
	await press("load", "ArrowDown");
	await press("load", "ArrowDown");
	expect(branchesOf("if-cheap")).toEqual([["a"], ["load", "b"]]);
	await press("load", "ArrowDown");
	await press("load", "ArrowDown");
	expect(branchesOf("if-cheap")).toEqual([["a"], ["b"]]);
	expect(rootIds()).toEqual(["if-cheap", "load", "save"]);
});
