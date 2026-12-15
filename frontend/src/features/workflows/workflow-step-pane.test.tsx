import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListWorkflowStepsQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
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
	BOUNDED_STEP,
	conditionNode,
	DEMO_NETWORKS,
	EMPTY_WORKFLOW,
	EXTRA_STEPS,
	GENERATOR_HANDLERS,
	pressOpen,
	RAISE_GAS,
	storedWorkflow,
	typeIn,
	WORKFLOW_STEPS,
} from "@/test/workflows";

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
	expect(step.getByText("Net · reads loop input")).toBeVisible();
	expect(
		step.getByRole("button", { name: "Net: loop input" }),
	).toHaveTextContent("loop input");
	expect(step.getByLabelText("Component type")).toHaveValue("Generator");
	expect(step.getByLabelText("Name")).toHaveValue("gas");
	expect(step.getByLabelText("Amount of p_nom")).toHaveValue("20");
	expect(
		step.getByRole("button", { name: "add", pressed: true }),
	).toBeVisible();
});

test("takes one target of a Save at a time, as the server rules", async () => {
	// Arrange
	server.use(getListNetworksMockHandler({ items: DEMO_NETWORKS }));
	await open("save");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: "As new network" }),
	);
	await userEvent.type(
		await screen.findByPlaceholderText("Name the new network"),
		"fresh",
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use “fresh” as a new network" }),
	);

	// Assert
	expect(draftNode("save")).toMatchObject({
		keywords: { as_new_network: { project: "Demo", name: "fresh" } },
	});
	expect(
		(draftNode("save") as { keywords: object }).keywords,
	).not.toHaveProperty("as_new_version_of");

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: "As new version of" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ short-of-supply/ }),
	);

	// Assert
	expect((draftNode("save") as { keywords: object }).keywords).toEqual({
		as_new_version_of: { $var: "base" },
	});
});

test("opens a network parameter's picker from its label", async () => {
	// Arrange
	server.use(getListNetworksMockHandler({ items: DEMO_NETWORKS }));
	await open("save");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByText("As new network", { selector: "label" }),
	);

	// Assert
	expect(
		await screen.findByPlaceholderText("Name the new network"),
	).toBeVisible();
});

test("adds an input for a network rather than reuse one that pins a version", async () => {
	// Arrange
	const form = structuredClone(RAISE_GAS);
	form.variables[0] = {
		name: "base",
		type: "NetworkRef",
		framework: "pypsa",
		default: { project: "Demo", name: "short-of-supply", version_id: "v-7" },
	};
	const save = form.steps.find(
		(node) => node.kind === "step" && node.id === "save",
	);
	if (save?.kind !== "step") throw new Error("No save step");
	delete save.keywords;
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)),
		getListNetworksMockHandler({ items: DEMO_NETWORKS }),
	);
	await open("save");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "As new version of" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ short-of-supply/ }),
	);

	// Assert
	expect(draftNode("save")).toMatchObject({
		keywords: { as_new_version_of: { $var: "network" } },
	});
	expect(draftForm()?.variables.at(-1)).toEqual({
		name: "network",
		type: "NetworkRef",
		framework: "pypsa",
		default: { project: "Demo", name: "short-of-supply" },
	});
});

test("offers no input or reference for a new network, and refuses a name the project holds", async () => {
	// Arrange
	server.use(getListNetworksMockHandler({ items: DEMO_NETWORKS }));
	await open("save");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: "As new network" }),
	);
	await userEvent.type(
		await screen.findByPlaceholderText("Name the new network"),
		"other",
	);

	// Assert
	const choices = within(await screen.findByRole("listbox"));
	expect(choices.queryByText("Inputs")).toBeNull();
	expect(choices.queryByRole("option", { name: "base" })).toBeNull();
	expect(
		step.queryByRole("button", { name: /Read as new network from/ }),
	).toBeNull();
	expect(
		await screen.findByRole("option", { name: "other already exists" }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		screen.queryByRole("option", { name: "Use “other” as a new network" }),
	).toBeNull();
});

test("lists every parameter, including those the sentence leaves out", async () => {
	// Act
	await open("save");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("button", { name: "Choose what net reads" }),
	).toBeVisible();
	expect(
		step.getByRole("button", { name: "As new version of: base" }),
	).toBeVisible();
	expect(step.getByRole("button", { name: "As new network" })).toBeVisible();
	expect(step.getByLabelText("Title")).toHaveValue("");
	expect(step.getByLabelText("Title")).toHaveAttribute(
		"placeholder",
		"workflow save",
	);
});

test.each([
	["a frame", "raise-loop", "Finished when", []],
	["a step the catalog lacks", "odd", "size", ["Delete step"]],
])("offers no field to edit for %s", async (_, id, label, buttons) => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: [
					...RAISE_GAS.steps,
					{ kind: "step", id: "odd", step: "extra.odd", keywords: { size: 3 } },
				],
			}),
		),
	);

	// Act
	await open(id);

	// Assert
	const step = await pane();
	await step.findByLabelText(label);
	for (const field of step.getAllByRole("textbox"))
		expect(field).toHaveAttribute("readonly");
	expect(
		step
			.queryAllByRole("button")
			.filter((each) => each.dataset.slot !== "editable-preview")
			.map((each) => each.textContent),
	).toEqual(buttons);
});

test("deletes a step the catalog lacks", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{ kind: "step", id: "odd", step: "extra.odd", keywords: { size: 3 } },
	]);
	const { router } = await open("odd");
	const button = await (await pane()).findByRole("button", {
		name: "Delete step",
	});
	await expect.poll(() => button.hasAttribute("disabled")).toBe(false);

	// Act
	await userEvent.click(button);

	// Assert
	await expect.poll(() => draftNode("odd")).toBeUndefined();
	expect(draftNode("load")).toBeDefined();
	expect(router.state.location.search).not.toHaveProperty("step");
});

test("offers no delete while the catalog cannot be read", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler(() => {
			throw HttpResponse.json({ detail: "down" }, { status: 500 });
		}),
	);

	// Act
	const { queryClient } = await open("load");
	await expect
		.poll(
			() => queryClient.getQueryState(getListWorkflowStepsQueryKey())?.status,
		)
		.toBe("error");

	// Assert
	expect(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	).toBeDisabled();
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

test("shows a step the catalog lacks with its input and keywords as written", async () => {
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
	await open("odd");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("heading", { name: /^extra\.odd\s*odd$/ }),
	).toBeVisible();
	expect(step.getByLabelText("Input")).toHaveValue("base");
	expect(step.getByLabelText("size")).toHaveValue("3");
});

test("shows a keyword the step does not declare", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "step",
						id: "solve",
						step: "workflow.solve",
						keywords: { threads: 4 },
					},
				],
			}),
		),
	);

	// Act
	await open("solve");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("threads")).toHaveValue("4");
});

test("shows the version a network reference is pinned to", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "step",
						id: "load",
						step: "workflow.load",
						input: { project: "Demo", name: "base", version_id: "v-7" },
					},
				],
			}),
		),
	);

	// Act
	await open("load");

	// Assert
	const step = await pane();
	expect(
		await step.findByRole("button", { name: "Version" }),
	).toHaveTextContent("Demo / base · version v-7");
});

test("shows an explicit null keyword as none", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "step",
						id: "save",
						step: "workflow.save",
						keywords: { title: null },
					},
				],
			}),
		),
	);

	// Act
	await open("save");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("Title")).toHaveAttribute(
		"placeholder",
		"none",
	);
});

const serveExtra = (steps: WorkflowForm["steps"]) =>
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		}),
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", { ...EMPTY_WORKFLOW("raise-gas"), steps }),
		),
	);

test("shows an explicit null input as none", async () => {
	// Arrange
	serveExtra([{ kind: "step", id: "cap", step: "extra.capped", input: null }]);

	// Act
	await open("cap");

	// Assert
	expect(await (await pane()).findByLabelText("Limit")).toHaveAttribute(
		"placeholder",
		"none",
	);
});

test("shows an explicit null input of a step the catalog lacks as none", async () => {
	// Arrange
	serveExtra([{ kind: "step", id: "cap", step: "extra.odd", input: null }]);

	// Act
	await open("cap");

	// Assert
	expect(await (await pane()).findByLabelText("Input")).toHaveValue("none");
});

test("shows an omitted parameter named like an inherited property as unset", async () => {
	// Arrange
	serveExtra([{ kind: "step", id: "guard", step: "extra.guarded" }]);

	// Act
	await open("guard");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("Constructor")).toHaveTextContent("yes");
});

test("writes an expression parameter's value and default as the canvas does", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "scale",
			step: "extra.scaled",
			keywords: { flag: true },
		},
	]);

	// Act
	await open("scale");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("Flag")).toHaveValue("True");
	expect(step.getByLabelText("Factor")).toHaveAttribute("placeholder", "1000");
});

test("writes an expression parameter's value and default as the dock does on the canvas", async () => {
	// Arrange
	serveExtra([
		{ kind: "step", id: "rated", step: "extra.rated" },
		{
			kind: "step",
			id: "scale",
			step: "extra.scaled",
			keywords: { flag: true },
		},
	]);

	// Act
	await open("scale");

	// Assert
	expect(
		await within(await canvasPill("Scaled step scale")).findByRole("button", {
			name: "Flag",
		}),
	).toHaveTextContent("True");
	expect(
		within(await canvasPill("Rated step rated")).getByRole("button", {
			name: "Rate",
		}),
	).toHaveTextContent("1000");
});

test("offers an expression parameter no turning into a reference, in the dock or on the canvas", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "scale",
			step: "extra.scaled",
			keywords: { factor: 2000, flag: true },
		},
	]);

	// Act
	await open("scale");

	// Assert
	const step = await pane();
	await step.findByLabelText("Factor");
	const canvas = await canvasPill("Scaled step scale");
	await within(canvas).findByRole("button", { name: "Factor" });
	expect(
		screen.queryAllByRole("button", { name: /^Read (factor|flag) from/ }),
	).toEqual([]);
});

test("shows an explicit empty string as empty text, not as the default", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "step",
						id: "save",
						step: "workflow.save",
						keywords: { title: "" },
					},
				],
			}),
		),
	);

	// Act
	await open("save");

	// Assert
	const title = await (await pane()).findByLabelText("Title");
	expect(title).toHaveValue("");
	expect(title).toHaveAttribute("placeholder", '""');
});

test("shows the values of a step whose first parameter is variadic", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "sum",
			step: "extra.combine",
			keywords: { values: [1, 2] },
		},
	]);

	// Act
	await open("sum");

	// Assert
	const step = await pane();
	expect(
		JSON.parse((await step.findByLabelText("Values")).textContent ?? ""),
	).toEqual([1, 2]);
	expect(step.getAllByRole("textbox")).toHaveLength(1);
});

test("shows every test of a loop until in order", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "loop_until",
						id: "twice",
						max_passes: 3,
						on_limit: "stop",
						body: [
							{
								kind: "finished_when",
								condition: { $var: "first" },
								value: { $var: "one" },
							},
							{
								kind: "finished_when",
								condition: { $var: "second" },
								value: { $var: "two" },
							},
						],
					},
				],
			}),
		),
	);

	// Act
	await open("twice");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("Finished when (1)")).toHaveValue("first");
	expect(step.getByLabelText("Gives (1)")).toHaveValue("one");
	expect(step.getByLabelText("Finished when (2)")).toHaveValue("second");
	expect(step.getByLabelText("Gives (2)")).toHaveValue("two");
});

test("shows the start a for each names", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "for_each",
						id: "years",
						start: { $output: "load" },
						items: { $output: "list-years" },
						body: [],
					},
				],
			}),
		),
	);

	// Act
	await open("years");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("Starting from")).toHaveValue("load");
	expect(step.getByLabelText("Items")).toHaveValue("list-years");
});

test("shows a loop that gives none as giving none", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...EMPTY_WORKFLOW("raise-gas"),
				steps: [
					{
						kind: "loop_until",
						id: "settle",
						max_passes: 3,
						on_limit: "stop",
						body: [
							{
								kind: "finished_when",
								condition: { $var: "done" },
								value: null,
							},
						],
					},
				],
			}),
		),
	);

	// Act
	await open("settle");

	// Assert
	expect(await (await pane()).findByLabelText("Gives")).toHaveValue("none");
});

test("keeps the line breaks of a text value", async () => {
	// Arrange
	const titled = JSON.parse(
		JSON.stringify(RAISE_GAS).replace(
			'"keywords":{"as_new_version_of":{"$var":"base"}}',
			'"keywords":{"as_new_version_of":{"$var":"base"},"title":"First line\\nSecond line"}',
		),
	) as WorkflowForm;
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", titled)));

	// Act
	await open("save");

	// Assert
	expect(await (await pane()).findByLabelText("Title")).toHaveValue(
		"First line\nSecond line",
	);
});

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

const draftNode = (id: string) => {
	const visit = (nodes: WorkflowForm["steps"]): unknown => {
		for (const node of nodes) {
			if (node.kind !== "finished_when" && node.id === id) return node;
			if ("body" in node) {
				const found = visit(node.body);
				if (found !== undefined) return found;
			}
		}
		return undefined;
	};
	return visit(draftForm()?.steps ?? []);
};

const canvasPill = (name: string) => screen.findByRole("treeitem", { name });

test("edits a parameter from the Step tab and the sentence follows", async () => {
	// Arrange
	await open("raise");
	const step = await pane();
	const field = await step.findByLabelText("Component type");

	// Act
	await userEvent.clear(field);
	await typeIn(field, "Link");

	// Assert
	expect(await canvasPill("Change step raise")).toHaveTextContent("Link");
	expect(draftNode("raise")).toMatchObject({
		keywords: { component_type: "Link" },
	});
});

test("typing into a field is one undo step", async () => {
	// Arrange
	await open("raise");
	const amount = await (await pane()).findByLabelText("Amount of p_nom");
	const raise = await canvasPill("Change step raise");
	await userEvent.clear(amount);

	// Act
	const shown: [string | null, string | null][] = [];
	for (const key of "200") {
		await typeIn(amount, key);
		shown.push([
			within(raise).getByRole("button", { name: "Amount of p_nom" })
				.textContent,
			amount.getAttribute("value"),
		]);
	}

	// Assert
	for (const [onCanvas, typed] of shown) expect(onCanvas).toBe(typed);
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
	expect(
		within(raise).getByRole("button", { name: "Amount of p_nom" }),
	).toHaveTextContent("200");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(
		within(await canvasPill("Change step raise")).getByRole("button", {
			name: "Amount of p_nom",
		}),
	).toHaveTextContent(/^20$/);
	expect(await (await pane()).findByLabelText("Amount of p_nom")).toHaveValue(
		"20",
	);
});

const serveRaise = (p_nom: WorkflowValue) => {
	const form = structuredClone(RAISE_GAS);
	const loop = form.steps[1];
	if (loop?.kind !== "loop_until") throw new Error("No loop");
	loop.body[2] = {
		kind: "step",
		id: "raise",
		step: "workflow.change",
		input: { $loop_input: {} },
		keywords: { component_type: "Generator", name: "gas", p_nom },
	};
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));
};

test.each([
	[{ $add: 1500 }, "1500"],
	[{ $set: true }, "true"],
	[{ $set: "extendable" }, "extendable"],
])("shows the amount %j as text that reads back as it", async (p_nom, text) => {
	// Arrange
	serveRaise(p_nom);

	// Act
	await open("raise");

	// Assert
	expect(await (await pane()).findByLabelText("Amount of p_nom")).toHaveValue(
		text,
	);
});

test.each([
	[{ $set: [1, 2] }, "[\n  1,\n  2\n]"],
	[{ $set: { a: 1 } }, '{\n  "a": 1\n}'],
])(
	"shows the amount %j as JSON rather than an empty box",
	async (p_nom, json) => {
		// Arrange
		serveRaise(p_nom);

		// Act
		await open("raise");

		// Assert
		expect(await (await pane()).findByLabelText("Amount of p_nom")).toHaveValue(
			json,
		);
	},
);

test("shows a number parameter set to text as JSON rather than an empty box", async () => {
	// Arrange
	serveExtra([
		{ kind: "step", id: "cap", step: "extra.capped", input: "Infinity" },
	]);

	// Act
	await open("cap");

	// Assert
	expect(await (await pane()).findByLabelText("Limit")).toHaveValue(
		'"Infinity"',
	);
});

test("keeps the focus in a number parameter's JSON box as what is typed becomes a number", async () => {
	// Arrange
	serveExtra([
		{ kind: "step", id: "cap", step: "extra.capped", input: "Infinity" },
	]);
	await open("cap");
	const box = await (await pane()).findByLabelText("Limit");

	// Act
	await userEvent.clear(box);
	await typeIn(box, "5");

	// Assert
	expect(box).toHaveFocus();
	expect(box).toHaveValue("5");
	expect(draftNode("cap")).toMatchObject({ input: 5 });
});

test("keeps the focus in an amount's JSON box as what is typed becomes a number", async () => {
	// Arrange
	server.use(...GENERATOR_HANDLERS);
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: [
					{
						kind: "step",
						id: "raise",
						step: "workflow.change",
						keywords: {
							component_type: "Generator",
							name: "gas",
							carrier: { $set: { a: 1 } },
						},
					},
				],
			}),
		),
	);
	await open("raise");
	const box = await (await pane()).findByLabelText("Amount of carrier");

	// Act
	await userEvent.clear(box);
	await typeIn(box, "5");

	// Assert
	expect(box).toHaveFocus();
	expect(box).toHaveValue("5");
	expect(draftNode("raise")).toMatchObject({
		keywords: { carrier: { $set: 5 } },
	});
});

test("edits an amount of thousands without regrouping it as it is typed", async () => {
	// Arrange
	serveRaise({ $add: 1500 });
	await open("raise");
	const amount = await (await pane()).findByLabelText("Amount of p_nom");

	// Act
	await typeIn(amount, "0");

	// Assert
	expect(amount).toHaveValue("15000");
	expect(draftNode("raise")).toMatchObject({
		keywords: { p_nom: { $add: 15000 } },
	});
});

test("shows an amount that reads an input as a reference", async () => {
	// Arrange
	serveRaise({ $scale: { $var: "gas_price" } });

	// Act
	await open("raise");

	// Assert
	expect(
		await (await pane()).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	).toBeVisible();
});

test("a fixed value chosen for an amount that reads an input starts empty", async () => {
	// Arrange
	serveRaise({ $scale: { $var: "gas_price" } });
	await open("raise");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);

	// Assert
	const amount = await (await pane()).findByRole("textbox", {
		name: "Amount of p_nom",
	});
	expect(amount).toHaveValue("");
	expect(amount).toHaveAttribute("inputmode", "decimal");
	expect(draftNode("raise")).toBeUndefined();
});

test("a fixed value chosen for an amount replaces its read only once a number is typed", async () => {
	// Arrange
	serveRaise({ $scale: { $var: "gas_price" } });
	await open("raise");
	await userEvent.click(
		await (await pane()).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);

	// Act
	await typeIn(
		await (await pane()).findByRole("textbox", { name: "Amount of p_nom" }),
		"5",
	);

	// Assert
	expect(draftNode("raise")).toMatchObject({
		keywords: { p_nom: { $scale: 5 } },
	});
});

test("a fixed value chosen for an amount and left empty keeps the read", async () => {
	// Arrange
	serveRaise({ $scale: { $var: "gas_price" } });
	await open("raise");
	await userEvent.click(
		await (await pane()).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);
	await (await pane()).findByRole("textbox", { name: "Amount of p_nom" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	const chip = await (await pane()).findByRole("button", {
		name: "Amount of p_nom: gas_price",
	});
	expect(chip).toBeVisible();
	await waitFor(() => expect(chip).toHaveFocus());
	expect(draftNode("raise")).toBeUndefined();
});

const chooseFixedAmount = async () => {
	serveRaise({ $scale: { $var: "gas_price" } });
	await open("raise");
	await userEvent.click(
		await (await pane()).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);
	return (await pane()).findByRole("textbox", { name: "Amount of p_nom" });
};

test("a fixed value chosen for an amount that reads takes the focus", async () => {
	// Act
	const amount = await chooseFixedAmount();

	// Assert
	await waitFor(() => expect(amount).toHaveFocus());
});

test("a fixed value left invalid restores the read and starts the next entry clean", async () => {
	// Arrange
	const amount = await chooseFixedAmount();
	await typeIn(amount, "-");
	expect(amount).toBeInvalid();

	// Act
	await userEvent.tab();

	// Assert
	const step = await pane();
	await userEvent.click(
		await step.findByRole("button", { name: "Amount of p_nom: gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);
	const again = await step.findByRole("textbox", { name: "Amount of p_nom" });
	expect(again).toHaveValue("");
	expect(again).toBeValid();
	expect(draftNode("raise")).toBeUndefined();
});

test("a fixed value typed after a read stays a number box through Escape", async () => {
	// Arrange
	const amount = await chooseFixedAmount();

	// Act
	await typeIn(amount, "7{Escape}");

	// Assert
	const step = await pane();
	const kept = step.getByRole("textbox", { name: "Amount of p_nom" });
	expect(kept.tagName).toBe("INPUT");
	expect(kept).toHaveValue("7");
	expect(draftNode("raise")).toMatchObject({
		keywords: { p_nom: { $scale: 7 } },
	});
});

test("a fixed value chosen after a read drops the amount typed before it", async () => {
	// Arrange
	serveRaise({ $add: 20 });
	await open("raise");
	await userEvent.click(
		await (await pane()).findByRole("button", {
			name: "Read amount of p_nom from…",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /gas_price/ }),
	);

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);

	// Assert
	expect(
		await (await pane()).findByRole("textbox", { name: "Amount of p_nom" }),
	).toHaveValue("");
});

test.each([
	[{ $set: 1 }, ["gas_price", "solve.objective"], ["base", "load", "solve"]],
	[{ $scale: 1 }, ["gas_price"], ["base", "load", "solve", "solve.objective"]],
])(
	"the amount %j offers as fitting only %j, not %j",
	async (p_nom, offered, withheld) => {
		// Arrange
		serveRaise(p_nom);
		await open("raise");
		const step = await pane();

		// Act
		await userEvent.click(
			await step.findByRole("button", { name: "Read amount of p_nom from…" }),
		);

		// Assert
		const menu = within(await screen.findByRole("dialog"));
		const named = menu
			.getAllByRole("option")
			.map((option) => option.querySelector("span")?.textContent);
		for (const name of offered) expect(named).toContain(name);
		for (const name of withheld) expect(named).not.toContain(name);
	},
);

test("keeps a change typed in the Step tab from taking a parameter's name", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "raise",
			step: "workflow.change",
			keywords: { component_type: "Generator", name: "gas", p_nom: 20 },
		},
	]);
	await open("raise");
	const attribute = await (await pane()).findByLabelText(
		"Attribute of the change of p_nom",
	);

	// Act
	await userEvent.clear(attribute);
	await typeIn(attribute, "name{Enter}");

	// Assert
	expect(draftNode("raise")).toBeUndefined();
	expect(screen.getByText("The step already sets name.")).toBeVisible();
	expect(attribute).toBeInvalid();
});

const serveTwoChanges = () =>
	serveExtra([
		{
			kind: "step",
			id: "raise",
			step: "workflow.change",
			keywords: {
				component_type: "Generator",
				name: "gas",
				p_nom: 20,
				marginal_cost: { $set: 1 },
			},
		},
	]);

test("shows the amount afresh when how it changes is chosen with the amount left blank", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "raise",
			step: "workflow.change",
			keywords: {
				component_type: "Generator",
				name: "gas",
				p_nom: { $add: 20 },
			},
		},
	]);
	await open("raise");
	const step = await pane();
	await userEvent.clear(await step.findByLabelText("Amount of p_nom"));

	// Act
	await userEvent.click(step.getByRole("button", { name: "set" }));

	// Assert
	expect(draftNode("raise")).toMatchObject({
		keywords: { p_nom: { $set: 20 } },
	});
	expect(step.getByLabelText("Amount of p_nom")).toHaveValue("20");
	expect(step.queryByText("Enter a number.")).toBeNull();
});

test("restores the attribute of a change left blank in the Step tab", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "raise",
			step: "workflow.change",
			keywords: { component_type: "Generator", name: "gas", p_nom: 20 },
		},
	]);
	await open("raise");
	const attribute = await (await pane()).findByLabelText(
		"Attribute of the change of p_nom",
	);

	// Act
	await userEvent.clear(attribute);
	await userEvent.tab();

	// Assert
	expect(attribute).toHaveValue("p_nom");
	expect(draftNode("raise")).toBeUndefined();
});

test("refuses an attribute another change in the Step tab sets", async () => {
	// Arrange
	serveTwoChanges();
	await open("raise");
	const attribute = await (await pane()).findByLabelText(
		"Attribute of the change of p_nom",
	);

	// Act
	await userEvent.clear(attribute);
	await typeIn(attribute, "marginal_cost{Enter}");

	// Assert
	expect(
		screen.getByText("The step already sets marginal_cost."),
	).toBeVisible();
	expect(attribute).toBeInvalid();
	expect(draftNode("raise")).toBeUndefined();
});

test("keeps an attribute being composed when Enter confirms the composition", async () => {
	// Arrange
	serveTwoChanges();
	await open("raise");
	const attribute = await (await pane()).findByLabelText(
		"Attribute of the change of p_nom",
	);
	await userEvent.clear(attribute);
	await typeIn(attribute, "p_max");

	// Act
	fireEvent.keyDown(attribute, { key: "Enter", isComposing: true });

	// Assert
	expect(draftNode("raise")).toBeUndefined();
	expect(attribute).toHaveFocus();
});

test("shows a change of an attribute named __proto__", async () => {
	// Arrange
	serveTwoChanges();
	await open("raise");
	const attribute = await (await pane()).findByLabelText(
		"Attribute of the change of p_nom",
	);

	// Act
	await userEvent.clear(attribute);
	await typeIn(attribute, "__proto__{Enter}");

	// Assert
	expect(
		await (await pane()).findByLabelText(
			"Attribute of the change of __proto__",
		),
	).not.toBeInvalid();
});

test("drops a refused attribute when another change step is selected", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "raise",
			step: "workflow.change",
			keywords: { component_type: "Generator", name: "gas", p_nom: 20 },
		},
		{
			kind: "step",
			id: "lower",
			step: "workflow.change",
			keywords: { component_type: "Generator", name: "gas", p_nom: 10 },
		},
	]);
	const { router } = await open("raise");
	const attribute = await (await pane()).findByLabelText(
		"Attribute of the change of p_nom",
	);
	await userEvent.clear(attribute);
	await typeIn(attribute, "class{Enter}");

	// Act
	await router.navigate({
		to: ".",
		search: (prev) => ({ ...prev, step: "lower" }),
	});

	// Assert
	await expect
		.poll(() => screen.queryByText("class is a Python keyword."))
		.toBeNull();
	expect(
		await (await pane()).findByLabelText("Attribute of the change of p_nom"),
	).toHaveValue("p_nom");
});

test.each([
	["id", "id is reserved for the step's id."],
	["class", "class is a Python keyword."],
	[
		"a-b",
		"Use letters, digits and underscores, starting with a letter or underscore.",
	],
])(
	"refuses %s as an attribute typed in the Step tab",
	async (typed, message) => {
		// Arrange
		serveExtra([
			{
				kind: "step",
				id: "raise",
				step: "workflow.change",
				keywords: { component_type: "Generator", name: "gas", p_nom: 20 },
			},
		]);
		await open("raise");
		const step = await pane();
		const attribute = await step.findByLabelText(
			"Attribute of the change of p_nom",
		);

		// Act
		await userEvent.clear(attribute);
		await typeIn(attribute, `${typed}{Enter}`);

		// Assert
		expect(step.getByText(message)).toBeVisible();
		expect(attribute).toBeInvalid();
		expect(draftNode("raise")).toBeUndefined();
	},
);

test.each([
	["add", "$add", 0],
	["scale", "$scale", 1],
])(
	"switching a set text to %s writes a number the field can change",
	async (word, operation, number) => {
		// Arrange
		server.use(...GENERATOR_HANDLERS);
		server.use(
			getGetWorkflowMockHandler(
				storedWorkflow("raise-gas", {
					...RAISE_GAS,
					steps: [
						{
							kind: "step",
							id: "raise",
							step: "workflow.change",
							keywords: {
								component_type: "Generator",
								name: "gas",
								carrier: { $set: "on" },
							},
						},
					],
				}),
			),
		);
		await open("raise");
		const step = await pane();

		// Act
		await userEvent.click(await step.findByRole("button", { name: word }));

		// Assert
		expect(draftNode("raise")).toMatchObject({
			keywords: { carrier: { [operation]: number } },
		});
		const amount = step.getByLabelText("Amount of carrier");
		expect(amount).toHaveValue(String(number));
		await userEvent.clear(amount);
		await typeIn(amount, "5");
		expect(draftNode("raise")).toMatchObject({
			keywords: { carrier: { [operation]: 5 } },
		});
	},
);

test.each([
	["$add", undefined, true],
	["$set", { $set: null }, false],
])(
	"clearing a %s amount in the Step tab writes %j",
	async (operation, written, asksForNumber) => {
		// Arrange
		serveRaise({ [operation]: 20 });
		await open("raise");
		const amount = await (await pane()).findByLabelText("Amount of p_nom");

		// Act
		await userEvent.clear(amount);

		// Assert
		expect(
			(draftNode("raise") as { keywords?: Record<string, unknown> } | undefined)
				?.keywords?.p_nom,
		).toEqual(written);
		expect(screen.queryByText("Enter a number.") !== null).toBe(asksForNumber);
	},
);

test("reads a bound's amount from an input in the Step tab", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, BOUNDED_STEP],
		}),
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: [
					RAISE_GAS.steps[0] as WorkflowStepNode,
					{
						kind: "step",
						id: "bounded",
						step: "extra.bounded",
						keywords: { bound: { $add: 5 } },
					},
				],
			}),
		),
	);
	await open("bounded");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: "Read amount of bound from…" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /gas_price/ }),
	);

	// Assert
	expect(step.queryByRole("button", { name: "Read bound from…" })).toBeNull();
	expect(draftNode("bounded")).toMatchObject({
		keywords: { bound: { $add: { $var: "gas_price" } } },
	});
	expect(
		await step.findByRole("button", { name: "Amount of bound: gas_price" }),
	).toBeVisible();
});

test("edits each change: how, amount and attribute", async () => {
	// Arrange
	server.use(...GENERATOR_HANDLERS);
	await open("raise");
	const step = await pane();

	// Act
	await userEvent.click(await step.findByRole("button", { name: "scale" }));
	const amount = step.getByLabelText("Amount of p_nom");
	await userEvent.clear(amount);
	await typeIn(amount, "1.1");
	await pressOpen(
		await step.findByRole("combobox", {
			name: "Attribute of the change of p_nom",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "marginal_cost" }),
	);

	// Assert
	expect(draftNode("raise")).toMatchObject({
		keywords: { marginal_cost: { $scale: 1.1 } },
	});
	expect(
		(draftNode("raise") as { keywords: object }).keywords,
	).not.toHaveProperty("p_nom");
});

test("reads a parameter through the reference menu from the Step tab", async () => {
	// Arrange
	await open("raise");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: "Read name from…" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^solve\.run_id/ }),
	);

	// Assert
	expect(
		await step.findByRole("button", { name: "Name: solve.run_id" }),
	).toBeVisible();
	expect(draftNode("raise")).toMatchObject({
		keywords: { name: { $output: "solve", attributes: ["run_id"] } },
	});
});

const serveTune = (keywords: Record<string, WorkflowValue> = {}) =>
	serveExtra([
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{ kind: "step", id: "tune", step: "extra.tune", keywords },
	]);

const tuneKeywords = () =>
	(draftNode("tune") as { keywords?: Record<string, unknown> } | undefined)
		?.keywords;

test("edits a mapping as rows", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const step = await pane();

	// Act
	await userEvent.click(await step.findByRole("button", { name: "Add a row" }));
	await typeIn(step.getByLabelText("Options, name 1"), "threads");
	await typeIn(step.getByLabelText("Options, value 1"), "4");

	// Assert
	expect(tuneKeywords()).toEqual({ options: { threads: 4 } });

	// Act
	await userEvent.click(
		step.getByRole("button", { name: "Remove row 1 of Options" }),
	);

	// Assert
	expect(tuneKeywords()).toEqual({ options: {} });
});

test("writes nothing for a value typed into a mapping row that has no name", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const step = await pane();
	await userEvent.click(await step.findByRole("button", { name: "Add a row" }));

	// Act
	await typeIn(step.getByLabelText("Options, value 1"), "4");

	// Assert
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
});

test("edits one row of a mapping and keeps the others' values as they were", async () => {
	// Arrange
	serveTune({ options: { threads: 1200, code: "001", on: true, mode: "x" } });
	await open("tune");
	const step = await pane();
	const mode = await step.findByLabelText("Options, value 4");

	// Act
	await userEvent.clear(mode);
	await typeIn(mode, "y");

	// Assert
	expect(step.getByLabelText("Options, value 1")).toHaveValue("1200");
	expect(step.getByLabelText("Options, value 2")).toHaveValue("001");
	expect(step.getByLabelText("Options, value 3")).toHaveValue("true");
	expect(tuneKeywords()).toEqual({
		options: { threads: 1200, code: "001", on: true, mode: "y" },
	});
});

// Types over the whole text in one input event, so the box is never empty.
const replaceIn = async (target: HTMLElement, text: string) => {
	target.focus();
	await userEvent.type(target, text, {
		skipClick: true,
		initialSelectionStart: 0,
		initialSelectionEnd: (target as HTMLInputElement).value.length,
	});
};

test.each([["a"], ["a "]])(
	"holds a row named %j like another row's, writing nothing until it is renamed",
	async (name) => {
		// Arrange
		serveTune({ options: { a: 1, b: 2, " c": 3 } });
		await open("tune");
		const step = await pane();
		const second = await step.findByLabelText("Options, name 2");

		// Act
		await replaceIn(second, name);

		// Assert
		expect(await step.findByText("Another row is named a.")).toBeVisible();
		expect(second).toBeInvalid();
		expect(step.getByLabelText("Options, value 2")).toHaveValue("2");
		expect(tuneKeywords()).toBeUndefined();

		// Act
		await replaceIn(second, "z");

		// Assert
		expect(step.queryByText("Another row is named a.")).toBeNull();
		expect(tuneKeywords()).toEqual({ options: { a: 1, z: 2, " c": 3 } });
	},
);

test("drops a row named like another when Undo restores the mapping", async () => {
	// Arrange
	serveTune({ options: { x: 1 } });
	await open("tune");
	const step = await pane();
	await userEvent.click(await step.findByRole("button", { name: "Add a row" }));
	await typeIn(step.getByLabelText("Options, value 2"), "1");
	await typeIn(step.getByLabelText("Options, name 2"), "y");
	await replaceIn(step.getByLabelText("Options, name 2"), "x");
	expect(await step.findByText("Another row is named x.")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(step.queryByText("Another row is named x.")).toBeNull(),
	);
	expect(step.queryByLabelText("Options, name 2")).toBeNull();
});

test("keeps a mapping's text value text when it is edited", async () => {
	// Arrange
	serveTune({ options: { code: "001" } });
	await open("tune");
	const step = await pane();
	const code = await step.findByLabelText("Options, value 1");

	// Act
	await replaceIn(code, "002");

	// Assert
	expect(tuneKeywords()).toEqual({ options: { code: "002" } });
});

test("edits a list", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const step = await pane();
	const adding = await step.findByLabelText("Add to Years");

	// Act
	await typeIn(adding, "2030{Enter}2040,");

	// Assert
	expect(tuneKeywords()).toEqual({ years: [2030, 2040] });

	// Act
	await userEvent.click(
		step.getByRole("button", { name: "Remove 2030 from Years" }),
	);

	// Assert
	expect(tuneKeywords()).toEqual({ years: [2040] });

	// Act
	await userEvent.click(
		step.getByRole("button", { name: "Remove 2040 from Years" }),
	);

	// Assert
	expect(tuneKeywords()).toEqual({ years: [] });
});

test("adds a text item as typed, commas and outer spaces too", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const step = await pane();

	// Act
	await typeIn(
		await step.findByLabelText("Add to Regions"),
		" north,south {Enter}",
	);

	// Assert
	expect(tuneKeywords()).toEqual({ regions: [" north,south "] });
});

test("reads a list's items as the type they are declared to be", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const step = await pane();

	// Act
	await typeIn(await step.findByLabelText("Add to Years"), "2030.7{Enter}");
	await typeIn(step.getByLabelText("Add to Years"), "lots{Enter}");

	// Assert
	expect(await step.findByText("Enter a number.")).toBeVisible();
	expect(tuneKeywords()).toEqual({ years: [2030] });

	// Act
	await pressOpen(step.getByRole("combobox", { name: "Add to Flags" }));
	await userEvent.click(await screen.findByRole("option", { name: "yes" }));
	await pressOpen(step.getByRole("combobox", { name: "Add to Modes" }));
	await userEvent.click(await screen.findByRole("option", { name: "slow" }));
	await typeIn(step.getByLabelText("Things"), '[[{{"id": "a"}]');

	// Assert
	expect(tuneKeywords()).toEqual({
		years: [2030],
		flags: [true],
		modes: ["slow"],
		things: [{ id: "a" }],
	});
});

test.each([
	["options", "Options", { threads: 4 }],
	["years", "Years", [2030]],
])("resets %s to its default by removing it", async (name, label, value) => {
	// Arrange
	serveTune({ [name]: value as WorkflowValue });
	await open("tune");
	const step = await pane();

	// Act
	await userEvent.click(
		await step.findByRole("button", { name: `Reset ${label} to default` }),
	);

	// Assert
	expect(tuneKeywords()).toBeUndefined();
	expect(
		step.queryByRole("button", { name: `Reset ${label} to default` }),
	).toBeNull();
});

test("edits a model of plain fields as its fields", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const step = await pane();

	// Act
	await typeIn(await step.findByLabelText("Bounds, low"), "1");
	await typeIn(step.getByLabelText("Bounds, high"), "9");

	// Assert
	expect(tuneKeywords()).toEqual({ bounds: { low: 1, high: 9 } });
});

test("edits other values as JSON, and refuses JSON it cannot read", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const field = await (await pane()).findByLabelText("Extra");

	// Act
	await typeIn(field, '{{"a": [[1]}');

	// Assert
	expect(tuneKeywords()).toEqual({ extra: { a: [1] } });

	// Act
	await typeIn(field, "x");

	// Assert
	expect(await screen.findByText("This is not valid JSON.")).toBeVisible();
	expect(tuneKeywords()).toEqual({ extra: { a: [1] } });
});

test("shows the value Undo restores in a JSON box left invalid", async () => {
	// Arrange
	serveTune({ extra: { a: 1 } });
	await open("tune");
	const field = await (await pane()).findByLabelText("Extra");
	await userEvent.clear(field);
	await typeIn(field, "[[2]");
	await typeIn(field, "x");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await expect.poll(() => tuneKeywords()).toBeUndefined();
	expect(field).toHaveValue(JSON.stringify({ a: 1 }, null, 2));
	expect(screen.queryByText("This is not valid JSON.")).toBeNull();
});

test("empties a JSON box left invalid when Undo unsets its value", async () => {
	// Arrange
	serveTune();
	await open("tune");
	const field = await (await pane()).findByLabelText("Extra");
	await typeIn(field, "[[2]");
	await typeIn(field, "x");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await expect.poll(() => tuneKeywords()).toBeUndefined();
	expect(field).toHaveValue("");
	expect(screen.queryByText("This is not valid JSON.")).toBeNull();
});

test("shows the number Undo restores in a box left invalid", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{ kind: "step", id: "cap", step: "extra.capped", input: 5 },
	]);
	await open("cap");
	const field = await (await pane()).findByLabelText("Limit");
	await userEvent.clear(field);
	await typeIn(field, "12");
	await typeIn(field, "e");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await expect.poll(() => draftNode("cap")).toBeUndefined();
	expect(field).toHaveValue("5");
	expect(screen.queryByText("Enter a number.")).toBeNull();
});

test("keeps a mapping's entry whose name is empty when another row changes", async () => {
	// Arrange
	serveTune({ options: { "": 1, x: 2 } });
	await open("tune");
	const value = await (await pane()).findByLabelText("Options, value 2");

	// Act
	await userEvent.clear(value);
	await typeIn(value, "3");

	// Assert
	expect(tuneKeywords()).toEqual({ options: { "": 1, x: 3 } });
});

test("deletes the step and clears the selection", async () => {
	// Arrange
	const { router } = await open("raise");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	await expect
		.poll(() => screen.queryByRole("treeitem", { name: "Change step raise" }))
		.toBeNull();
	expect(router.state.location.search).not.toHaveProperty("step");
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(await canvasPill("Change step raise")).toBeVisible();
});

test("marks the reads of a deleted step as needing a source", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: [
					...RAISE_GAS.steps.slice(0, 1),
					{
						kind: "step",
						id: "save",
						step: "workflow.save",
						input: { $output: "load" },
						keywords: { as_new_version_of: { $var: "base" } },
					},
				],
			}),
		),
	);
	await open("load");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	const save = await canvasPill("Save step save");
	expect(
		await within(save).findByRole("button", {
			name: "Net: needs a source; load is gone",
		}),
	).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(
		await within(save).findByRole("button", { name: "Net: load" }),
	).toBeVisible();
});

const loadChangeSolve = (): WorkflowForm["steps"] => [
	{ kind: "step", id: "load", step: "workflow.load", input: { $var: "base" } },
	{
		kind: "step",
		id: "raise",
		step: "workflow.change",
		keywords: { component_type: "Generator", name: "gas" },
	},
	{ kind: "step", id: "solve", step: "workflow.solve" },
];

test("points the step after a deleted one at it, so it needs a source", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", { ...RAISE_GAS, steps: loadChangeSolve() }),
		),
	);
	await open("raise");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	expect(draftNode("solve")).toEqual({
		kind: "step",
		id: "solve",
		step: "workflow.solve",
		input: { $output: "raise" },
	});
	expect(
		await within(await canvasPill("Solve step solve")).findByRole("button", {
			name: "Net: needs a source; raise is gone",
		}),
	).toBeVisible();
});

test("points a step the catalog lacks at the deleted step, so its source stays explicit", async () => {
	// Arrange
	serveExtra([
		...loadChangeSolve().slice(0, 2),
		{ kind: "step", id: "custom", step: "extra.missing" },
	]);
	await open("raise");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	await expect.poll(() => draftNode("raise")).toBeUndefined();
	expect(draftNode("custom")).toEqual({
		kind: "step",
		id: "custom",
		step: "extra.missing",
		input: { $output: "raise" },
	});
});

test("leaves the step after a deleted one alone when its first parameter is already given", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{
			kind: "step",
			id: "sum",
			step: "extra.combine",
			keywords: { values: [1, 2] },
		},
	]);
	await open("load");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	await expect.poll(() => draftNode("load")).toBeUndefined();
	expect(draftNode("sum")).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		keywords: { values: [1, 2] },
	});
});

test("refuses to delete a step a loop after it reads", async () => {
	// Arrange
	await open("load");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"load cannot be deleted: raise-loop after it reads it.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
	expect(await canvasPill("Load step load")).toBeVisible();
});

const solveThenCheck = (otherwise: WorkflowForm["steps"]) =>
	serveExtra([
		{
			kind: "step",
			id: "load",
			step: "workflow.load",
			input: { $var: "base" },
		},
		{ kind: "step", id: "solve", step: "workflow.solve" },
		conditionNode(
			"check",
			{ $compare: { left: { $var: "gas_price" }, operator: ">", right: 3 } },
			[
				{
					kind: "step",
					id: "save-a",
					step: "workflow.save",
					input: { $output: "load" },
					keywords: { as_new_network: "a" },
				},
			],
			otherwise,
		),
	]);

test("keeps the selection and says why when the latest draft refuses the deletion", async () => {
	// Arrange
	const [load, loop, save] = RAISE_GAS.steps;
	if (load === undefined || loop === undefined || save === undefined)
		throw new Error("No steps");
	const tweak: WorkflowStepNode = {
		kind: "step",
		id: "tweak",
		step: "workflow.change",
		input: { $output: "load" },
		keywords: { component_type: "Generator", name: "gas" },
	};
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: [load, tweak, save],
			}),
		),
	);
	const { edit } = useWorkflowDrafts.getState();
	useWorkflowDrafts.setState({
		edit: (project, name, slot, change, options) =>
			edit(
				project,
				name,
				slot,
				(current) => change({ ...current, steps: [load, tweak, loop, save] }),
				options,
			),
	});
	onTestFinished(() => {
		useWorkflowDrafts.setState({ edit });
	});
	await open("tweak");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"tweak cannot be deleted: raise-loop after it reads it.",
		),
	).toBeVisible();
	expect(
		(await pane()).getByRole("button", { name: "Delete step" }),
	).toBeVisible();
});

test("keeps the selection when the drafts apply no edit yet", async () => {
	// Arrange
	const { edit } = useWorkflowDrafts.getState();
	useWorkflowDrafts.setState({ edit: () => undefined });
	onTestFinished(() => {
		useWorkflowDrafts.setState({ edit });
	});
	const { router } = await open("raise");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	expect(router.state.location.search).toHaveProperty("step", "raise");
	expect(await canvasPill("Change step raise")).toBeVisible();
});

test("deletes a step before an If whose branches each name what they read", async () => {
	// Arrange
	solveThenCheck([
		{
			kind: "step",
			id: "save-b",
			step: "workflow.save",
			input: { $output: "load" },
			keywords: { as_new_network: "b" },
		},
	]);
	await open("solve");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	await expect.poll(() => draftNode("solve")).toBeUndefined();
	expect(draftNode("check")).toBeDefined();
});

test("refuses to delete a step an If after it gives on through an empty branch", async () => {
	// Arrange
	solveThenCheck([]);
	await open("solve");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"solve cannot be deleted: check after it reads it.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("keeps the focus in a text field as its last line break is deleted", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "raise",
			step: "workflow.change",
			keywords: { component_type: "Generator", name: "gas\nx" },
		},
	]);
	await open("raise");
	const field = await (await pane()).findByLabelText("Name");

	// Act
	await typeIn(field, "{End}{Backspace}{Backspace}");

	// Assert
	const shown = (await pane()).getByLabelText("Name");
	expect(shown).toHaveValue("gas");
	expect(shown).toHaveFocus();
});

test("writes a variadic first parameter's values under its name, cleared or not", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "sum",
			step: "extra.combine",
			keywords: { values: [1, 2] },
		},
	]);
	await open("sum");
	const field = await (await pane()).findByLabelText("Values");

	// Act
	await userEvent.clear(field);
	await typeIn(field, "[[3]");

	// Assert
	expect(draftNode("sum")).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		keywords: { values: [3] },
	});
});

test("reads a step anew in a draft discarded and made again under the same name", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		}),
	);
	const withSum = (sum: Partial<WorkflowStepNode>): WorkflowForm => ({
		...EMPTY_WORKFLOW("raise-gas"),
		steps: [{ kind: "step", id: "sum", step: "extra.combine", ...sum }],
	});
	const drafts = useWorkflowDrafts.getState();
	await drafts.create(
		"Demo",
		"raise-gas",
		withSum({ keywords: { values: [1, 2] } }),
	);
	const openDraft = () =>
		renderWithRouter({
			initialLocation:
				"/projects/Demo/workflows/raise-gas?draft=true&tab=step&step=sum",
		});
	const { unmount } = await openDraft();
	await (await pane()).findByLabelText("Values");
	unmount();
	await drafts.discard("Demo", "raise-gas", "draft");
	await drafts.create("Demo", "raise-gas", withSum({ input: [1, 2] }));
	await openDraft();
	const field = await (await pane()).findByLabelText("Values");

	// Act
	await userEvent.clear(field);
	await typeIn(field, "[[3]");

	// Assert
	expect(
		useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.draft?.form.steps,
	).toEqual([{ kind: "step", id: "sum", step: "extra.combine", input: [3] }]);
});

test("reads a step anew in a newer version that holds its first parameter by name", async () => {
	// Arrange
	serveExtra([
		{ kind: "step", id: "sum", step: "extra.combine", input: [1, 2] },
	]);
	const { unmount } = await open("sum");
	await (await pane()).findByLabelText("Values");
	unmount();
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow(
				"raise-gas",
				{
					...EMPTY_WORKFLOW("raise-gas"),
					steps: [
						{
							kind: "step",
							id: "sum",
							step: "extra.combine",
							keywords: { values: [1, 2] },
						},
					],
				},
				1,
				{
					version: {
						...storedWorkflow("raise-gas", null).version,
						version_id: "raise-gas-v2",
						version_number: 2,
					},
				},
			),
		),
	);
	await open("sum");
	const field = await (await pane()).findByLabelText("Values");

	// Act
	await userEvent.clear(field);
	await typeIn(field, "[[3]");

	// Assert
	expect(draftNode("sum")).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		keywords: { values: [3] },
	});
});

test("writes the input of a step another tab gave one, though it held its first parameter by name", async () => {
	// Arrange
	const sum = { kind: "step", id: "sum", step: "extra.combine" } as const;
	serveExtra([{ ...sum, keywords: { values: [1, 2] } }]);
	await open("sum");
	await (await pane()).findByLabelText("Values");
	useWorkflowDrafts
		.getState()
		.edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => ({ ...form, steps: [{ ...sum, input: [5] }] }),
			{
				base: {
					form: EMPTY_WORKFLOW("raise-gas"),
					baseVersionId: "raise-gas-v1",
				},
			},
		);
	const field = await (await pane()).findByDisplayValue(/5/);

	// Act
	await userEvent.clear(field);
	await typeIn(field, "[[3]");

	// Assert
	expect(draftNode("sum")).toEqual({ ...sum, input: [3] });
});

test("keeps a variadic first parameter under its name after it is cleared and the step is shown again", async () => {
	// Arrange
	serveExtra([
		{
			kind: "step",
			id: "sum",
			step: "extra.combine",
			keywords: { values: [1, 2] },
		},
		{ kind: "step", id: "cap", step: "extra.capped" },
	]);
	await open("sum");
	const field = await (await pane()).findByLabelText("Values");
	await userEvent.clear(field);

	// Act
	await userEvent.click(
		await screen.findByRole("treeitem", { name: /Capped/ }),
	);
	await userEvent.click(
		await screen.findByRole("treeitem", { name: /Combine/ }),
	);
	await typeIn(await (await pane()).findByLabelText("Values"), "[[3]");

	// Assert
	expect(draftNode("sum")).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		keywords: { values: [3] },
	});
});

const renameTo = async (from: string, text: string) => {
	await userEvent.click(
		await (await pane()).findByRole("button", { name: from }),
	);
	const box = await screen.findByRole("textbox", { name: "Step id" });
	box.focus();
	(box as HTMLInputElement).select();
	await typeIn(box, text);
};

test("renames a step and the reads of it follow", async () => {
	// Arrange
	const { router } = await open("solve");

	// Act
	await renameTo("solve", "run{Enter}");

	// Assert
	await expect.poll(() => draftNode("run")).toBeDefined();
	expect(draftNode("raise-loop")).toMatchObject({
		body: [
			{ id: "run" },
			{
				kind: "finished_when",
				condition: { $output: "run", attributes: ["is_feasible"] },
			},
			{ id: "raise" },
		],
	});
	expect(router.state.location.search).toMatchObject({ step: "run" });
	expect(
		await (await pane()).findByRole("heading", { name: /^Solve\s*run$/ }),
	).toBeVisible();
});

test("refuses an id the server cannot take", async () => {
	// Arrange
	await open("solve");

	// Act
	await renameTo("solve", "Run 1{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"Use lower-case letters, digits and single hyphens, starting with a letter.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("drops a refused rename's message when another step is selected", async () => {
	// Arrange
	await open("solve");
	await renameTo("solve", "Run 1{Enter}");
	await screen.findByText(
		"Use lower-case letters, digits and single hyphens, starting with a letter.",
	);

	// Act
	await userEvent.click(
		await screen.findByRole("treeitem", { name: "Change step raise" }),
	);

	// Assert
	expect(
		await (await pane()).findByRole("heading", { name: /^Change\s*raise$/ }),
	).toBeVisible();
	expect(
		screen.queryByText(
			"Use lower-case letters, digits and single hyphens, starting with a letter.",
		),
	).toBeNull();
});

test("refuses an id another step has", async () => {
	// Arrange
	await open("solve");

	// Act
	await renameTo("solve", "load{Enter}");

	// Assert
	expect(await screen.findByText("Another step is called load.")).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("refuses an id whose generated name an input has", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					...RAISE_GAS.variables,
					{ name: "seed_output", type: "float", default: 1 },
				],
			}),
		),
	);
	await open("solve");

	// Act
	await renameTo("solve", "seed{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"In the generated code, seed_output would name both this step and the input seed_output.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("takes a Python keyword as an id", async () => {
	// Arrange
	await open("solve");

	// Act
	await renameTo("solve", "if{Enter}");

	// Assert
	await expect.poll(() => draftNode("if")).toBeDefined();
});

test("drops a rename on Escape", async () => {
	// Arrange
	await open("solve");

	// Act
	await renameTo("solve", "run{Escape}");

	// Assert
	expect(
		await (await pane()).findByRole("heading", { name: /^Solve\s*solve$/ }),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("refuses an id a deleted step's reader still names", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: [
					{
						kind: "step",
						id: "load",
						step: "workflow.load",
						input: { $var: "base" },
					},
					{
						kind: "step",
						id: "load-2",
						step: "workflow.load",
						input: { $var: "base" },
					},
					{
						kind: "step",
						id: "save",
						step: "workflow.save",
						keywords: { as_new_version_of: { $var: "base" } },
					},
				],
			}),
		),
	);
	await open("load-2");
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete step" }),
	);
	await userEvent.click(await canvasPill("Load step load"));

	// Act
	await renameTo("load", "load-2{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"A step still reads the deleted step load-2. Choose another source for it first.",
		),
	).toBeVisible();
	expect(draftNode("load")).toBeDefined();
	expect(
		await within(await canvasPill("Save step save")).findByRole("button", {
			name: "Net: needs a source; load-2 is gone",
		}),
	).toBeVisible();
});

test("refuses an id whose generated name a loop test's read of the pass before has", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: RAISE_GAS.steps.map((node) =>
					node.kind === "loop_until"
						? {
								...node,
								body: node.body.map((held) =>
									held.kind === "finished_when"
										? {
												...held,
												condition: {
													$previous: {
														$output: "solve",
														attributes: ["output"],
													},
												},
											}
										: held,
								),
							}
						: node,
				),
			}),
		),
	);
	await open("raise");

	// Act
	await renameTo("raise", "previous-solve{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"In the generated code, previous_solve_output would name both this step and a value the test of raise-loop reads from the pass before.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("refuses a rename whose loop test's read of the pass before would take an input's name", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					...RAISE_GAS.variables,
					{ name: "previous_run_is_feasible", type: "bool", default: true },
				],
				steps: RAISE_GAS.steps.map((node) =>
					node.kind === "loop_until"
						? {
								...node,
								body: node.body.map((held) =>
									held.kind === "finished_when"
										? {
												...held,
												condition: {
													$previous: {
														$output: "solve",
														attributes: ["is_feasible"],
													},
												},
											}
										: held,
								),
							}
						: node,
				),
			}),
		),
	);
	await open("solve");

	// Act
	await renameTo("solve", "run{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"In the generated code, previous_run_is_feasible would name both this step and the input previous_run_is_feasible.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});
