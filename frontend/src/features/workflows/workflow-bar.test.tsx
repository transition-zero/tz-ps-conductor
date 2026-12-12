import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { EMPTY_WORKFLOW, RAISE_GAS, storedWorkflow } from "@/test/workflows";

const KEY = "conductor:workflow-drafts";

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const inputs = () => screen.findByRole("group", { name: "Inputs" });

const setGasPrice = (price: number) => (form: WorkflowForm) => ({
	...form,
	variables: form.variables.map((variable) =>
		variable.name === "gas_price" ? { ...variable, default: price } : variable,
	),
});

const editStored = (price: number) =>
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "stored", setGasPrice(price), {
				base: { form: RAISE_GAS, baseVersionId: "raise-gas-v1" },
			}),
	);

const editDraft = (price: number) =>
	act(() =>
		useWorkflowDrafts.getState().edit("Demo", "raise-gas", "draft", (form) => ({
			...form,
			variables: [{ name: "gas_price", type: "float", default: price }],
		})),
	);

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS)));
});

test("counts a stored workflow's changes once it is edited", async () => {
	// Arrange
	await open();
	await inputs();
	expect(screen.queryByText(/Unsaved/)).toBeNull();

	// Act
	editStored(50);
	editStored(55);

	// Assert
	expect(await screen.findByText("Unsaved · 2 changes")).toBeVisible();
	expect(within(await inputs()).getByText("55")).toBeVisible();
});

test("undoes and redoes from the bar", async () => {
	// Arrange
	await open();
	await inputs();
	editStored(50);
	editStored(55);

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

	// Assert
	expect(await screen.findByText("Unsaved · 1 change")).toBeVisible();
	expect(within(await inputs()).getByText("50")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Redo" }));

	// Assert
	expect(await screen.findByText("Unsaved · 2 changes")).toBeVisible();
	expect(within(await inputs()).getByText("55")).toBeVisible();
});

test("shows Undo only with something to undo, and Redo only with something to redo", async () => {
	// Arrange
	await open();
	await inputs();
	expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

	// Act
	editStored(50);

	// Assert
	expect(await screen.findByRole("button", { name: "Undo" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Redo" })).toBeNull();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	expect(await screen.findByRole("button", { name: "Redo" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("undoes with ⌘Z and redoes with ⇧⌘Z, but not while typing in a field", async () => {
	// Arrange
	await open();
	await inputs();
	editStored(50);
	await screen.findByText("Unsaved · 1 change");
	const field = document.createElement("input");
	document.body.append(field);

	// Act
	field.focus();
	await userEvent.keyboard("{Control>}z{/Control}");

	// Assert
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();

	// Act
	field.remove();
	await userEvent.keyboard("{Control>}z{/Control}");

	// Assert
	expect(await screen.findByRole("button", { name: "Redo" })).toBeVisible();
	expect(screen.queryByText(/Unsaved/)).toBeNull();

	// Act
	await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");

	// Assert
	expect(await screen.findByText("Unsaved · 1 change")).toBeVisible();
});

test.each(["combobox", "listbox", "option"])(
	"leaves ⌘Z to a focused %s",
	async (role) => {
		// Arrange
		await open();
		await inputs();
		editStored(50);
		await screen.findByText("Unsaved · 1 change");
		const control = document.createElement("button");
		control.setAttribute("role", role);
		document.body.append(control);
		onTestFinished(() => control.remove());

		// Act
		control.focus();
		await userEvent.keyboard("{Control>}z{/Control}");

		// Assert
		expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
	},
);

test("asks before discarding changes, and keeps them on Keep editing", async () => {
	// Arrange
	await open();
	await inputs();
	editStored(50);
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard your changes?",
	});
	expect(
		within(dialog).getByText(
			/Your 1 change to raise-gas is lost\.\s+This cannot be undone\./,
		),
	).toBeVisible();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Keep editing" }),
	);

	// Assert
	await expect.poll(() => screen.queryByRole("dialog")).toBeNull();
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
});

test("discards a stored workflow's changes and shows the stored form", async () => {
	// Arrange
	const { router } = await open();
	await inputs();
	editStored(50);
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Discard",
		}),
	);

	// Assert
	await expect.poll(() => screen.queryByText(/Unsaved/)).toBeNull();
	expect(within(await inputs()).getByText("45")).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
});

test("discards a new workflow with no changes at once and returns to the project", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	const { router } = await open("?draft=true");

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Assert
	expect(screen.queryByRole("dialog")).toBeNull();
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
});

test("discards a new workflow's changes after asking, and returns to the project", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");
	editDraft(50);
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Discard",
		}),
	);

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
});

test("shows no Undo after a reload, and keeps the count", async () => {
	// Arrange
	editStored(50);
	editStored(55);
	await useWorkflowDrafts.getState().flush();
	const stored = localStorage.getItem(KEY) ?? "";
	useWorkflowDrafts.setState(useWorkflowDrafts.getInitialState(), true);
	localStorage.setItem(KEY, stored);
	await useWorkflowDrafts.persist.rehydrate();

	// Act
	await open();

	// Assert
	expect(await screen.findByText("Unsaved · 2 changes")).toBeVisible();
	expect(within(await inputs()).getByText("55")).toBeVisible();
	expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	expect(await screen.findByRole("dialog")).toBeVisible();
});

test("says the Code tab shows the draft once a stored workflow is edited", async () => {
	// Arrange
	await open("?tab=code");
	await screen.findByText("raise_gas.py");
	expect(screen.queryByText("· the draft as it stands")).toBeNull();

	// Act
	editStored(50);

	// Assert
	expect(await screen.findByText("· the draft as it stands")).toBeVisible();
});
