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
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	typeIn,
} from "@/test/workflows";

const open = (step: string) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/top-up-gas?tab=step&step=${step}`,
	});

const pane = async () => within(await screen.findByRole("tabpanel"));

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["top-up-gas"]?.stored?.form;

beforeEach(() => {
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("top-up-gas", TOP_UP_GAS)),
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
});

test("shows a call's function, signature and arguments", async () => {
	// Act
	await open("head-start");

	// Assert
	const shown = await pane();
	expect(
		await shown.findByRole("heading", { name: /^add-gas\s*head-start$/ }),
	).toBeVisible();
	expect(
		shown.getByText("calls add-gas(net, mw: Number) → Network"),
	).toBeVisible();
	const labels = shown
		.getAllByText(/^(Net|Mw)$/)
		.map((label) => label.textContent);
	expect(labels).toEqual(["Net", "Mw"]);
	expect(shown.getByLabelText("Mw")).toHaveValue("10");
});

test("edits a call's argument", async () => {
	// Arrange
	await open("head-start");
	const box = await (await pane()).findByLabelText("Mw");
	box.focus();
	(box as HTMLInputElement).select();

	// Act
	await typeIn(box, "15");

	// Assert
	await waitFor(() =>
		expect(draftForm()?.steps[1]).toEqual({
			kind: "call",
			id: "head-start",
			function: "add-gas",
			arguments: { mw: 15 },
		}),
	);
});

test("opens the function from a call", async () => {
	// Arrange
	const { router } = await open("head-start");

	// Act
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "Edit function" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toHaveProperty("function", "add-gas"),
	);
	expect(router.state.location.search).not.toHaveProperty("step");
	expect(
		await (await pane()).findByRole("heading", {
			name: /^Function\s*add-gas$/,
		}),
	).toBeVisible();
});

test("shows the function's network as what a function's first step reads", async () => {
	// Act
	await open("add-gas-change");

	// Assert
	const shown = await pane();
	expect(await shown.findAllByText("Net · reads net")).not.toHaveLength(0);
	expect(shown.queryByText("Choose what it reads")).not.toBeInTheDocument();
});

test("refuses the id recorded for a step in a function", async () => {
	// Arrange
	await open("add-gas-change");
	await userEvent.click(
		await (await pane()).findByRole("button", { name: "add-gas-change" }),
	);
	const box = await screen.findByRole("textbox", { name: "Step id" });
	box.focus();
	(box as HTMLInputElement).select();

	// Act
	await typeIn(box, "recorded{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"A step in a function cannot be named recorded or output.",
		),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("names a call's argument as the function's parameter renamed since the last check", async () => {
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
	const { router } = await renderWithRouter({
		initialLocation:
			"/projects/Demo/workflows/top-up-gas?tab=step&function=add-gas",
	});
	const name = await (await pane()).findByRole("textbox", {
		name: "Name of mw",
	});
	name.focus();
	(name as HTMLInputElement).select();
	await typeIn(name, "power{Enter}");
	await waitFor(() =>
		expect(draftForm()?.steps[1]).toMatchObject({ arguments: { power: 10 } }),
	);
	await router.navigate({
		to: "/projects/$project/workflows/$workflow",
		params: { project: "Demo", workflow: "top-up-gas" },
		search: { tab: "step", step: "head-start" },
	});
	const box = await (await pane()).findByLabelText("Power");
	box.focus();
	(box as HTMLInputElement).select();

	// Act
	await typeIn(box, "15");
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.steps[1]).toMatchObject({ arguments: { power: 15 } });
	expect(sent[0]?.steps[1]).not.toHaveProperty("arguments.mw");
});

// Loads a second network, then gives the first by name to the call.
const NAMED_NETWORK: WorkflowForm = {
	...TOP_UP_GAS,
	variables: [
		...TOP_UP_GAS.variables,
		{ name: "other", type: "NetworkRef", framework: "pypsa" },
	],
	steps: [
		TOP_UP_GAS.steps[0] as WorkflowForm["steps"][number],
		{
			kind: "step",
			id: "load-other",
			step: "workflow.load",
			input: { $var: "other" },
		},
		{
			kind: "call",
			id: "head-start",
			function: "add-gas",
			arguments: { net: { $output: "load" }, mw: 10 },
		},
	],
};

test("shows the network a call gives by name, and changes it where it stands", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("top-up-gas", NAMED_NETWORK)),
	);
	await open("head-start");
	const shown = await pane();

	// Act
	await userEvent.click(
		await shown.findByRole("button", { name: "Net: load" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /load-other/ }),
	);

	// Assert
	await waitFor(() =>
		expect(draftForm()?.steps[2]).toEqual({
			kind: "call",
			id: "head-start",
			function: "add-gas",
			arguments: { net: { $output: "load-other" }, mw: 10 },
		}),
	);
});
