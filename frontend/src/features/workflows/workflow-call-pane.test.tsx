import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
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
