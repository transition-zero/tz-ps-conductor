import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { clipEvery } from "@/test/clipping";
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
	conditionNode,
	EMPTY_WORKFLOW,
	EXTRA_STEPS,
	RAISE_GAS,
	RAISE_GAS_CODE,
	storedWorkflow,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const pill = (name: string) => screen.findByRole("treeitem", { name });

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const serveSteps = (steps: WorkflowForm["steps"]) =>
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", { ...EMPTY_WORKFLOW("raise-gas"), steps }),
		),
	);

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS)));
});

test("draws each step as a pill with its label and values", async () => {
	// Act
	await open();

	// Assert
	const load = await pill("Load step load");
	expect(within(load).getByText("base")).toBeVisible();
	const raise = await pill("Change step raise");
	for (const text of ["loop input", "Generator", "gas", "add", "20", "to"])
		expect(within(raise).getByText(text)).toBeVisible();
	expect(within(raise).getByText("p_nom")).toBeVisible();
	const solve = await pill("Solve step solve");
	expect(within(solve).getByText("on infeasible")).toBeVisible();
	expect(within(solve).getByText("continue")).toBeVisible();
	const save = await pill("Save step save");
	expect(within(save).getByText("as new version of")).toBeVisible();
	expect(within(save).getByText("base")).toBeVisible();
});

const precedes = (before: Element, after: Element) =>
	(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) !==
	0;

test("shows each node's id before its pill or frame, outside it", async () => {
	// Act
	await open();

	// Assert
	for (const [name, id] of [
		["Load step load", "load"],
		["Loop until raise-loop", "raise-loop"],
		["Save step save", "save"],
	] as const) {
		const item = await pill(name);
		const shown = screen.getByText(id, { selector: "[data-slot=node-id] *" });
		expect(shown).toBeVisible();
		expect(item).not.toContainElement(shown);
		expect(precedes(shown, item)).toBe(true);
	}
});

test("shows a nested node's id inside its frame, before its pill", async () => {
	// Act
	await open();

	// Assert
	const frame = await pill("Loop until raise-loop");
	const solve = within(frame).getByRole("treeitem", {
		name: "Solve step solve",
	});
	const shown = within(frame).getByText("solve", {
		selector: "[data-slot=node-id] *",
	});
	expect(solve).not.toContainElement(shown);
	expect(precedes(shown, solve)).toBe(true);
});

const LONG_ID = "raise-the-gas-price-until-the-network-solves";

test("cuts a long id short and shows it in full on hover", async () => {
	// Arrange
	serveSteps([{ kind: "step", id: LONG_ID, step: "workflow.solve" }]);
	clipEvery(HTMLSpanElement);
	await open();
	await pill(`Solve step ${LONG_ID}`);
	const shown = screen.getByText(LONG_ID, {
		selector: "[data-slot=node-id] *",
	});

	// Act
	await userEvent.hover(shown);

	// Assert
	expect(shown).toHaveClass("truncate");
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(LONG_ID),
	);
});

test("colours a step's icon by its kind", async () => {
	// Act
	await open();

	// Assert
	const icon = async (name: string) =>
		(await pill(name)).querySelector("[data-slot=step-icon]");
	expect(await icon("Load step load")).toHaveClass("bg-type-store");
	expect(await icon("Solve step solve")).toHaveClass("bg-type-link");
	expect(await icon("Change step raise")).toHaveClass("bg-brand");
	expect(await icon("Save step save")).toHaveClass("bg-type-storage-unit");
});

test("shows the inputs with their defaults", async () => {
	// Act
	await open();

	// Assert
	const inputs = await screen.findByRole("group", { name: "Inputs" });
	expect(within(inputs).getByText("base")).toBeVisible();
	expect(within(inputs).getByText("Demo / short-of-supply")).toBeVisible();
	expect(within(inputs).getByText("gas_price")).toBeVisible();
	expect(within(inputs).getByText("45")).toBeVisible();
});

test("shows an explicit null default as none", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				variables: [{ name: "cap", type: "float", default: null }],
			}),
		),
	);

	// Act
	await open();

	// Assert
	const inputs = await screen.findByRole("group", { name: "Inputs" });
	expect(within(inputs).getByText("cap")).toBeVisible();
	expect(within(inputs).getByText("none")).toBeVisible();
});

test("opens a stored workflow without making a draft", async () => {
	// Act
	await open();

	// Assert
	await pill("Load step load");
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
});

test("draws a draft from the browser", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);

	// Act
	await open("?draft=true");

	// Assert
	expect(await pill("Change step raise")).toBeVisible();
});

test("follows a draft another tab changed", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	await open("?draft=true");
	await screen.findByText("Add the first step.");

	// Act
	act(() =>
		useWorkflowDrafts.setState({
			drafts: {
				Demo: { "raise-gas": { draft: { form: RAISE_GAS, edits: 1 } } },
			},
		}),
	);

	// Assert
	expect(await pill("Save step save")).toBeVisible();
});

test("draws an empty workflow", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));

	// Act
	await open("?draft=true");

	// Assert
	const empty = await screen.findByText("Add the first step.");
	expect(empty).toBeVisible();
	expect(empty.closest("[role=tree]")).toBeNull();
	expect(
		screen
			.getAllByRole("button", { name: /step/ })
			.map((button) => button.getAttribute("aria-label")),
	).toEqual(["Add the first step"]);
	expect(
		within(screen.getByRole("group", { name: "Inputs" })).getByText("Inputs"),
	).toBeVisible();
});

test("keeps the inputs out of the steps tree, and marks a frame expanded", async () => {
	// Act
	await open();

	// Assert
	const tree = await screen.findByRole("tree", { name: "Workflow steps" });
	expect(within(tree).queryByRole("group", { name: "Inputs" })).toBeNull();
	expect(screen.getByRole("group", { name: "Inputs" })).toBeVisible();
	expect(await pill("Loop until raise-loop")).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(await pill("Load step load")).not.toHaveAttribute("aria-expanded");
});

test("draws a step the catalog lacks by its name", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "step",
						id: "odd",
						step: "extra.odd",
						input: { $var: "base" },
						keywords: { size: 3 },
					},
				],
			}),
		),
	);

	// Act
	await open();

	// Assert
	const odd = await pill("extra.odd step odd");
	for (const text of ["base", "size", "3"])
		expect(within(odd).getByText(text)).toBeVisible();
});

test("draws a keyword the step does not declare", async () => {
	// Arrange
	serveSteps([
		{
			kind: "step",
			id: "solve",
			step: "workflow.solve",
			keywords: { threads: 4 },
		},
	]);

	// Act
	await open();

	// Assert
	const solve = await pill("Solve step solve");
	expect(within(solve).getByText("threads")).toBeVisible();
	expect(within(solve).getByText("4")).toBeVisible();
});

test("draws a step named for an object's own property", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [{ kind: "step", id: "odd", step: "constructor" }],
			}),
		),
	);

	// Act
	await open();

	// Assert
	expect(await pill("constructor step odd")).toBeVisible();
});

const LIMITED = {
	name: "extra.limited",
	version: 1,
	label: "Limited",
	group: null,
	description: null,
	package: "tz-extra",
	is_editable: true,
	parameters: [
		{
			name: "limit",
			type: { kind: "number" as const, is_nullable: true },
			is_required: false,
			is_keyword_only: true,
			default: 5,
		},
	],
	output: { kind: "network" as const, is_nullable: false },
};

test("draws an explicit null as none, not as the default", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({ items: [...WORKFLOW_STEPS, LIMITED] }),
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "step",
						id: "cap",
						step: "extra.limited",
						keywords: { limit: null },
					},
				],
			}),
		),
	);

	// Act
	await open();

	// Assert
	const cap = await pill("Limited step cap");
	expect(within(cap).getByText("none")).toBeVisible();
	expect(within(cap).queryByText("5")).toBeNull();
});

test("draws an explicit null input as none, not as the default", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		}),
	);
	serveSteps([
		{ kind: "step", id: "cap", step: "extra.capped", input: null },
		{ kind: "step", id: "odd", step: "extra.odd", input: null },
	]);

	// Act
	await open();

	// Assert
	const cap = await pill("Capped step cap");
	expect(within(cap).getByText("none")).toBeVisible();
	expect(within(cap).queryByText("5")).toBeNull();
	expect(
		within(await pill("extra.odd step odd")).getByText("none"),
	).toBeVisible();
});

test("draws an omitted parameter named like an inherited property as unset", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		}),
	);
	serveSteps([{ kind: "step", id: "guard", step: "extra.guarded" }]);

	// Act
	await open();

	// Assert
	expect(
		within(await pill("Guarded step guard")).getByText("yes"),
	).toBeVisible();
});

test("draws the values of a step whose first parameter is variadic", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		}),
	);
	serveSteps([
		{
			kind: "step",
			id: "sum",
			step: "extra.combine",
			keywords: { values: [1, 2] },
		},
	]);

	// Act
	await open();

	// Assert
	expect(
		within(await pill("Combine step sum")).getByText("[1, 2]"),
	).toBeVisible();
});

test("draws the version a network reference is pinned to", async () => {
	// Arrange
	serveSteps([
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { project: "Demo", name: "base", version_id: "v-7" },
		},
	]);

	// Act
	await open();

	// Assert
	expect(
		within(await pill("Load step load")).getByText("Demo / base · version v-7"),
	).toBeVisible();
});

test("draws the steps when the catalog cannot be read", async () => {
	// Arrange
	let refused = 0;
	server.use(
		getListWorkflowStepsMockHandler(() => {
			refused += 1;
			throw HttpResponse.json({ detail: "down" }, { status: 500 });
		}),
	);

	// Act
	await open();
	await waitFor(() => expect(refused).toBe(1));
	await act(async () => {
		await new Promise((done) => setTimeout(done, 50));
	});

	// Assert
	expect(await pill("workflow.load step load")).toBeVisible();
	expect(await pill("workflow.save step save")).toBeVisible();
});

test("selects a step by click and by keyboard", async () => {
	// Arrange
	const { router } = await open("?tab=step");

	// Act
	await userEvent.click(await pill("Change step raise"));

	// Assert
	expect(router.state.location.search).toEqual({ tab: "step", step: "raise" });
	expect(await pill("Change step raise")).toHaveAttribute(
		"aria-selected",
		"true",
	);
	(await pill("Load step load")).focus();
	await userEvent.keyboard("{Enter}");
	expect(router.state.location.search).toEqual({ tab: "step", step: "load" });
	expect(await pill("Change step raise")).toHaveAttribute(
		"aria-selected",
		"false",
	);
});

test("clears the selection on the background", async () => {
	// Arrange
	const { router } = await open("?step=raise");
	await pill("Change step raise");

	// Act
	await userEvent.click(screen.getByRole("tree", { name: "Workflow steps" }));

	// Assert
	expect(router.state.location.search).toEqual({});
});

test("opens an unreadable workflow read-only with its reason", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", null, 1, {
				unreadable_reason: "No step package tz-extra is installed.",
				code: RAISE_GAS_CODE,
			}),
		),
	);

	// Act
	await open("?tab=step&step=x");

	// Assert
	expect(
		await screen.findByText("This workflow cannot be shown as steps."),
	).toBeVisible();
	expect(
		screen.getByText("No step package tz-extra is installed."),
	).toBeVisible();
	expect(screen.queryByRole("treeitem")).toBeNull();
	expect(screen.getByText("Select a step.")).toBeVisible();
});

test("opens an unreadable workflow on the Code tab", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", null, 1, {
				unreadable_reason: null,
				code: RAISE_GAS_CODE,
			}),
		),
	);

	// Act
	await open();

	// Assert
	expect(await screen.findByRole("tab", { name: "Code" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(
		screen.getByText("This workflow cannot be shown as steps."),
	).toBeVisible();
});

test("clears the selection on the canvas outside the tree", async () => {
	// Arrange
	const { router } = await open("?step=raise");
	await pill("Change step raise");
	const canvas = document.querySelector("[data-slot=scroll-area]");
	if (canvas === null) throw new Error("no canvas");

	// Act
	await userEvent.click(canvas);

	// Assert
	expect(router.state.location.search).toEqual({});
});

test("draws a loop until with its test, limit and what it gives", async () => {
	// Act
	await open();

	// Assert
	const frame = await pill("Loop until raise-loop");
	for (const text of [
		"solve.is_feasible",
		"is true",
		"10",
		"stop",
		"solve.network",
	])
		expect(within(frame).getByText(text)).toBeVisible();
	expect(
		within(frame).getByRole("treeitem", { name: "Solve step solve" }),
	).toBeVisible();
	expect(
		within(frame).getByRole("treeitem", { name: "Change step raise" }),
	).toBeVisible();
	expect(
		within(frame).queryByRole("treeitem", { name: "Save step save" }),
	).toBeNull();
});

test("draws a for each over its list", async () => {
	// Arrange
	serveSteps([
		{
			kind: "for_each",
			id: "years",
			items: { $output: "list-years" },
			body: [{ kind: "step", id: "solve", step: "workflow.solve" }],
		},
	]);

	// Act
	await open();

	// Assert
	const frame = await pill("For each years");
	expect(within(frame).getByText("item")).toBeVisible();
	expect(within(frame).getByText("in")).toBeVisible();
	expect(within(frame).getByText("list-years")).toBeVisible();
	expect(
		within(frame).getByRole("treeitem", { name: "Solve step solve" }),
	).toBeVisible();
});

test("draws an If with its Then and Otherwise steps", async () => {
	// Arrange
	serveSteps([
		conditionNode(
			"if-cheap",
			{ $compare: { left: { $var: "gas_price" }, operator: "<", right: 50 } },
			[{ kind: "step", id: "solve", step: "workflow.solve" }],
		),
	]);

	// Act
	await open();

	// Assert
	const frame = await pill("If if-cheap");
	expect(
		within(frame).getByRole("button", {
			name: /^Condition of if-cheap: .*gas_price/,
		}),
	).toBeVisible();
	expect(
		within(frame).getByRole("combobox", {
			name: "How condition of if-cheap compares",
		}),
	).toHaveTextContent("<");
	expect(
		within(frame).getByRole("button", {
			name: "What condition of if-cheap compares with",
		}),
	).toHaveTextContent("50");
	expect(within(frame).getByText("Then")).toBeVisible();
	expect(within(frame).getByText("Otherwise")).toBeVisible();
	expect(
		within(frame).getByRole("treeitem", { name: "Solve step solve" }),
	).toBeVisible();
});

const TWO_TESTS: WorkflowForm["steps"] = [
	{
		kind: "loop_until",
		id: "twice",
		max_passes: 3,
		on_limit: "stop",
		body: [
			{ kind: "step", id: "solve", step: "workflow.solve" },
			{
				kind: "finished_when",
				condition: { $output: "solve", attributes: ["is_feasible"] },
				value: { $output: "solve", attributes: ["network"] },
			},
			{ kind: "step", id: "raise", step: "workflow.change" },
			{
				kind: "finished_when",
				condition: { $var: "enough" },
				value: { $output: "raise" },
			},
		],
	},
];

test("draws every test of a loop until in order, each with what it gives", async () => {
	// Arrange
	serveSteps(TWO_TESTS);

	// Act
	await open();

	// Assert
	const frame = await pill("Loop until twice");
	const header = frame.firstElementChild?.textContent ?? "";
	const order = ["solve.is_feasible", "solve.network", "enough", "raise"].map(
		(text) => header.indexOf(text),
	);
	expect(order.every((at) => at >= 0)).toBe(true);
	expect(order).toEqual([...order].sort((x, y) => x - y));
});

test.each([
	[1, "pass, then"],
	[3, "passes, then"],
	[{ $var: "most" }, "passes, then"],
])("counts the passes of a loop limited to %j", async (max, words) => {
	// Arrange
	serveSteps([
		{ ...TWO_TESTS[0], max_passes: max } as WorkflowForm["steps"][0],
	]);

	// Act
	await open();

	// Assert
	expect(within(await pill("Loop until twice")).getByText(words)).toBeVisible();
});

test("draws the start a for each names", async () => {
	// Arrange
	serveSteps([
		{ kind: "step", id: "load", step: "workflow.load", input: { $var: "b" } },
		{
			kind: "for_each",
			id: "years",
			start: { $output: "load" },
			items: { $output: "list-years" },
			body: [{ kind: "step", id: "solve", step: "workflow.solve" }],
		},
	]);

	// Act
	await open();

	// Assert
	const frame = await pill("For each years");
	expect(within(frame).getByText("starting from")).toBeVisible();
	expect(within(frame).getAllByText("load")[0]).toBeVisible();
});

const LONG_EXPRESSION = `sum(${"generator.marginal_cost * generator.p + ".repeat(12)}0)`;

test("draws a frame nested in a frame", async () => {
	// Arrange
	serveSteps([
		{
			kind: "loop_until",
			id: "outer",
			max_passes: 3,
			on_limit: "continue",
			body: [
				{
					kind: "for_each",
					id: "inner",
					items: null,
					body: [
						{ kind: "step", id: "solve", step: "workflow.solve" },
						{
							kind: "step",
							id: "cost",
							step: "workflow.calculate",
							keywords: { expression: LONG_EXPRESSION },
						},
					],
				},
			],
		},
	]);

	// Act
	await open();

	// Assert
	const outer = await pill("Loop until outer");
	expect(within(outer).getByText("carry on")).toBeVisible();
	const inner = within(outer).getByRole("treeitem", { name: "For each inner" });
	expect(
		within(inner).getByRole("treeitem", { name: "Solve step solve" }),
	).toBeVisible();
	const chip = within(inner).getByRole("button", { name: "Expression" });
	expect(chip).toHaveTextContent(LONG_EXPRESSION);
	expect(chip).not.toHaveClass("whitespace-nowrap");
	expect(chip).toHaveClass("max-w-full", "wrap-anywhere");
});

test("selects a frame", async () => {
	// Arrange
	const { router } = await open();

	// Act
	await userEvent.click(
		within(await pill("Loop until raise-loop")).getByText("Loop until"),
	);

	// Assert
	expect(router.state.location.search).toEqual({ step: "raise-loop" });
	expect(await pill("Loop until raise-loop")).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(await pill("Solve step solve")).toHaveAttribute(
		"aria-selected",
		"false",
	);
});

test("holds one tab stop and moves through the steps with the arrow keys", async () => {
	// Arrange
	const { router } = await open();
	await pill("Save step save");
	const stops = () =>
		screen
			.getAllByRole("treeitem")
			.filter((item) => item.getAttribute("tabindex") === "0");
	expect(stops()).toHaveLength(1);

	// Act
	act(() => stops()[0]?.focus());
	const first = document.activeElement;
	await userEvent.keyboard("{ArrowDown}");
	const second = document.activeElement;
	await userEvent.keyboard("{ArrowDown}");
	const third = document.activeElement;
	await userEvent.keyboard("{ArrowUp}");
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(first).toBe(await pill("Load step load"));
	expect(second).toBe(await pill("Loop until raise-loop"));
	expect(third).toBe(await pill("Solve step solve"));
	expect(router.state.location.search).toEqual({ step: "raise-loop" });
	expect(stops()).toEqual([await pill("Loop until raise-loop")]);
});

test("keeps a tab stop on the folded frame around the selected step", async () => {
	// Arrange
	await open("?step=raise");
	await pill("Change step raise");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));

	// Assert
	await waitFor(() =>
		expect(
			screen
				.getAllByRole("treeitem")
				.filter((item) => item.getAttribute("tabindex") === "0"),
		).toEqual([
			screen.getByRole("treeitem", { name: "Loop until raise-loop" }),
		]),
	);
});

test("leaves the drag handles' roles and tab order to the tree", async () => {
	// Arrange
	await open();
	const tree = await screen.findByRole("tree");
	await pill("Solve step solve");

	// Act
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});

	// Assert
	expect(tree.querySelectorAll("[aria-roledescription]")).toHaveLength(0);
	expect(tree.querySelectorAll("[role=button]")).toHaveLength(0);
	expect(
		tree.querySelectorAll("div[tabindex='0']:not([role=treeitem])"),
	).toHaveLength(0);
	expect(await pill("Solve step solve")).toHaveAccessibleDescription(
		"Drag with the pointer to move this step. Its menu moves it from the keyboard.",
	);
});

test("groups a frame's steps inside it", async () => {
	// Act
	await open();

	// Assert
	const frame = await pill("Loop until raise-loop");
	const group = within(frame).getByRole("group");
	expect(
		within(group).getByRole("treeitem", { name: "Solve step solve" }),
	).toBeVisible();
});

test("draws a loop that gives none as giving none", async () => {
	// Arrange
	serveSteps([
		{
			kind: "loop_until",
			id: "settle",
			max_passes: 3,
			on_limit: "stop",
			body: [
				{ kind: "finished_when", condition: { $var: "done" }, value: null },
			],
		},
	]);

	// Act
	await open();

	// Assert
	const frame = await pill("Loop until settle");
	expect(within(frame).getByText("none")).toBeVisible();
});

test("draws both optional network arguments of an extension step", async () => {
	// Arrange
	const optionalNetwork = (name: string) => ({
		name,
		type: { kind: "network_ref" as const, is_nullable: true },
		is_required: false,
		is_keyword_only: true,
		default: null,
	});
	server.use(
		getListWorkflowStepsMockHandler({
			items: [
				...WORKFLOW_STEPS,
				{
					name: "extra.copy",
					version: 1,
					label: "Copy",
					group: null,
					description: null,
					package: "tz-extra",
					is_editable: true,
					parameters: [
						optionalNetwork("source"),
						optionalNetwork("destination"),
					],
					output: { kind: "number", is_nullable: false },
				},
			],
		}),
	);
	serveSteps([
		{
			kind: "step",
			id: "copy",
			step: "extra.copy",
			keywords: {
				source: { project: "Demo", name: "from-here" },
				destination: { project: "Demo", name: "to-there" },
			},
		},
	]);

	// Act
	await open();

	// Assert
	const copy = await pill("Copy step copy");
	expect(within(copy).getByText("Demo / from-here")).toBeVisible();
	expect(within(copy).getByText("Demo / to-there")).toBeVisible();
});

const goneIn = (frame: HTMLElement) =>
	within(frame).queryAllByText("· needs a source").length;

const goneReads = (frame: HTMLElement) =>
	within(frame)
		.queryAllByText("· needs a source")
		.map((mark) => mark.parentElement?.firstChild?.textContent);

test("marks a loop's reads of a step or input that is gone", async () => {
	// Arrange
	serveSteps([
		{
			kind: "loop_until",
			id: "raise-loop",
			max_passes: { $var: "limit" },
			on_limit: "stop",
			body: [
				{ kind: "step", id: "solve", step: "workflow.solve" },
				{
					kind: "finished_when",
					condition: {
						$compare: { left: { $pass_number: {} }, operator: ">=", right: 3 },
					},
					value: { $output: "gone" },
				},
				{
					kind: "finished_when",
					condition: { $output: "solve", attributes: ["is_feasible"] },
					value: { $output: "solve", attributes: ["network"] },
				},
			],
		},
	]);

	// Act
	await open();

	// Assert
	expect(goneReads(await pill("Loop until raise-loop"))).toEqual([
		"limit",
		"gone",
	]);
});

test("marks a for each's reads of a step or input that is gone", async () => {
	// Arrange
	serveSteps([
		{
			kind: "for_each",
			id: "years",
			items: { $output: "list-years" },
			start: { $var: "base" },
			body: [{ kind: "step", id: "solve", step: "workflow.solve" }],
		},
	]);

	// Act
	await open();

	// Assert
	expect(goneIn(await pill("For each years"))).toBe(2);
});

test("marks an If's read of an input that is gone", async () => {
	// Arrange
	serveSteps([
		conditionNode(
			"if-cheap",
			{ $compare: { left: { $var: "gas_price" }, operator: "<", right: 50 } },
			[{ kind: "step", id: "solve", step: "workflow.solve" }],
		),
	]);

	// Act
	await open();

	// Assert
	expect(goneIn(await pill("If if-cheap"))).toBe(1);
});
