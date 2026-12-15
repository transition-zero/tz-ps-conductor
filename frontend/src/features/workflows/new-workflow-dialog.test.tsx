import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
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
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { PROJECT_CHECK_TIMEOUT_MS } from "@/features/workflows/constants";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { holdElsewhere } from "@/test/web-locks";

const problem = (status: number, detail: string) =>
	HttpResponse.json(
		{ status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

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

async function openDialog(names: string[] = []) {
	server.use(
		getListWorkflowsMockHandler({ items: names.map((name) => stored(name)) }),
	);
	const rendered = await renderWithRouter({
		initialLocation: "/projects/Demo",
	});
	const drafts = Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {});
	// The section swaps its New workflow button once the list lands.
	if (names.length === 0 && drafts.length === 0)
		await screen.findByText("No workflows yet");
	else await screen.findByRole("grid", { name: "Workflows" });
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
	await useWorkflowDrafts.getState().create("Demo", "sweep", {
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

test.each([
	["Raise gas", "Start with a lower-case letter."],
	["raise gas", "Use lower-case letters, digits and hyphens."],
	["a-", "Put a letter or digit on each side of every hyphen."],
	["a--b", "Put a letter or digit on each side of every hyphen."],
	["class", "“class” is a Python keyword. Choose another name."],
	["new", "“new” is reserved. Choose another name."],
])("refuses %s as the backend does", async (typed, message) => {
	// Arrange
	const { dialog } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, typed);

	// Assert
	expect(await dialog.findByText(message)).toBeVisible();
	expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
});

test("keeps Create off until the workflows are read", async () => {
	// Arrange
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getListWorkflowsMockHandler(async () => {
			await held;
			return { items: [] };
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Demo" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "New workflow" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New workflow" }),
	);
	expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
	answer();
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Create" })).toBeEnabled(),
	);
});

test("offers Try again when the workflows cannot be read", async () => {
	// Arrange
	let failing = true;
	server.use(
		getListWorkflowsMockHandler(() => {
			if (failing) throw problem(500, "The store is down.");
			return { items: [] };
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Demo" });
	await userEvent.click(
		await screen.findByRole("button", { name: "New workflow" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New workflow" }),
	);
	const retry = await dialog.findByRole("button", { name: "Try again" });
	failing = false;

	// Act
	await userEvent.click(retry);

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Create" })).toBeEnabled(),
	);
	expect(dialog.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("refuses a name stored since the dialog opened", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).toHaveValue("new-workflow"));
	await userEvent.clear(name);
	await userEvent.type(name, "raise-gas");
	server.use(getListWorkflowsMockHandler({ items: [stored("raise-gas")] }));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Assert
	expect(
		await dialog.findByText(
			"This project already has a workflow named raise-gas.",
		),
	).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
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
	expect(router.state.location.search).toEqual({ draft: true });
	expect(
		useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.draft,
	).toMatchObject({
		form: { name: "raise-gas", variables: [], steps: [] },
		edits: 0,
	});
});

test("creates a draft named constructor beside the project's other drafts", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "sweep", {
		name: "sweep",
		variables: [],
		steps: [],
	});
	const { dialog, router } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).toHaveValue("new-workflow"));
	await userEvent.clear(name);
	await userEvent.type(name, "constructor");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/constructor",
		),
	);
	expect(Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {})).toEqual([
		"sweep",
		"constructor",
	]);
});

test("creates nothing and offers a retry when the workflows cannot be read on Create", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).toHaveValue("new-workflow"));
	server.use(
		getListWorkflowsMockHandler(() => {
			throw problem(500, "The store is down.");
		}),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Assert
	expect(
		await dialog.findByText("Could not check the project. Try again."),
	).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("creates nothing when cancelled while Create reads the workflows", async () => {
	// Arrange
	const { dialog, router, queryClient } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let asked = false;
	server.use(
		getListWorkflowsMockHandler(async () => {
			asked = true;
			await held;
			return { items: [] };
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await waitFor(() => expect(asked).toBe(true));
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

	// Act
	answer();

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New workflow" })).toBeNull(),
	);
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("creates nothing and says so when the project has gone", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	server.use(
		getGetProjectMockHandler(() => {
			throw problem(404, "No such project.");
		}),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Assert
	expect(await dialog.findByText("Demo no longer exists.")).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("creates nothing and says so when the project goes while Create waits for another tab's lock", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	const release = holdElsewhere("conductor:workflow-drafts");
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await waitFor(async () =>
		expect((await navigator.locks.query()).pending).toHaveLength(1),
	);
	server.use(
		getGetProjectMockHandler(() => {
			throw problem(404, "No such project.");
		}),
	);

	// Act
	release();

	// Assert
	expect(await dialog.findByText("Demo no longer exists.")).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("opens and creates while the capabilities cannot be read", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(() => {
			throw problem(403, "Forbidden.");
		}),
	);
	const { dialog, router } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).toHaveValue("new-workflow"));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/new-workflow",
		),
	);
	expect(Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {})).toEqual([
		"new-workflow",
	]);
});

test("creates nothing when cancelled while Create waits for another tab's lock", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	const release = holdElsewhere("conductor:workflow-drafts");
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await waitFor(async () =>
		expect((await navigator.locks.query()).pending).toHaveLength(1),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

	// Act
	release();

	// Assert
	await waitFor(async () => {
		const { held, pending } = await navigator.locks.query();
		expect([held, pending]).toEqual([[], []]);
	});
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

const neverUnderTheLock = () =>
	getGetProjectMockHandler(async ({ params }) => {
		if ((await navigator.locks.query()).held?.length)
			await new Promise(() => {});
		return getGetProjectResponseMock({ name: String(params.project) });
	});

test("frees the lock when cancelled while Create checks the project under it", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Other", "sweep", {
		name: "sweep",
		variables: [],
		steps: [],
	});
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	server.use(neverUnderTheLock());
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await waitFor(async () =>
		expect((await navigator.locks.query()).held).toHaveLength(1),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	let discarded = false;

	// Act
	void useWorkflowDrafts
		.getState()
		.discard("Other", "sweep", "draft")
		.then(() => {
			discarded = true;
		});

	// Assert
	await waitFor(() => expect(discarded).toBe(true));
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(
		screen.queryByText("Could not check the project. Try again."),
	).toBeNull();
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("gives up on a project check under the lock that never answers, and offers a retry", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	server.use(neverUnderTheLock());
	vi.useFakeTimers({ shouldAdvanceTime: true });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await waitFor(async () =>
		expect((await navigator.locks.query()).held).toHaveLength(1),
	);

	// Act
	await vi.advanceTimersByTimeAsync(PROJECT_CHECK_TIMEOUT_MS);

	// Assert
	expect(
		await dialog.findByText("Could not check the project. Try again."),
	).toBeVisible();
	await waitFor(async () =>
		expect((await navigator.locks.query()).held).toEqual([]),
	);
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("gives up on a project request that never answers, and offers a retry", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	server.use(
		getGetProjectMockHandler(async () => {
			await new Promise(() => {});
			return getGetProjectResponseMock({ name: "Demo" });
		}),
	);
	vi.useFakeTimers({ shouldAdvanceTime: true });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Act
	await vi.advanceTimersByTimeAsync(PROJECT_CHECK_TIMEOUT_MS);

	// Assert
	expect(
		await dialog.findByText("Could not check the project. Try again."),
	).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("gives up on a workflow list that never answers, and offers a retry", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	server.use(
		getListWorkflowsMockHandler(async () => {
			await new Promise(() => {});
			return { items: [] };
		}),
	);
	vi.useFakeTimers({ shouldAdvanceTime: true });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Act
	await vi.advanceTimersByTimeAsync(PROJECT_CHECK_TIMEOUT_MS);

	// Assert
	expect(
		await dialog.findByText("Could not check the project. Try again."),
	).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("refuses a name stored while Create waits for another tab's lock", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	const release = holdElsewhere("conductor:workflow-drafts");
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await waitFor(async () =>
		expect((await navigator.locks.query()).pending).toHaveLength(1),
	);
	server.use(getListWorkflowsMockHandler({ items: [stored("new-workflow")] }));

	// Act
	release();

	// Assert
	expect(
		await dialog.findByText(
			"This project already has a workflow named new-workflow.",
		),
	).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("creates nothing and says so when the browser cannot keep the draft", async () => {
	// Arrange
	const { dialog, router } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	refuseLocalStorageWrites("conductor:workflow-drafts");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));

	// Assert
	expect(
		await dialog.findByText("Could not keep the workflow in this browser."),
	).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("drops the unkept draft's alert once the name changes", async () => {
	// Arrange
	const { dialog } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).toHaveValue("new-workflow"));
	refuseLocalStorageWrites("conductor:workflow-drafts");
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await dialog.findByText("Could not keep the workflow in this browser.");

	// Act
	await userEvent.type(name, "s");

	// Assert
	expect(
		dialog.queryByText("Could not keep the workflow in this browser."),
	).toBeNull();
});

test("drops the gone project's alert once the name changes", async () => {
	// Arrange
	const { dialog } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).toHaveValue("new-workflow"));
	server.use(
		getGetProjectMockHandler(() => {
			throw problem(404, "No such project.");
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await dialog.findByText("Demo no longer exists.");

	// Act
	await userEvent.type(name, "s");

	// Assert
	expect(dialog.queryByText("Demo no longer exists.")).toBeNull();
});

test("shows the gone project as not found once the dialog closes", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("new-workflow"),
	);
	server.use(
		getGetProjectMockHandler(() => {
			throw problem(404, "No such project.");
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Create" }));
	await dialog.findByText("Demo no longer exists.");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(await screen.findByText("Page not found")).toBeVisible();
});
