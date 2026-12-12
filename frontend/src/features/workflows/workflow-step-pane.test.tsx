import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { renderWithRouter, screen, within } from "@/test/render";
import { server } from "@/test/server";
import {
	EMPTY_WORKFLOW,
	EXTRA_STEPS,
	RAISE_GAS,
	storedWorkflow,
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
	expect(await step.findByLabelText("Version")).toHaveValue(
		"Demo / base · version v-7",
	);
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
	expect(await step.findByLabelText("Title")).toHaveValue("none");
	expect(step.getByLabelText("Net")).toHaveValue("");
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

test.each([
	["extra.capped", "Limit"],
	["extra.odd", "Input"],
])("shows an explicit null input of %s as none", async (name, label) => {
	// Arrange
	serveExtra([{ kind: "step", id: "cap", step: name, input: null }]);

	// Act
	await open("cap");

	// Assert
	expect(await (await pane()).findByLabelText(label)).toHaveValue("none");
});

test("shows an omitted parameter named like an inherited property as unset", async () => {
	// Arrange
	serveExtra([{ kind: "step", id: "guard", step: "extra.guarded" }]);

	// Act
	await open("guard");

	// Assert
	const step = await pane();
	expect(await step.findByLabelText("Constructor")).toHaveValue("");
	expect(step.getByLabelText("Constructor")).toHaveAttribute(
		"placeholder",
		"yes",
	);
});

test("shows an explicit empty string as a value, not as the default", async () => {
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
	expect(title).toHaveValue('""');
	expect(title).not.toHaveAttribute("placeholder");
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
	expect(await step.findByLabelText("Values")).toHaveValue("[1, 2]");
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
