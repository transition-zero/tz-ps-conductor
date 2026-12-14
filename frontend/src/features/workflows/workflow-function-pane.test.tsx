import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import {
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
	typeIn,
} from "@/test/workflows";

const STORED = storedWorkflow("top-up-gas", TOP_UP_GAS, 2);

const OLD = storedWorkflow("top-up-gas", TOP_UP_GAS, 1);

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/top-up-gas?tab=step&function=add-gas${search}`,
	});

const pane = async () => within(await screen.findByRole("tabpanel"));

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["top-up-gas"]?.stored?.form;

const draftFunction = (name = "add-gas") =>
	draftForm()?.functions?.find((held) => held.name === name);

const replaceText = async (box: HTMLElement, text: string) => {
	box.focus();
	(box as HTMLInputElement).select();
	await typeIn(box, text);
};

beforeEach(() => {
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	server.use(
		getGetWorkflowMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") ===
			OLD.version.version_id
				? OLD
				: STORED,
		),
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
});

test("shows a function's name, parameters, return and uses", async () => {
	// Act
	await open();

	// Assert
	const shown = await pane();
	expect(
		await shown.findByRole("heading", { name: /^Function\s*add-gas$/ }),
	).toBeVisible();
	expect(shown.getByRole("textbox", { name: "Name" })).toHaveValue("add-gas");
	expect(shown.getByRole("textbox", { name: "Name of net" })).toHaveValue(
		"net",
	);
	expect(
		shown.getByRole("combobox", { name: "Type of net" }),
	).toHaveTextContent("Network");
	expect(shown.getByRole("textbox", { name: "Name of mw" })).toHaveValue("mw");
	expect(shown.getByRole("combobox", { name: "Type of mw" })).toHaveTextContent(
		"Number",
	);
	expect(
		shown.getByRole("button", { name: "Choose what add-gas gives" }),
	).toHaveTextContent("the network after add-gas-change");
	expect(shown.getByText("head-start · top-up-loop › top-up")).toBeVisible();
});

test("offers Remove on a value parameter and not on the network", async () => {
	// Act
	await open();

	// Assert
	const shown = await pane();
	await shown.findByRole("textbox", { name: "Name of net" });
	expect(shown.getByRole("button", { name: "Remove mw" })).toBeVisible();
	expect(shown.queryByRole("button", { name: "Remove net" })).toBeNull();
});

test("renames a function and each call of it", async () => {
	// Arrange
	const sent: WorkflowForm[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			sent.push(body.workflow);
			const saved = storedWorkflow("top-up-gas", body.workflow, 3);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);
	const { router } = await open();

	// Act
	await replaceText(
		await (await pane()).findByRole("textbox", { name: "Name" }),
		"gas-top-up{Enter}",
	);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty(
			"function",
			"gas-top-up",
		),
	);
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.functions?.map((held) => held.name)).toEqual(["gas-top-up"]);
	expect(sent[0]?.steps[1]).toMatchObject({ function: "gas-top-up" });
	expect(sent[0]?.steps[2]).toMatchObject({
		body: [{}, {}, { function: "gas-top-up" }],
	});
});

test("refuses a function name the workflow holds", async () => {
	// Arrange
	await open();
	const name = await (await pane()).findByRole("textbox", { name: "Name" });

	// Act
	await replaceText(name, "top-up-gas{Enter}");

	// Assert
	expect(name).toHaveAccessibleDescription(
		"In the generated code, top-up-gas would name both this function and the workflow.",
	);
	expect(name).toHaveAttribute("aria-invalid", "true");
	expect(draftForm()).toBeUndefined();
});

test("refuses a function name a parameter holds", async () => {
	// Arrange
	await open();
	const name = await (await pane()).findByRole("textbox", { name: "Name" });

	// Act
	await replaceText(name, "mw{Enter}");

	// Assert
	expect(name).toHaveAccessibleDescription(
		"In the generated code, mw would name both this function and a parameter of add-gas.",
	);
	expect(draftForm()).toBeUndefined();
});

test("refuses a parameter name a function holds", async () => {
	// Arrange
	await open();
	const name = await (await pane()).findByRole("textbox", {
		name: "Name of mw",
	});

	// Act
	await replaceText(name, "add_gas{Enter}");

	// Assert
	expect(name).toHaveAccessibleDescription(
		"In the generated code, add_gas would name both this parameter and the function add-gas.",
	);
	expect(draftForm()).toBeUndefined();
});

test("refuses a function name a step's output holds", async () => {
	// Arrange
	await open();
	const name = await (await pane()).findByRole("textbox", { name: "Name" });

	// Act
	await replaceText(name, "load-output{Enter}");

	// Assert
	expect(name).toHaveAccessibleDescription(
		"In the generated code, load-output would name both this function and the step load.",
	);
	expect(draftForm()).toBeUndefined();
});

test("refuses a parameter name a step's output holds", async () => {
	// Arrange
	await open();
	const name = await (await pane()).findByRole("textbox", {
		name: "Name of mw",
	});

	// Act
	await replaceText(name, "load_output{Enter}");

	// Assert
	expect(name).toHaveAccessibleDescription(
		"In the generated code, load_output would name both this parameter and the step load.",
	);
	expect(draftForm()).toBeUndefined();
});

test("shows the next function's parameter without the last one's refused default", async () => {
	// Arrange
	const first = TOP_UP_GAS.functions?.[0];
	if (first === undefined) throw new Error("TOP_UP_GAS has a function");
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [
			first,
			{ ...first, name: "other-gas", steps: [], result: { $param: "net" } },
		],
	};
	server.use(getGetWorkflowMockHandler(storedWorkflow("top-up-gas", form, 2)));
	const { router } = await open();
	const box = await (await pane()).findByRole("textbox", {
		name: "Default of mw",
	});
	await typeIn(box, "abc{Enter}");
	expect(await screen.findByText("Enter a number.")).toBeVisible();

	// Act
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "top-up-gas" },
		search: { tab: "step", function: "other-gas" },
	});

	// Assert
	await screen.findByRole("heading", { name: /^Function\s*other-gas$/ });
	expect(
		(await pane()).getByRole("textbox", { name: "Default of mw" }),
	).toHaveValue("");
	expect(screen.queryByText("Enter a number.")).toBeNull();
});

test("adds a parameter", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Add a parameter" }),
	);

	// Assert
	const shown = await pane();
	expect(
		await shown.findByRole("textbox", { name: "Name of value" }),
	).toHaveValue("value");
	expect(
		shown.getByRole("combobox", { name: "Type of value" }),
	).toHaveTextContent("Number");
	expect(draftFunction()?.parameters).toEqual([
		{ name: "net", type: "Network" },
		{ name: "mw", type: "float" },
		{ name: "value", type: "float" },
	]);
});

test("offers the server's parameter types", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen(
		await (await pane()).findByRole("combobox", { name: "Type of mw" }),
	);

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual(["Network", "Text", "Whole number", "Number", "True or false"]);
});

test("forgets the selected function once an undo removes its name", async () => {
	// Arrange
	const { router } = await open();
	await replaceText(
		await (await pane()).findByRole("textbox", { name: "Name" }),
		"gas-top-up{Enter}",
	);
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty(
			"function",
			"gas-top-up",
		),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("function"),
	);
	expect(draftForm() ?? TOP_UP_GAS).toEqual(TOP_UP_GAS);
});

test("renames a parameter and undoes it in one step", async () => {
	// Arrange
	await open();
	await replaceText(
		await (await pane()).findByRole("textbox", { name: "Name of mw" }),
		"amount{Enter}",
	);
	await waitFor(() =>
		expect(draftFunction()?.parameters[1]?.name).toBe("amount"),
	);
	expect(draftFunction()?.steps[0]).toMatchObject({
		keywords: { p_nom: { $add: { $param: "amount" } } },
	});
	expect(draftForm()?.steps[1]).toMatchObject({ arguments: { amount: 10 } });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(
		await (await pane()).findByRole("textbox", { name: "Name of mw" }),
	).toHaveValue("mw");
	expect(draftForm() ?? TOP_UP_GAS).toEqual(TOP_UP_GAS);
});

test("says which step still reads a parameter it will not remove", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Remove mw" }),
	);

	// Assert
	expect(
		await (await pane()).findByText(
			"mw cannot be removed: add-gas-change reads it.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("says a step still reads a parameter when it is named for the function", async () => {
	// Arrange
	const [step] = TOP_UP_GAS.functions?.[0]?.steps ?? [];
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: (TOP_UP_GAS.functions ?? []).map((held) => ({
			...held,
			steps: step === undefined ? [] : [{ ...step, id: "add-gas" }],
			result: { $output: "add-gas" },
		})),
	};
	server.use(getGetWorkflowMockHandler(storedWorkflow("top-up-gas", form, 2)));
	await open();

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Remove mw" }),
	);

	// Assert
	expect(
		await (await pane()).findByText("mw cannot be removed: add-gas reads it."),
	).toBeVisible();
});

test("sets a parameter's default", async () => {
	// Arrange
	await open();
	const box = await (await pane()).findByRole("textbox", {
		name: "Default of mw",
	});
	expect(box).toHaveAttribute("placeholder", "No default");

	// Act
	await typeIn(box, "5{Enter}");

	// Assert
	await waitFor(() =>
		expect(draftFunction()?.parameters[1]).toEqual({
			name: "mw",
			type: "float",
			default: 5,
		}),
	);
});

test("describes a refused default on its box", async () => {
	// Arrange
	await open();
	const box = await (await pane()).findByRole("textbox", {
		name: "Default of mw",
	});

	// Act
	await typeIn(box, "abc{Enter}");

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription("Enter a number."),
	);
	expect(box).toHaveAttribute("aria-invalid", "true");
});

test("drops a refused default once the parameter's type admits it", async () => {
	// Arrange
	await open();
	const shown = await pane();
	await pressOpen(await shown.findByRole("combobox", { name: "Type of mw" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "Whole number" }),
	);
	await typeIn(
		await shown.findByRole("textbox", { name: "Default of mw" }),
		"1.5{Enter}",
	);
	expect(await shown.findByText("Enter a whole number.")).toBeVisible();

	// Act
	await pressOpen(shown.getByRole("combobox", { name: "Type of mw" }));
	await userEvent.click(await screen.findByRole("option", { name: "Number" }));

	// Assert
	await waitFor(() =>
		expect(shown.queryByText("Enter a whole number.")).not.toBeInTheDocument(),
	);
});

test("drops a refused default once an undo changes the parameter's type", async () => {
	// Arrange
	await open();
	const shown = await pane();
	await pressOpen(await shown.findByRole("combobox", { name: "Type of mw" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "Whole number" }),
	);
	await typeIn(
		await shown.findByRole("textbox", { name: "Default of mw" }),
		"1.5{Enter}",
	);
	expect(await shown.findByText("Enter a whole number.")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(shown.queryByText("Enter a whole number.")).not.toBeInTheDocument(),
	);
});

test("chooses what the function gives", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", {
			name: "Choose what add-gas gives",
		}),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^net\s*a network$/ }),
	);

	// Assert
	await waitFor(() =>
		expect(draftFunction()?.result).toEqual({ $param: "net" }),
	);
	expect(
		(await pane()).getByRole("button", { name: "Choose what add-gas gives" }),
	).toHaveTextContent("net");
});

test("refuses to delete a function a call uses, and shows the calls", async () => {
	// Arrange
	const { router } = await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold top-up-loop" }),
	);

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete function" }),
	);

	// Assert
	expect(await screen.findByText("add-gas is still called")).toBeVisible();
	expect(
		screen.getByText("Remove its 2 call steps, then delete the function."),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Show the calls" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("step", "head-start"),
	);
	expect(router.state.location.search).not.toHaveProperty("function");
	expect(
		await screen.findByRole("treeitem", { name: "add-gas top-up" }),
	).toBeVisible();
});

test("deletes an unused function, and undoes it", async () => {
	// Arrange
	const { router } = await open();
	await userEvent.click(
		within(await screen.findByRole("group", { name: "Functions" })).getByRole(
			"button",
			{ name: "New function" },
		),
	);
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("function", "function"),
	);

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Delete function" }),
	);

	// Assert
	await waitFor(() =>
		expect(draftForm()?.functions?.map((held) => held.name)).toEqual([
			"add-gas",
		]),
	);
	expect(router.state.location.search).not.toHaveProperty("function");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(draftForm()?.functions?.map((held) => held.name)).toEqual([
			"add-gas",
			"function",
		]),
	);
});

test("ends with no changes when the only function edit is undone", async () => {
	// Arrange
	await open();
	await replaceText(
		await (await pane()).findByRole("textbox", { name: "Name" }),
		"gas-top-up{Enter}",
	);
	expect(await screen.findByText(/Unsaved/)).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() => expect(screen.queryByText(/Unsaved/)).toBeNull());
	expect(draftForm() ?? TOP_UP_GAS).toEqual(TOP_UP_GAS);
});

test("marks the field a refusal names", async () => {
	// Arrange
	const message = "mw is the name of a step's output.";
	server.use(
		getCheckWorkflowMockHandler({
			code: null,
			refusal: {
				message,
				location: "body.workflow.functions.0.parameters.1",
				step_id: null,
				parameter: null,
			},
			functions: null,
		}),
	);

	// Act
	await open();

	// Assert
	const box = await (await pane()).findByRole("textbox", {
		name: "Name of mw",
	});
	await waitFor(() => expect(box).toHaveAccessibleDescription(message));
	expect(box).toHaveAttribute("aria-invalid", "true");
});

test("disables every field in a version view", async () => {
	// Act
	await open(`&version=${OLD.version.version_id}`);

	// Assert
	const shown = await pane();
	expect(
		await shown.findByRole("heading", { name: /^Function\s*add-gas$/ }),
	).toBeVisible();
	for (const box of shown.getAllByRole("textbox")) expect(box).toBeDisabled();
	for (const box of shown.getAllByRole("combobox")) expect(box).toBeDisabled();
	expect(shown.queryByRole("button", { name: "Add a parameter" })).toBeNull();
	expect(shown.queryByRole("button", { name: "Remove mw" })).toBeNull();
	expect(shown.queryByRole("button", { name: "Delete function" })).toBeNull();
});

test("keeps the focus in a parameter's name whose Enter renames it", async () => {
	// Arrange
	await open();
	const shown = await pane();

	// Act
	await replaceText(
		await shown.findByRole("textbox", { name: "Name of mw" }),
		"amount{Enter}",
	);

	// Assert
	await waitFor(() =>
		expect(draftFunction()?.parameters[1]?.name).toBe("amount"),
	);
	expect(shown.getByRole("textbox", { name: "Name of amount" })).toHaveFocus();
});

test("keeps the focus in a default whose Enter sets it", async () => {
	// Arrange
	await open();
	const shown = await pane();

	// Act
	await typeIn(
		await shown.findByRole("textbox", { name: "Default of mw" }),
		"5{Enter}",
	);

	// Assert
	await waitFor(() =>
		expect(draftFunction()?.parameters[1]).toHaveProperty("default", 5),
	);
	expect(shown.getByRole("textbox", { name: "Default of mw" })).toHaveFocus();
});

test("keeps the focus in the function's name whose Enter renames it", async () => {
	// Arrange
	const { router } = await open();
	const shown = await pane();

	// Act
	await replaceText(
		await shown.findByRole("textbox", { name: "Name" }),
		"top{Enter}",
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("function", "top"),
	);
	expect(shown.getByRole("textbox", { name: "Name" })).toHaveFocus();
});

test("keeps a text default exactly, an empty one included", async () => {
	// Arrange
	const form: WorkflowForm = {
		...TOP_UP_GAS,
		functions: [
			{
				...(TOP_UP_GAS.functions?.[0] ?? { name: "", steps: [], result: null }),
				parameters: [
					{ name: "net", type: "Network" },
					{ name: "mw", type: "float" },
					{ name: "label", type: "str", default: "" },
					{ name: "note", type: "str", default: "x" },
				],
			},
		],
	};
	server.use(getGetWorkflowMockHandler(storedWorkflow("top-up-gas", form, 2)));
	await open();
	const shown = await pane();
	const label = await shown.findByRole("textbox", { name: "Default of label" });

	// Act
	label.focus();
	label.blur();
	await replaceText(
		shown.getByRole("textbox", { name: "Default of note" }),
		" two words {Enter}",
	);

	// Assert
	await waitFor(() =>
		expect(draftFunction()?.parameters[3]).toEqual({
			name: "note",
			type: "str",
			default: " two words ",
		}),
	);
	expect(draftFunction()?.parameters[2]).toEqual({
		name: "label",
		type: "str",
		default: "",
	});
});

test("names the function that holds a call in Used by", async () => {
	// Arrange
	const form: WorkflowForm = {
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
	};
	server.use(getGetWorkflowMockHandler(storedWorkflow("top-up-gas", form, 2)));

	// Act
	await open();

	// Assert
	expect(
		await (await pane()).findByText(
			"head-start · top-up-loop › top-up · outer › outer-add",
		),
	).toBeVisible();
});

test("marks Returns and the name for a refusal of each", async () => {
	// Arrange
	const onResult = "add-gas gives what it does not hold.";
	const onName = "add-gas names a step's import.";
	let answer = 0;
	server.use(
		getCheckWorkflowMockHandler(() => {
			answer += 1;
			return {
				code: null,
				refusal: {
					message: answer === 1 ? onResult : onName,
					location:
						answer === 1
							? "body.workflow.functions.0.result"
							: "body.workflow.functions.0.name",
					step_id: null,
					parameter: null,
				},
				functions: null,
			};
		}),
	);

	// Act
	await open();
	const shown = await pane();
	const returns = await shown.findByRole("button", {
		name: "Choose what add-gas gives",
	});
	await waitFor(() => expect(returns).toHaveAccessibleDescription(onResult));
	expect(returns).toHaveAttribute("aria-invalid", "true");
	await replaceText(
		shown.getByRole("textbox", { name: "Default of mw" }),
		"5{Enter}",
	);

	// Assert
	const name = shown.getByRole("textbox", { name: "Name" });
	await waitFor(() => expect(name).toHaveAccessibleDescription(onName));
	expect(name).toHaveAttribute("aria-invalid", "true");
});
