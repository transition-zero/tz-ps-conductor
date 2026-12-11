import {
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getListWorkflowsMockHandler } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { afterEach, beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { buildDraftKey } from "@/features/workflows/utils";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const empty = { items: [], total: 0, limit: 0, offset: 0 };

const stored = (name: string) => ({
	name,
	version: {
		version_id: `${name}-v1`,
		version_number: 1,
		title: "",
		description: "",
		author: null,
		code_hash: "hash",
		created_at: "2026-12-01T10:00:00Z",
		parent_version_id: null,
		restored_from: null,
		copied_from: null,
	},
	latest_run: null,
});

beforeEach(() => {
	server.use(
		getListRunsMockHandler(empty),
		getListProjectsMockHandler(empty),
		getListAllNetworksMockHandler(empty),
		getListNetworksMockHandler(empty),
		getGetProjectMockHandler(({ params }) =>
			getGetProjectResponseMock({ name: String(params.project) }),
		),
	);
});

afterEach(() => localStorage.clear());

async function openDialog(names: string[] = []) {
	server.use(
		getListWorkflowsMockHandler({ items: names.map((name) => stored(name)) }),
	);
	const rendered = await renderWithRouter({
		initialLocation: "/projects/Demo",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "New workflow" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New workflow" }),
	);
	return { ...rendered, dialog };
}

test("suggests the next free name", async () => {
	// Act
	const { dialog } = await openDialog(["new-workflow"]);

	// Assert
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow-2"),
	);
});

test("refuses a name a stored workflow or a draft has", async () => {
	// Arrange
	useWorkflowDrafts.getState().reset(buildDraftKey("Demo", "sweep"), {
		name: "sweep",
		variables: [],
		steps: [],
	});
	const { dialog } = await openDialog(["raise-gas"]);
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "raise-gas");

	// Assert
	expect(
		await dialog.findByText(
			"This project already has a workflow named raise-gas.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
	await userEvent.clear(name);
	await userEvent.type(name, "sweep");
	expect(
		await dialog.findByText("This project already has a workflow named sweep."),
	).toBeVisible();
});

test("refuses a name outside the rule", async () => {
	// Arrange
	const { dialog } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "Raise gas");

	// Assert
	expect(
		await dialog.findByText(
			"Use lower-case letters, digits and hyphens, starting with a letter.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
});

test("creates a draft and opens the editor", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).toHaveValue("new-workflow"));
	await userEvent.clear(name);
	await userEvent.type(name, "raise-gas");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas",
		),
	);
	expect(useWorkflowDrafts.getState().drafts["Demo/raise-gas"]).toMatchObject({
		form: { name: "raise-gas", variables: [], steps: [] },
		edits: 0,
	});
});
