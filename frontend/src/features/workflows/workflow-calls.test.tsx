import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test, vi } from "vitest";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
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
	pressOpen,
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
} from "@/test/workflows";

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("top-up-gas", form)));

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/top-up-gas${search}`,
	});

const call = (name: string) => screen.findByRole("treeitem", { name });

const unfold = async (id: string) =>
	userEvent.click(await screen.findByRole("button", { name: `Unfold ${id}` }));

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["top-up-gas"]?.stored?.form;

beforeEach(() => {
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	serve(TOP_UP_GAS);
	server.use(
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
});

test("draws a call folded shut", async () => {
	// Act
	await open();

	// Assert
	const head = await call("add-gas head-start");
	expect(head).toHaveAttribute("aria-expanded", "false");
	expect(within(head).getByText("mw")).toBeVisible();
	expect(within(head).getByText("10")).toBeVisible();
	expect(
		screen.queryByRole("treeitem", { name: "Change step add-gas-change" }),
	).toBeNull();
});

const refuse = (stepId: string, location: string, message: string) =>
	server.use(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: { message, location, step_id: stepId, parameter: null },
			functions: null,
		}),
	);

const FUNCTION_STEP_REFUSAL = "p_nom does not take a float here.";

test("marks a shut call and its function's chip for a refusal on a step of the function", async () => {
	// Arrange
	refuse(
		"add-gas-change",
		"body.workflow.functions.0.steps.0.keywords.p_nom",
		FUNCTION_STEP_REFUSAL,
	);

	// Act
	await open();

	// Assert
	for (const id of ["head-start", "top-up"]) {
		const shut = await call(`add-gas ${id}`);
		await waitFor(() => expect(shut).toHaveAttribute("aria-invalid", "true"));
		expect(shut).toHaveAccessibleDescription(
			expect.stringContaining(FUNCTION_STEP_REFUSAL),
		);
	}
	expect(
		within(await screen.findByRole("group", { name: "Functions" })).getByRole(
			"button",
			{ name: "add-gas 2 uses" },
		),
	).toHaveAttribute("aria-invalid", "true");
});

test("shows the refusal on the step, not the call, once the call is open", async () => {
	// Arrange
	refuse(
		"add-gas-change",
		"body.workflow.functions.0.steps.0.keywords.p_nom",
		FUNCTION_STEP_REFUSAL,
	);
	await open();
	await waitFor(async () =>
		expect(await call("add-gas head-start")).toHaveAttribute(
			"aria-invalid",
			"true",
		),
	);

	// Act
	await unfold("head-start");

	// Assert
	const head = await call("add-gas head-start");
	expect(head).not.toHaveAttribute("aria-invalid");
	expect(
		within(head).getByRole("treeitem", { name: "Change step add-gas-change" }),
	).toHaveAttribute("aria-invalid", "true");
});

test("marks no call or chip for a refusal elsewhere", async () => {
	// Arrange
	refuse("load", "body.workflow.steps.0.input", "base is not a network.");

	// Act
	await open();

	// Assert
	await screen.findByRole("button", { name: "1 problem" });
	expect(await call("add-gas head-start")).not.toHaveAttribute("aria-invalid");
	expect(await call("add-gas top-up")).not.toHaveAttribute("aria-invalid");
	expect(
		within(await screen.findByRole("group", { name: "Functions" })).getByRole(
			"button",
			{ name: "add-gas 2 uses" },
		),
	).not.toHaveAttribute("aria-invalid");
});

test("draws the network a call gives by name", async () => {
	// Arrange
	serve({
		...TOP_UP_GAS,
		steps: TOP_UP_GAS.steps.map((node) =>
			node.kind === "call"
				? { ...node, arguments: { net: { $output: "load" }, mw: 10 } }
				: node,
		),
	});

	// Act
	await open();

	// Assert
	const head = await call("add-gas head-start");
	expect(within(head).getByRole("button", { name: /load/ })).toBeVisible();
});

test("opens a call to show its function's steps", async () => {
	// Arrange
	await open();

	// Act
	await unfold("head-start");

	// Assert
	const head = await call("add-gas head-start");
	expect(head).toHaveAttribute("aria-expanded", "true");
	expect(
		within(head).getByText("calls add-gas(net, mw: Number) → Network"),
	).toBeVisible();
	expect(
		within(head).getByRole("treeitem", { name: "Change step add-gas-change" }),
	).toBeVisible();
});

test("selects one use of a function's step", async () => {
	// Arrange
	const { router } = await open();
	await unfold("head-start");
	await unfold("top-up");

	// Act
	const top = await call("add-gas top-up");
	await userEvent.click(
		within(top).getByRole("treeitem", { name: "Change step add-gas-change" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty(
			"step",
			"top-up/add-gas-change",
		),
	);
	const head = await call("add-gas head-start");
	expect(
		within(head).getByRole("treeitem", { name: "Change step add-gas-change" }),
	).toHaveAttribute("aria-selected", "false");
	expect(
		within(top).getByRole("treeitem", { name: "Change step add-gas-change" }),
	).toHaveAttribute("aria-selected", "true");
});

test("edits a function's step in one use and shows it in both", async () => {
	// Arrange
	await open();
	await unfold("head-start");
	await unfold("top-up");
	const head = await call("add-gas head-start");

	// Act
	await pressOpen(
		within(head).getByRole("button", { name: "More for add-gas-change" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Duplicate/ }),
	);

	// Assert
	expect(
		await within(head).findByRole("treeitem", {
			name: "Change step add-gas-change-2",
		}),
	).toBeVisible();
	expect(
		within(await call("add-gas top-up")).getByRole("treeitem", {
			name: "Change step add-gas-change-2",
		}),
	).toBeVisible();
	expect(draftForm()?.functions?.[0]?.steps.map((node) => node.kind)).toEqual([
		"step",
		"step",
	]);
});

test("draws a call of a missing function without its steps", async () => {
	// Arrange
	serve({
		...TOP_UP_GAS,
		steps: [
			{
				kind: "step",
				id: "load",
				step: "workflow.load",
				input: { $var: "base" },
			},
			{ kind: "call", id: "head-start", function: "lost" },
		],
	});

	// Act
	await open();

	// Assert
	const head = await call("lost head-start");
	expect(
		within(head).getByText("calls a function this workflow does not have"),
	).toBeVisible();
	expect(within(head).queryByRole("button", { name: /fold/i })).toBeNull();
	expect(within(head).queryByRole("treeitem")).toBeNull();
});

test("reveals a step inside a shut call from its URL", async () => {
	// Act
	await open("?step=top-up/add-gas-change");

	// Assert
	const top = await call("add-gas top-up");
	await waitFor(() => expect(top).toHaveAttribute("aria-expanded", "true"));
	expect(
		await screen.findByRole("treeitem", { name: "Loop until top-up-loop" }),
	).toHaveAttribute("aria-expanded", "true");
	expect(
		await within(top).findByRole("treeitem", {
			name: "Change step add-gas-change",
		}),
	).toHaveAttribute("aria-selected", "true");
	expect(
		screen.getAllByRole("treeitem", { name: "Change step add-gas-change" }),
	).toHaveLength(1);
});

test("shuts every call with Collapse all", async () => {
	// Arrange
	await open();
	await unfold("head-start");
	expect(await call("add-gas head-start")).toHaveAttribute(
		"aria-expanded",
		"true",
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));

	// Assert
	expect(await call("add-gas head-start")).toHaveAttribute(
		"aria-expanded",
		"false",
	);
	expect(
		await screen.findByRole("treeitem", { name: "Loop until top-up-loop" }),
	).toHaveAttribute("aria-expanded", "false");
});

test("keeps a call open after a reload", async () => {
	// Arrange
	await open();
	await unfold("head-start");

	// Act
	vi.resetModules();
	const { useWorkflowFolds: reloaded } = await import(
		"@/features/workflows/use-workflow-folds"
	);

	// Assert
	expect(reloaded.getState().folds).toEqual({
		[JSON.stringify(["Demo", "top-up-gas"])]: ["open:head-start"],
	});
});

test("does not drag a step out of a function", async () => {
	// Arrange
	await open();
	await unfold("head-start");
	const change = within(await call("add-gas head-start")).getByRole(
		"treeitem",
		{ name: "Change step add-gas-change" },
	);
	change.focus();

	// Act
	fireEvent.keyDown(change, { key: "ArrowUp", altKey: true });

	// Assert
	expect(draftForm() ?? TOP_UP_GAS).toEqual(TOP_UP_GAS);
	expect(screen.queryByText(/Unsaved/)).toBeNull();
});

test("makes a function from a frame's menu, and selects it", async () => {
	// Arrange
	const { router } = await open();

	// Act
	await pressOpen(
		await screen.findByRole("button", { name: "More for top-up-loop" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Make a function" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty(
			"function",
			"top-up-loop",
		),
	);
	expect(await call("top-up-loop top-up-loop")).toBeVisible();
	expect(draftForm()?.functions?.map((held) => held.name)).toEqual([
		"add-gas",
		"top-up-loop",
	]);
});

test("offers no function of a Load, whose network input no parameter takes", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen(await screen.findByRole("button", { name: "More for load" }));

	// Assert
	await screen.findByRole("menuitem", { name: /^Duplicate/ });
	expect(
		screen.queryByRole("menuitem", { name: "Make a function" }),
	).toBeNull();
});

test("inlines a use from a call's menu", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen(
		await screen.findByRole("button", { name: "More for head-start" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Inline this use" }),
	);

	// Assert
	expect(
		await screen.findByRole("treeitem", {
			name: "Change step add-gas-change-2",
		}),
	).toBeVisible();
	expect(
		screen.queryByRole("treeitem", { name: "add-gas head-start" }),
	).toBeNull();
	expect(draftForm()?.steps[1]).toMatchObject({
		id: "add-gas-change-2",
		keywords: { p_nom: { $add: 10 } },
	});
});

test("says why a use given another network cannot be inlined before its function's loop", async () => {
	// Arrange
	serve({
		...TOP_UP_GAS,
		functions: [
			...(TOP_UP_GAS.functions ?? []),
			{
				name: "looping",
				parameters: [{ name: "net", type: "Network" }],
				steps: [
					{
						kind: "loop_until",
						id: "looping-loop",
						max_passes: 2,
						on_limit: "stop",
						body: [],
					},
				],
				result: { $output: "looping-loop" },
			},
		],
		steps: [
			...TOP_UP_GAS.steps.slice(0, 2),
			{
				kind: "call",
				id: "use",
				function: "looping",
				input: { $output: "load" },
			},
		],
	});
	await open();

	// Act
	await pressOpen(await screen.findByRole("button", { name: "More for use" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Inline this use" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"use cannot be inlined: the first step of looping would read another network.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("names inlining a call inside a function for the call, not one use", async () => {
	// Arrange
	serve({
		...TOP_UP_GAS,
		functions: [
			...(TOP_UP_GAS.functions ?? []),
			{
				name: "outer",
				parameters: [{ name: "net", type: "Network" }],
				steps: [
					{
						kind: "call",
						id: "outer-add",
						function: "add-gas",
						arguments: { mw: 5 },
					},
				],
				result: { $output: "outer-add" },
			},
		],
	});
	await open("?function=outer");

	// Act
	await pressOpen(
		await screen.findByRole("button", { name: "More for outer-add" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Inline this call" }),
	).toBeVisible();
	expect(
		screen.queryByRole("menuitem", { name: "Inline this use" }),
	).toBeNull();
});

test("types a function whose result reads a call inside it by that call", async () => {
	// Arrange
	serve({
		...TOP_UP_GAS,
		functions: [
			...(TOP_UP_GAS.functions ?? []),
			{
				name: "outer",
				parameters: [{ name: "net", type: "Network" }],
				steps: [
					{
						kind: "call",
						id: "outer-add",
						function: "add-gas",
						arguments: { mw: 5 },
					},
				],
				result: { $output: "outer-add" },
			},
		],
		steps: [
			...TOP_UP_GAS.steps.slice(0, 1),
			{ kind: "call", id: "twice", function: "outer" },
		],
	});
	await open();

	// Act
	await unfold("twice");

	// Assert
	expect(
		within(await call("outer twice")).getByText("calls outer(net) → Network"),
	).toBeVisible();
});

test("folds the frames of a function's own frame with Collapse all", async () => {
	// Arrange
	serve({
		...TOP_UP_GAS,
		functions: [
			...(TOP_UP_GAS.functions ?? []),
			{
				name: "retry",
				parameters: [{ name: "net", type: "Network" }],
				steps: [
					{
						kind: "loop_until",
						id: "retry-loop",
						max_passes: 3,
						on_limit: "stop",
						body: [],
					},
				],
				result: { $output: "retry-loop" },
			},
		],
	});
	await open("?function=retry");
	const inner = await screen.findByRole("treeitem", {
		name: "Loop until retry-loop",
	});
	expect(inner).toHaveAttribute("aria-expanded", "true");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: "Loop until retry-loop" }),
	).toHaveAttribute("aria-expanded", "false");
});

test("keeps a tab stop on the folded frame around the selected step of a function's own frame", async () => {
	// Arrange
	serve({
		...TOP_UP_GAS,
		functions: [
			...(TOP_UP_GAS.functions ?? []),
			{
				name: "retry",
				parameters: [{ name: "net", type: "Network" }],
				steps: [
					{
						kind: "loop_until",
						id: "retry-loop",
						max_passes: 3,
						on_limit: "stop",
						body: [
							{
								kind: "step",
								id: "retry-solve",
								step: "workflow.solve",
							},
						],
					},
				],
				result: { $output: "retry-loop" },
			},
		],
	});
	await open("?function=retry&step=retry-solve");
	await screen.findByRole("treeitem", { name: "Solve step retry-solve" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));

	// Assert
	const frame = within(
		await screen.findByRole("tree", { name: "Steps of retry" }),
	);
	await waitFor(() =>
		expect(
			frame
				.getAllByRole("treeitem", { hidden: true })
				.filter((item) => item.getAttribute("tabindex") === "0"),
		).toEqual([frame.getByRole("treeitem", { name: "Loop until retry-loop" })]),
	);
});
