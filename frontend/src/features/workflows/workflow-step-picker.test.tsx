import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import {
	findNode,
	insertNode,
	listIds,
	ROOT,
	removeNode,
} from "@/features/workflows/form";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import {
	ADD_GAS,
	conditionNode,
	EXTRA_STEPS,
	RAISE_GAS,
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	UNADDABLE_STEP,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const open = () =>
	renderWithRouter({ initialLocation: "/projects/Demo/workflows/raise-gas" });

const serve = (form: WorkflowForm | null) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

const draftIds = () => {
	const form = draftForm();
	return form === undefined ? [] : listIds(form);
};

const picker = async () => within(await screen.findByRole("dialog"));

async function addFrom(gap: string, step: string) {
	await userEvent.click(await screen.findByRole("button", { name: gap }));
	await userEvent.click(
		await (await picker()).findByRole("option", { name: step }),
	);
}

beforeEach(() => {
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	serve(RAISE_GAS);
});

test("adds a step at the end from the (+)", async () => {
	// Arrange
	const { router } = await open();

	// Act
	await addFrom("Add a step at the end", "Calculate");

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: "Calculate step calculate" }),
	).toBeVisible();
	expect(draftIds().at(-1)).toBe("calculate");
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
	expect(router.state.location.search).toMatchObject({ step: "calculate" });
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("adds a step between two steps", async () => {
	// Arrange
	await open();

	// Act
	await addFrom("Add a step after load", "Change");

	// Assert
	expect(draftIds()).toEqual([
		"load",
		"change",
		"raise-loop",
		"solve",
		"raise",
		"save",
	]);
});

test("adds the first step of an empty workflow", async () => {
	// Arrange
	serve({ ...RAISE_GAS, steps: [] });
	await open();
	expect(await screen.findByText("Add the first step.")).toBeVisible();

	// Act
	await addFrom("Add the first step", "Load");

	// Assert
	const load = await screen.findByRole("treeitem", { name: "Load step load" });
	expect(within(load).getByText("base")).toBeVisible();
});

test("adds a step at the end of a loop body, after its test", async () => {
	// Arrange
	await open();

	// Act
	await addFrom("Add a step at the end of raise-loop", "Calculate");

	// Assert
	const loop = findNode(draftForm() ?? RAISE_GAS, "raise-loop");
	expect(
		loop?.kind === "loop_until" &&
			loop.body.map((node) => ("id" in node ? node.id : node.kind)),
	).toEqual(["solve", "finished_when", "raise", "calculate"]);
});

test("adds a step to each branch of an If", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			{ kind: "step", id: "load", step: "workflow.load" },
			conditionNode("check", true, []),
		],
	});
	await open();

	// Act
	await addFrom("Add a step at the end of check's Then", "Solve");
	await addFrom("Add a step at the end of check's Otherwise", "Calculate");

	// Assert
	expect(draftForm()?.steps[1]).toEqual(
		conditionNode(
			"check",
			true,
			[{ kind: "step", id: "solve", step: "workflow.solve" }],
			[{ kind: "step", id: "calculate", step: "workflow.calculate" }],
		),
	);
});

test("describes the highlighted step", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	const shown = await picker();

	// Act
	await userEvent.keyboard("{ArrowDown}{ArrowDown}");

	// Assert
	expect(shown.getByRole("option", { name: "Solve", selected: true }));
	expect(shown.getByText("tz-ps-workflow · v1")).toBeVisible();
	expect(
		shown.getByText(/Solves the network and gives the solved network/),
	).toBeVisible();
	expect(shown.getByText("Takes")).toBeVisible();
	expect(shown.getByText("Gives")).toBeVisible();
	expect(shown.getByText("on_infeasible")).toBeVisible();
});

const shownGroups = (shown: Awaited<ReturnType<typeof picker>>) =>
	shown.getAllByRole("group").map((group) => [
		document.getElementById(group.getAttribute("aria-labelledby") ?? "")
			?.textContent,
		within(group)
			.getAllByRole("option")
			.map((option) => option.textContent),
	]);

test("lists the steps by group, with the ungrouped last under Other", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS.slice(0, 1)],
		}),
	);
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);

	// Assert
	const shown = await picker();
	expect(shownGroups(shown)).toEqual([
		["Calculate", ["Calculate"]],
		["Model", ["Change", "Solve"]],
		["Storage", ["Load", "Save"]],
		["Other", ["Capped"]],
		["Functions", ["New function"]],
		["Flow", ["Loop until…", "For each…", "If…"]],
	]);
});

test("puts Load first, highlighted, in an empty workflow", async () => {
	// Arrange
	serve({ ...RAISE_GAS, steps: [] });
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Add the first step" }),
	);

	// Assert
	const shown = await picker();
	expect(shownGroups(shown)[0]).toEqual(["Storage", ["Load", "Save"]]);
	expect(
		shown.getByRole("option", { name: "Load", selected: true }),
	).toBeVisible();
});

test("finds a step by what is typed", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	const shown = await picker();

	// Act
	await userEvent.keyboard("calc");

	// Assert
	expect(
		shown.getAllByRole("option").map((option) => option.textContent),
	).toEqual(["Calculate"]);
	await userEvent.clear(shown.getByRole("combobox"));
	await userEvent.keyboard("storage");
	expect(shownGroups(shown)).toEqual([["Storage", ["Load", "Save"]]]);
	await userEvent.clear(shown.getByRole("combobox"));
	await userEvent.keyboard("workflow.sol");
	expect(
		shown.getAllByRole("option").map((option) => option.textContent),
	).toEqual(["Solve"]);
	await userEvent.clear(shown.getByRole("combobox"));
	await userEvent.keyboard("zzz");
	expect(shown.getByText("No step matches.")).toBeVisible();
});

test("folds away the steps this editor cannot add, and gives the reason once", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, UNADDABLE_STEP],
		}),
	);
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	const shown = await picker();
	expect(shown.queryByRole("option", { name: "Opaque" })).toBeNull();

	// Act
	await userEvent.click(
		shown.getByRole("button", { name: "1 more this editor cannot add" }),
	);

	// Assert
	expect(
		shown.getByText("This editor has no control for some of their values."),
	).toBeVisible();
	expect(shown.queryByRole("option", { name: "Opaque" })).toBeNull();
	expect(
		within(shown.getByRole("list")).getByRole("listitem"),
	).toHaveTextContent("Opaque");
});

test("opens the folded-away steps with Enter, and adds nothing", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, UNADDABLE_STEP],
		}),
	);
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	const shown = await picker();
	const more = await shown.findByRole("button", {
		name: "1 more this editor cannot add",
	});
	more.focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await shown.findByText(
			"This editor has no control for some of their values.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
	expect(screen.getByRole("dialog")).toBeVisible();
});

test("says the steps are loading while the catalog loads", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler(async () => {
			await delay("infinite");
			return { items: WORKFLOW_STEPS };
		}),
	);
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);

	// Assert
	const shown = await picker();
	expect(await shown.findByText("Loading steps…")).toBeVisible();
	expect(shown.queryByText("No step matches.")).toBeNull();
});

test("offers Try again, from the keyboard, when the catalog cannot be read", async () => {
	// Arrange
	let failing = true;
	server.use(
		getListWorkflowStepsMockHandler(() => {
			if (failing) {
				throw HttpResponse.json(
					{ status: 500, detail: "The registry is down." },
					{
						status: 500,
						headers: { "content-type": "application/problem+json" },
					},
				);
			}
			return { items: WORKFLOW_STEPS };
		}),
	);
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	const shown = await picker();
	const retry = await shown.findByRole("button", { name: "Try again" });
	failing = false;
	retry.focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await shown.findAllByRole("option")).not.toHaveLength(0);
	expect(shown.queryByText("Could not read the steps.")).toBeNull();
	expect(shown.queryByText("No step matches.")).toBeNull();
});

test("says why a step cannot go before a loop whose first step would not take it", async () => {
	// Arrange
	await open();

	// Act
	await addFrom("Add a step after load", "Calculate");

	// Assert
	expect(
		await screen.findByText(
			"Calculate cannot go here: the first step of raise-loop would read what it gives.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("says why a step cannot go before an If whose branches would then give different types", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			RAISE_GAS.steps[0] as WorkflowForm["steps"][number],
			conditionNode("check", true, [
				{
					kind: "step",
					id: "reload",
					step: "workflow.load",
					input: { $var: "base" },
				},
			]),
		],
	});
	await open();

	// Act
	await addFrom("Add a step after load", "Solve");

	// Assert
	expect(
		await screen.findByText(
			"Solve cannot go here: the branches of check would give different types.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("names a second Calculate calculate-2", async () => {
	// Arrange
	await open();

	// Act
	await addFrom("Add a step at the end", "Calculate");
	await addFrom("Add a step at the end", "Calculate");

	// Assert
	expect(draftIds().slice(-2)).toEqual(["calculate", "calculate-2"]);
});

test("closes on Escape and adds nothing", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	await picker();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await expect.poll(() => screen.queryByRole("dialog")).toBeNull();
	expect(draftForm()).toBeUndefined();
});

test("offers no (+) in a workflow the server cannot read", async () => {
	// Arrange
	serve(null);

	// Act
	await open();

	// Assert
	expect(
		await screen.findByText("This workflow cannot be shown as steps."),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: /^Add a step/ })).toBeNull();
});

// Another tab's edit, as the drafts store takes it.
const editElsewhere = (change: (form: WorkflowForm) => WorkflowForm) =>
	useWorkflowDrafts.getState().edit("Demo", "raise-gas", "stored", change, {
		base: { form: RAISE_GAS, baseVersionId: "raise-gas-v1" },
	});

test("adds after the node its picker opened after, though a step went in before it", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step after load" }),
	);
	await picker();
	act(() =>
		editElsewhere((form) =>
			insertNode(
				form,
				{ block: ROOT, index: 0 },
				{ kind: "step", id: "first", step: "workflow.load" },
			),
		),
	);

	// Act
	await userEvent.click(
		await (await picker()).findByRole("option", { name: "Change" }),
	);

	// Assert
	expect(draftIds()).toEqual([
		"first",
		"load",
		"change",
		"raise-loop",
		"solve",
		"raise",
		"save",
	]);
});

test("adds nothing and closes when the frame its picker opened in is gone", async () => {
	// Arrange
	const { router } = await open();
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Add a step at the end of raise-loop",
		}),
	);
	const option = await (await picker()).findByRole("option", {
		name: "Calculate",
	});
	window.addEventListener(
		"click",
		() =>
			editElsewhere((form) => {
				const removal = removeNode(form, "raise-loop", () => true);
				return "form" in removal ? removal.form : form;
			}),
		{ capture: true, once: true },
	);

	// Act
	await userEvent.click(option);

	// Assert
	expect(draftIds()).toEqual(["load", "save"]);
	expect(router.state.location.search).not.toHaveProperty("step");
	await expect.poll(() => screen.queryByRole("dialog")).toBeNull();
});

test("keeps its search when a step goes in below its gap", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step after load" }),
	);
	await userEvent.type((await picker()).getByLabelText("Find a step"), "calc");

	// Act
	act(() =>
		editElsewhere((form) =>
			insertNode(
				form,
				{ block: ROOT, index: 1 },
				{ kind: "step", id: "middle", step: "workflow.load" },
			),
		),
	);

	// Assert
	expect((await picker()).getByLabelText("Find a step")).toHaveValue("calc");
});

test("stays closed when the frame its picker opened in comes back", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Add a step at the end of raise-loop",
		}),
	);
	await picker();
	act(() =>
		editElsewhere((form) => {
			const removal = removeNode(form, "raise-loop", () => true);
			return "form" in removal ? removal.form : form;
		}),
	);
	await expect.poll(() => screen.queryByRole("dialog")).toBeNull();

	// Act
	act(() =>
		editElsewhere((form) =>
			insertNode(
				form,
				{ block: ROOT, index: 1 },
				RAISE_GAS.steps[1] as Parameters<typeof insertNode>[2],
			),
		),
	);

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Add a step at the end of raise-loop",
		}),
	).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("adds a loop from the Flow group", async () => {
	// Arrange
	const { router } = await open();

	// Act
	await addFrom("Add a step at the end", "Loop until…");

	// Assert
	const loop = await screen.findByRole("treeitem", { name: "Loop until loop" });
	expect(draftIds().at(-1)).toBe("loop");
	expect(router.state.location.search).toMatchObject({ step: "loop" });
	expect(
		within(loop).getByRole("button", {
			name: "Choose what test of loop reads",
		}),
	).toBeVisible();
	expect(
		within(loop).getByRole("button", { name: "Most passes of loop" }),
	).toHaveTextContent("10");
});

test("refuses the first loop until in a workflow whose name the loop's pass needs", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		name: "current-pass",
		steps: [RAISE_GAS.steps[0] as WorkflowForm["steps"][number]],
	});
	await open();

	// Act
	await addFrom("Add a step at the end", "Loop until…");

	// Assert
	expect(
		await screen.findByText(
			"Loop until cannot be added: in the generated code, a loop needs the name current_pass, which the workflow holds.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("names the node whose generated name a loop until needs", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [
			{ kind: "for_each", id: "current", items: { $var: "base" }, body: [] },
		],
	});
	await open();

	// Act
	await addFrom("Add a step at the end", "Loop until…");

	// Assert
	expect(
		await screen.findByText(
			"Loop until cannot be added: in the generated code, a loop needs the name current_pass, which current holds.",
		),
	).toBeVisible();
});

test("adds a for each and an If", async () => {
	// Arrange
	await open();

	// Act
	await addFrom("Add a step at the end", "For each…");
	await addFrom("Add a step at the end", "If…");

	// Assert
	expect(draftIds().slice(-2)).toEqual(["each", "branch"]);
	expect(
		await screen.findByRole("treeitem", { name: "For each each" }),
	).toBeVisible();
	expect(screen.getByRole("treeitem", { name: "If branch" })).toBeVisible();
});

test("describes a frame", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	const dialog = await picker();

	// Act
	await userEvent.type(dialog.getByLabelText("Find a step"), "loop");

	// Assert
	expect(
		dialog.getByText(
			"Runs the steps inside again, pass after pass, until a test passes or the pass limit is reached.",
		),
	).toBeVisible();
	expect(dialog.getByText("Flow")).toBeVisible();
});

test("adds a Solve to a new loop, and the loop tests it", async () => {
	// Arrange
	await open();
	await addFrom("Add a step at the end", "Loop until…");

	// Act
	await addFrom("Add a step at the end of loop", "Solve");

	// Assert
	const loop = await screen.findByRole("treeitem", { name: "Loop until loop" });
	expect(
		await within(loop).findByRole("button", {
			name: "Test of loop: solve-2.is_feasible",
		}),
	).toBeVisible();
	expect(
		within(loop).getByRole("button", {
			name: "What loop gives: solve-2.network",
		}),
	).toBeVisible();
});

const openTopUp = (form: WorkflowForm = TOP_UP_GAS, search = "") => {
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("top-up-gas", form)),
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
	return renderWithRouter({
		initialLocation: `/projects/Demo/workflows/top-up-gas${search}`,
	});
};

const topUpDraft = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["top-up-gas"]?.stored?.form;

const groupOptions = (
	shown: Awaited<ReturnType<typeof picker>>,
	heading: string,
) => shownGroups(shown).find(([name]) => name === heading)?.[1];

test("offers the workflow's functions in the picker", async () => {
	// Arrange
	await openTopUp();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add a step at the end" }),
	);
	const shown = await picker();

	// Act
	await userEvent.type(shown.getByLabelText("Find a step"), "add-gas");

	// Assert
	expect(shownGroups(shown)).toEqual([["Functions", ["add-gas"]]]);
	expect(
		shown.getByRole("option", { name: "add-gas", selected: true }),
	).toBeVisible();
	const takes = await shown.findByText("Takes");
	expect(takes.nextElementSibling).toHaveTextContent("a network");
	expect(shown.getByText("Gives").nextElementSibling).toHaveTextContent(
		"a network",
	);
	expect(shown.getByText("mw").nextElementSibling).toHaveTextContent(
		"a number",
	);
	expect(shown.queryByText("net")).toBeNull();
});

test("adds a call of a function", async () => {
	// Arrange
	const { router } = await openTopUp();

	// Act
	await addFrom("Add a step after load", "add-gas");

	// Assert
	expect(topUpDraft()?.steps[1]).toEqual({
		kind: "call",
		id: "add-gas",
		function: "add-gas",
	});
	expect(router.state.location.search).toMatchObject({ step: "add-gas" });
});

test("adds a new function and its call, and opens it", async () => {
	// Arrange
	const { router } = await open();

	// Act
	await addFrom("Add a step after load", "New function");

	// Assert
	expect(draftForm()?.functions).toEqual([
		{
			name: "function",
			parameters: [{ name: "net", type: "Network" }],
			steps: [],
			result: { $param: "net" },
		},
	]);
	expect(draftForm()?.steps[1]).toEqual({
		kind: "call",
		id: "function",
		function: "function",
	});
	expect(
		await screen.findByRole("treeitem", { name: "function function" }),
	).toHaveAttribute("aria-expanded", "true");
	expect(router.state.location.search).toMatchObject({ step: "function" });
});

const callOf = (id: string, name: string) => ({
	kind: "call" as const,
	id,
	function: name,
	arguments: { mw: 1 },
});

test("keeps a call below a Solve added above it reading the network it read", async () => {
	// Arrange
	await openTopUp({ ...TOP_UP_GAS, steps: TOP_UP_GAS.steps.slice(0, 2) });

	// Act
	await addFrom("Add a step after load", "Solve");

	// Assert
	await waitFor(() =>
		expect(findNode(topUpDraft() ?? TOP_UP_GAS, "head-start")).toHaveProperty(
			"input",
			{ $output: "load" },
		),
	);
	expect(topUpDraft()?.steps.map((node) => "id" in node && node.id)).toEqual([
		"load",
		"solve",
		"head-start",
	]);
});

test("offers inside a function only the functions that do not call it", async () => {
	// Arrange
	const net = { name: "net", type: "Network" };
	await openTopUp(
		{
			...TOP_UP_GAS,
			functions: [
				ADD_GAS,
				{
					name: "twice",
					parameters: [net],
					steps: [callOf("twice-add", "add-gas")],
					result: { $param: "net" },
				},
				{
					name: "thrice",
					parameters: [net],
					steps: [{ ...callOf("thrice-twice", "twice"), arguments: {} }],
					result: { $param: "net" },
				},
				{
					name: "spare",
					parameters: [net],
					steps: [],
					result: { $param: "net" },
				},
			],
		},
		"?function=add-gas",
	);
	const frame = await screen.findByRole("group", {
		name: "add-gas mw Number → Network",
	});

	// Act
	await userEvent.click(
		within(frame).getByRole("button", { name: "Add a step at the end" }),
	);

	// Assert
	expect(groupOptions(await picker(), "Functions")).toEqual(["spare"]);
});

test("holds Load back inside a function, and says why", async () => {
	// Arrange
	await openTopUp(TOP_UP_GAS, "?function=add-gas");
	const frame = await screen.findByRole("group", {
		name: "add-gas mw Number → Network",
	});

	// Act
	await userEvent.click(
		within(frame).getByRole("button", { name: "Add a step at the end" }),
	);

	// Assert
	const shown = await picker();
	expect(await shown.findByRole("option", { name: "Solve" })).toBeVisible();
	expect(shown.queryByRole("option", { name: "Load" })).toBeNull();
	await userEvent.click(
		shown.getByRole("button", { name: "1 more this editor cannot add" }),
	);
	expect(
		shown.getByText(
			"Load the network in the workflow and pass it in as a Network parameter.",
		),
	).toBeVisible();
	expect(
		shown.queryByText("This editor has no control for some of their values."),
	).toBeNull();
});

test("offers no New function inside a function", async () => {
	// Arrange
	await openTopUp(TOP_UP_GAS, "?function=add-gas");
	const frame = await screen.findByRole("group", {
		name: "add-gas mw Number → Network",
	});

	// Act
	await userEvent.click(
		within(frame).getByRole("button", { name: "Add a step at the end" }),
	);

	// Assert
	const shown = await picker();
	expect(await shown.findByRole("option", { name: "Solve" })).toBeVisible();
	expect(groupOptions(shown, "Functions")).toBeUndefined();
	expect(shown.queryByRole("option", { name: "New function" })).toBeNull();
});
