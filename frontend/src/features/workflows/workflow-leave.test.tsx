import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getCreateWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { holdElsewhere } from "@/test/web-locks";
import { EMPTY_WORKFLOW, RAISE_GAS, storedWorkflow } from "@/test/workflows";

const KEY = "conductor:workflow-drafts";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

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
				base: { form: RAISE_GAS, baseVersionId: V7.version.version_id },
			}),
	);

const open = async (search = "") => {
	const rendered = await renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});
	await screen.findByRole("group", { name: "Inputs" });
	return rendered;
};

const leaveFor = (
	router: Awaited<ReturnType<typeof open>>["router"],
	to: string,
) => act(() => void router.history.push(to));

const storedForm = () =>
	JSON.parse(localStorage.getItem(KEY) ?? "{}").state?.drafts?.Demo?.[
		"raise-gas"
	]?.stored?.form;

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(V7));
});

test("asks before leaving with unsaved changes, and stays on Stay", async () => {
	// Arrange
	const { router } = await open();
	editStored(50);
	editStored(55);

	// Act
	leaveFor(router, "/projects/Demo");

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Leave without saving?",
	});
	expect(
		within(dialog).getByText(
			"Your 2 changes stay in this browser, and the workflow opens with them next time.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Stay" }));

	// Assert
	await expect.poll(() => screen.queryByRole("dialog")).toBeNull();
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
});

test("keeps the changes when leaving", async () => {
	// Arrange
	const { router } = await open();
	editStored(50);
	leaveFor(router, "/projects/Demo");
	const dialog = await screen.findByRole("dialog", {
		name: "Leave without saving?",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Leave" }));

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(storedForm()).toEqual(setGasPrice(50)(RAISE_GAS));
});

test("stays, and says so, when the browser refuses to keep the changes on Leave", async () => {
	// Arrange
	const { router } = await open();
	refuseLocalStorageWrites(KEY);
	editStored(50);
	await screen.findByText(
		"Could not keep your changes in this browser. They stay while this tab is open.",
	);
	leaveFor(router, "/projects/Demo");
	const dialog = await screen.findByRole("dialog", {
		name: "Leave without saving?",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Leave" }));

	// Assert
	expect(
		await screen.findByText(
			"Could not keep your changes in this browser. Save or discard them before you leave.",
		),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
});

test("asks before switching from a stored workflow's changes to the unsaved draft of its name", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	const { router } = await open();
	editStored(50);

	// Act
	leaveFor(router, "/projects/Demo/workflows/raise-gas?draft=true");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Leave without saving?" }),
	).toBeVisible();
	expect(router.state.location.search).not.toHaveProperty("draft");
});

test("does not ask when a new workflow with changes is created", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);
	server.use(
		getCreateWorkflowMockHandler(async ({ request }) => {
			const saved = storedWorkflow(
				"raise-gas",
				(await request.json()).workflow,
			);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);
	const { router } = await open("?draft=true");
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "draft", setGasPrice(50)),
	);
	await screen.findByText("Unsaved · 1 change");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("does not ask when only the step or tab changes", async () => {
	// Arrange
	const { router } = await open();
	editStored(50);

	// Act
	leaveFor(router, "/projects/Demo/workflows/raise-gas?tab=code&step=raise");

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.toEqual({ tab: "code", step: "raise" });
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("does not ask with nothing changed, or for a new workflow with no changes", async () => {
	// Arrange
	const { router } = await open();

	// Act
	leaveFor(router, "/projects/Demo");

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(screen.queryByRole("dialog")).toBeNull();

	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "fresh", EMPTY_WORKFLOW("fresh"));
	leaveFor(router, "/projects/Demo/workflows/fresh?draft=true");
	await screen.findByText("Unsaved");

	// Act
	leaveFor(router, "/projects/Demo");

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("does not ask after a save", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const saved = storedWorkflow(
				"raise-gas",
				(await request.json()).workflow,
				8,
			);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);
	const { router } = await open();
	editStored(50);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByText("Saved");

	// Act
	leaveFor(router, "/projects/Demo");

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(screen.queryByRole("dialog")).toBeNull();
});

const holdSaves = () => {
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => release());
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			await waiting;
			return storedWorkflow("raise-gas", body.workflow, 8);
		}),
	);
	return () => release();
};

const holdCreates = () => {
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => release());
	server.use(
		getCreateWorkflowMockHandler(async ({ request }) => {
			const saved = storedWorkflow(
				"raise-gas",
				(await request.json()).workflow,
			);
			await waiting;
			return saved;
		}),
	);
	return () => release();
};

const askWhileCreating = async () => {
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);
	const release = holdCreates();
	const { router } = await open("?draft=true");
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "draft", setGasPrice(50)),
	);
	leaveFor(router, "/projects/Demo");
	const dialog = await screen.findByRole("dialog", {
		name: "Leave without saving?",
	});
	release();
	await expect
		.poll(() => useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"])
		.toEqual({ stored: expect.objectContaining({ edits: 1 }) });
	return { router, dialog };
};

test("keeps asking when a create answers, and Leave goes where the user was going", async () => {
	// Arrange
	const { router, dialog } = await askWhileCreating();

	// Assert
	expect(dialog).toBeVisible();
	expect(
		within(dialog).getByText(
			"Your 1 change stays in this browser, and the workflow opens with it next time.",
		),
	).toBeVisible();
	expect(router.state.location.search).toHaveProperty("draft", true);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Leave" }));

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(storedForm()).toEqual(setGasPrice(50)(RAISE_GAS));
});

test("opens the created workflow on Stay when a create answers while asking", async () => {
	// Arrange
	const { router, dialog } = await askWhileCreating();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Stay" }));

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
	expect(await screen.findByText("Unsaved · 1 change")).toBeVisible();
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("leaves without asking further once a save in flight settles with nothing left to keep", async () => {
	// Arrange
	const release = holdSaves();
	const { router } = await open();
	editStored(50);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	act(() => useWorkflowDrafts.setState({ refused: true }));
	leaveFor(router, "/projects/Demo");
	await screen.findByRole("dialog", { name: "Leave without saving?" });

	// Act
	release();

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("does not ask while a save is in flight", async () => {
	// Arrange
	holdSaves();
	const { router } = await open();
	editStored(50);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });

	// Act
	leaveFor(router, "/projects/Demo");

	// Assert
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo");
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("asks while a save is in flight when changes were made since it was sent", async () => {
	// Arrange
	holdSaves();
	const { router } = await open();
	editStored(50);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	editStored(60);

	// Act
	leaveFor(router, "/projects/Demo");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Leave without saving?" }),
	).toBeVisible();
});

test("asks while a save is in flight when the browser refused to keep the changes", async () => {
	// Arrange
	holdSaves();
	const { router } = await open();
	editStored(50);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	act(() => useWorkflowDrafts.setState({ refused: true }));

	// Act
	leaveFor(router, "/projects/Demo");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Leave without saving?" }),
	).toBeVisible();
});

test("forgets Saved once the editor is left", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const saved = storedWorkflow(
				"raise-gas",
				(await request.json()).workflow,
				8,
			);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);
	const { unmount } = await open();
	editStored(50);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByText("Saved");

	// Act
	unmount();
	await open();

	// Assert
	expect(screen.queryByText("Saved")).toBeNull();
});

test("opens the created workflow on a first save after Stay answers a Leave still waiting for another tab's lock", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);
	server.use(
		getCreateWorkflowMockHandler(async ({ request }) =>
			storedWorkflow("raise-gas", (await request.json()).workflow),
		),
	);
	const { router } = await open("?draft=true");
	const release = holdElsewhere(KEY);
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "draft", setGasPrice(50)),
	);
	leaveFor(router, "/projects/Demo");
	const dialog = await screen.findByRole("dialog", {
		name: "Leave without saving?",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Leave" }));
	await userEvent.click(within(dialog).getByRole("button", { name: "Stay" }));

	// Act
	release();
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
});

test("a save that stores its result clears the browser's refusal", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) =>
			storedWorkflow("raise-gas", (await request.json()).workflow, 8),
		),
	);
	await open();
	editStored(50);
	await expect.poll(storedForm).toEqual(setGasPrice(50)(RAISE_GAS));
	act(() => useWorkflowDrafts.setState({ refused: true }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	await expect.poll(() => useWorkflowDrafts.getState().refused).toBe(false);
});
