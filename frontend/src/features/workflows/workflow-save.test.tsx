import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import {
	getCreateWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	handoverOf,
	savedOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { holdElsewhere } from "@/test/web-locks";
import {
	EMPTY_WORKFLOW,
	RAISE_GAS,
	storedWorkflow,
	typeIn,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);
V7.version.title = "Gas sweep";

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const inputs = () => screen.findByRole("group", { name: "Inputs" });

const saveButton = () => screen.findByRole("button", { name: /Save version/ });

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

const problem = (status: number, type: string, detail: string, extra = {}) =>
	HttpResponse.json(
		{ type, title: "Refused", status, detail, ...extra },
		{ status },
	);

// Answers the save with the next version, once `release` is called when it is held.
function answerSaves({ held = false } = {}) {
	const sent: {
		body: { title: string; workflow: WorkflowForm };
		ifMatch: string | null;
	}[] = [];
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			sent.push({ body, ifMatch: request.headers.get("If-Match") });
			if (held) await waiting;
			const saved = storedWorkflow("raise-gas", body.workflow, 8);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);
	return { sent, release };
}

// Answers a create with version 1, once `release` is called when it is held.
function answerCreates({ held = false } = {}) {
	const sent: { title: string; workflow: WorkflowForm }[] = [];
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getCreateWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			sent.push(body);
			if (held) await waiting;
			const saved: StoredWorkflow = storedWorkflow("raise-gas", body.workflow);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);
	return { sent, release };
}

// Once the stored workflow's route has loaded and its editor shows.
async function storedRouteShown(
	router: Awaited<ReturnType<typeof open>>["router"],
) {
	await expect
		.poll(() => router.state.resolvedLocation?.search)
		.not.toHaveProperty("draft");
	await expect.poll(() => router.state.status).toBe("idle");
	expect(await inputs()).toBeVisible();
}

// Every text the page showed from now on, however briefly.
function watchTexts() {
	const seen = new Set<string>();
	const observer = new MutationObserver(() => {
		seen.add(document.body.textContent ?? "");
	});
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		characterData: true,
	});
	onTestFinished(() => observer.disconnect());
	return () => [...seen].join("\n");
}

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(V7));
});

test("creates a new workflow on Save version and opens it as stored", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	const sent: { title: string; workflow: WorkflowForm }[] = [];
	server.use(
		getCreateWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			sent.push(body);
			const saved: StoredWorkflow = storedWorkflow("raise-gas", body.workflow);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(screen.getByText("v1")).toBeVisible();
	expect(screen.queryByText(/Unsaved/)).toBeNull();
	expect(sent).toEqual([
		{ title: "raise-gas", workflow: EMPTY_WORKFLOW("raise-gas") },
	]);
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
});

test("never says a new workflow is missing while it is created", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	answerCreates();
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");
	const shown = watchTexts();

	// Act
	await userEvent.click(await saveButton());

	// Assert
	await storedRouteShown(router);
	expect(screen.getByText("Saved")).toBeVisible();
	expect(shown()).not.toContain("No workflow named");
});

test("opens a created workflow from the create's answer, though reading it fails", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	server.use(
		getCreateWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			server.use(
				getGetWorkflowMockHandler(() => {
					throw new HttpResponse(null, { status: 500 });
				}),
			);
			return storedWorkflow("raise-gas", body.workflow);
		}),
	);
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");
	const shown = watchTexts();

	// Act
	await userEvent.click(await saveButton());

	// Assert
	await storedRouteShown(router);
	expect(screen.getByText("Saved")).toBeVisible();
	expect(shown()).not.toContain("Could not load the workflow");
});

test("opens a created workflow, and says nothing failed, when the browser refuses to keep it", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	const { sent } = answerCreates();
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");
	refuseLocalStorageWrites("conductor:workflow-drafts");
	const shown = watchTexts();

	// Act
	await userEvent.click(await saveButton());

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(shown()).not.toContain("Could not save the workflow");
	expect(sent).toHaveLength(1);
});

test("leaves the page the user went to when a create answers late", async () => {
	// Arrange
	const { create } = useWorkflowDrafts.getState();
	await create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	await create("Demo", "fresh", EMPTY_WORKFLOW("fresh"));
	const { release, sent } = answerCreates({ held: true });
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");
	await userEvent.click(await saveButton());
	await expect.poll(() => sent).toHaveLength(1);
	act(
		() => void router.history.push("/projects/Demo/workflows/fresh?draft=true"),
	);
	await expect
		.poll(() => router.state.location.pathname)
		.toBe("/projects/Demo/workflows/fresh");

	// Act
	release();

	// Assert
	await expect
		.poll(() => useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"])
		.toBeUndefined();
	expect(router.state.location.pathname).toBe("/projects/Demo/workflows/fresh");
	expect(router.state.location.search).toHaveProperty("draft", true);
});

test("leaves the page the user is going to when a create answers while it loads", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	const { release, sent } = answerCreates({ held: true });
	let loaded = () => {};
	const loading = new Promise<void>((resolve) => {
		loaded = resolve;
	});
	const other = storedWorkflow("other", RAISE_GAS, 2);
	server.use(
		http.get("*/projects/Demo/workflows/other", async () => {
			await loading;
			return HttpResponse.json(other);
		}),
	);
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");
	await userEvent.click(await saveButton());
	await expect.poll(() => sent).toHaveLength(1);
	act(() => void router.history.push("/projects/Demo/workflows/other"));
	await expect.poll(() => router.state.status).toBe("pending");

	// Act
	release();
	await expect
		.poll(() => useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"])
		.toBeUndefined();
	loaded();

	// Assert
	await expect
		.poll(() => router.state.resolvedLocation?.pathname)
		.toBe("/projects/Demo/workflows/other");
	expect(router.state.location.pathname).toBe("/projects/Demo/workflows/other");
});

test("opens the stored workflow when the user comes back before the page they were going to loads", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	const { release, sent } = answerCreates({ held: true });
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");
	await userEvent.click(await saveButton());
	await expect.poll(() => sent).toHaveLength(1);
	const releaseDrafts = holdElsewhere("conductor:workflow-drafts");
	release();
	await expect
		.poll(() =>
			handoverOf(useWorkflowSaved.getState().handovers, "Demo", "raise-gas"),
		)
		.toBe("moving");
	server.use(
		http.get("*/projects/Demo/workflows/other", () => new Promise(() => {})),
	);
	act(() => void router.history.push("/projects/Demo/workflows/other"));
	await expect.poll(() => router.state.status).toBe("pending");
	releaseDrafts();
	await expect
		.poll(() => useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"])
		.toBeUndefined();

	// Act
	act(
		() =>
			void router.history.push("/projects/Demo/workflows/raise-gas?draft=true"),
	);

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
});

test.each([
	{ answers: "while away", isAnsweredFirst: false },
	{ answers: "before leaving", isAnsweredFirst: true },
])(
	"opens the stored workflow when the user comes back to a new workflow whose create answered $answers, before its draft is moved",
	async ({ isAnsweredFirst }) => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
		const { release, sent } = answerCreates({ held: true });
		server.use(
			http.get("*/projects/Demo/workflows/other", () =>
				HttpResponse.json(storedWorkflow("other", RAISE_GAS, 2)),
			),
		);
		const { queryClient, router } = await open("?draft=true");
		await screen.findByText("Unsaved");
		await userEvent.click(await saveButton());
		await expect.poll(() => sent).toHaveLength(1);
		const releaseDrafts = holdElsewhere("conductor:workflow-drafts");
		const answered = async () => {
			release();
			await expect
				.poll(
					() =>
						queryClient.getQueryData<StoredWorkflow>(
							getGetWorkflowQueryKey("Demo", "raise-gas"),
						)?.version.version_id,
				)
				.toBe("raise-gas-v1");
		};
		if (isAnsweredFirst) await answered();
		act(() => void router.history.push("/projects/Demo/workflows/other"));
		await expect
			.poll(() => router.state.resolvedLocation?.pathname)
			.toBe("/projects/Demo/workflows/other");
		if (!isAnsweredFirst) await answered();
		act(
			() =>
				void router.history.push(
					"/projects/Demo/workflows/raise-gas?draft=true",
				),
		);
		await expect
			.poll(() => router.state.resolvedLocation?.search)
			.toHaveProperty("draft", true);
		const shown = watchTexts();

		// Act
		releaseDrafts();

		// Assert
		await expect
			.poll(() => router.state.location.search)
			.not.toHaveProperty("draft");
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas",
		);
		expect(
			useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"],
		).toBeUndefined();
		expect(shown()).not.toContain("No workflow named");
	},
);

const setDefault = async (name: string, text: string) => {
	await userEvent.click(
		within(await inputs()).getByRole("button", { name: `Default of ${name}` }),
	);
	const box = await screen.findByRole("textbox", {
		name: `Default of ${name}`,
	});
	await userEvent.clear(box);
	await typeIn(box, `${text}{Enter}`);
};

const rename = async (from: string, to: string) => {
	await userEvent.click(
		within(await inputs()).getByRole("button", { name: `Input ${from}` }),
	);
	const box = await screen.findByRole("textbox", { name: `Name of ${from}` });
	await userEvent.clear(box);
	await typeIn(box, `${to}{Enter}`);
};

test("moves the changes made while a new workflow is created, and just after, into the workflow it opens", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);
	const creates = answerCreates({ held: true });
	const saves = answerSaves();
	const { router } = await open("?draft=true");
	await inputs();
	await userEvent.click(await saveButton());
	await expect.poll(() => creates.sent).toHaveLength(1);
	await setDefault("gas_price", "50");
	const releaseDrafts = holdElsewhere("conductor:workflow-drafts");
	creates.release();
	await expect
		.poll(
			() =>
				savedOf(useWorkflowSaved.getState().saved, "Demo", "raise-gas")?.number,
		)
		.toBe(1);
	await expect.poll(() => router.state.status).toBe("idle");

	// Act
	await rename("gas_price", "gas");
	releaseDrafts();

	// Assert
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]).toEqual({
		stored: expect.objectContaining({
			baseVersionId: "raise-gas-v1",
			edits: 2,
		}),
	});

	// Act
	await userEvent.click(await saveButton());

	// Assert
	await expect.poll(() => saves.sent).toHaveLength(1);
	expect(saves.sent[0]?.body.workflow.variables).toContainEqual({
		name: "gas",
		type: "float",
		default: 50,
	});
	expect(saves.sent[0]?.ifMatch).toBe('"raise-gas-v1"');
});

test("keeps a value being typed when a new workflow's first save opens it as stored", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);
	const creates = answerCreates({ held: true });
	const { router } = await open("?draft=true");
	await userEvent.click(await saveButton());
	await expect.poll(() => creates.sent).toHaveLength(1);
	await userEvent.click(
		within(await inputs()).getByRole("button", {
			name: "Default of gas_price",
		}),
	);
	const box = await screen.findByRole("textbox", {
		name: "Default of gas_price",
	});
	await userEvent.clear(box);
	await typeIn(box, "50");

	// Act
	creates.release();
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	await expect.poll(() => router.state.status).toBe("idle");

	// Assert
	const kept = screen.getByRole("textbox", { name: "Default of gas_price" });
	expect(kept).toHaveValue("50");

	// Act
	await typeIn(kept, "{Enter}");

	// Assert
	await expect
		.poll(
			() =>
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form
					.variables,
		)
		.toContainEqual({ name: "gas_price", type: "float", default: 50 });
});

test("saves a stored workflow's changes with the version it was read at", async () => {
	// Arrange
	const { sent } = answerSaves();
	await open();
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(screen.getByText("v8")).toBeVisible();
	expect(sent).toEqual([
		{
			body: {
				title: "Gas sweep",
				description: "",
				workflow: setGasPrice(50)(RAISE_GAS),
			},
			ifMatch: `"${V7.version.version_id}"`,
		},
	]);
	expect(await saveButton()).toBeDisabled();
	expect(within(await inputs()).getByText("50")).toBeVisible();
});

test("disables Save version with nothing to save", async () => {
	// Act
	await open();
	await inputs();

	// Assert
	expect(await saveButton()).toBeDisabled();
});

test("saves with ⌘S, but not while a popover is open", async () => {
	// Arrange
	const { sent } = answerSaves();
	await open();
	await inputs();
	editStored(50);
	await userEvent.click(within(await inputs()).getByText("50"));
	await screen.findByRole("dialog");

	// Act
	await userEvent.keyboard("{Control>}s{/Control}");

	// Assert
	expect(sent).toEqual([]);

	// Act
	await userEvent.keyboard("{Escape}");
	await expect.poll(() => screen.queryByRole("dialog")).toBeNull();
	await userEvent.keyboard("{Control>}s{/Control}");

	// Assert
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(sent).toHaveLength(1);
});

test("shows Saving… and holds Undo and Discard while saving", async () => {
	// Arrange
	const { release } = answerSaves({ held: true });
	await open();
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
	release();
	expect(await screen.findByText("Saved")).toBeVisible();
});

test("keeps an edit typed while saving", async () => {
	// Arrange
	const { release } = answerSaves({ held: true });
	await open();
	await inputs();
	editStored(50);
	await userEvent.click(await saveButton());
	await screen.findByRole("button", { name: "Saving…" });

	// Act
	editStored(60);
	release();

	// Assert
	expect(await screen.findByText("Unsaved · 1 change")).toBeVisible();
	expect(within(await inputs()).getByText("60")).toBeVisible();
	expect(screen.queryByText("Saved")).toBeNull();
	expect(
		useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored
			?.baseVersionId,
	).toBe("raise-gas-v8");
});

const refuseSave = () =>
	server.use(
		getSaveWorkflowMockHandler(() => {
			throw problem(
				422,
				"/problems/invalid-workflow",
				"Amount needs a number.",
				{
					errors: [
						{
							location: "body.workflow.steps.1.body.2.keywords.p_nom",
							message: "Amount needs a number.",
							step_id: null,
							parameter: null,
						},
					],
				},
			);
		}),
	);

test("says why a save was refused, and places its errors", async () => {
	// Arrange
	refuseSave();
	await open();
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByText("Could not save the workflow")).toBeVisible();
	expect(screen.getAllByText("Amount needs a number.")).toHaveLength(2);
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
	const change = await screen.findByRole("treeitem", {
		name: "Change step raise",
	});
	expect(change).toHaveAttribute("aria-invalid", "true");
	expect(
		within(change).getByRole("button", { name: "Amount of p_nom" }),
	).toHaveAttribute("aria-invalid", "true");
});

test("shows every error a refused save gives one field of the Step tab", async () => {
	// Arrange
	const location = "body.workflow.steps.1.body.0.keywords.on_infeasible";
	server.use(
		getSaveWorkflowMockHandler(() => {
			throw problem(422, "/problems/invalid-workflow", "Refused.", {
				errors: [
					{
						location,
						message: "Choose what happens when it cannot be solved.",
						step_id: "solve",
						parameter: "on_infeasible",
					},
					{
						location,
						message: "Stop is not offered here.",
						step_id: "solve",
						parameter: "on_infeasible",
					},
				],
			});
		}),
	);
	await open("?tab=step&step=solve");
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	const panel = await screen.findByRole("tabpanel");
	const choice = await within(panel).findByRole("combobox", {
		name: "On infeasible",
	});
	await expect.poll(() => choice.getAttribute("aria-invalid")).toBe("true");
	expect(
		within(panel).getByText("Choose what happens when it cannot be solved."),
	).toBeVisible();
	expect(within(panel).getByText("Stop is not offered here.")).toBeVisible();
	expect(choice).toHaveAccessibleDescription(
		"Choose what happens when it cannot be solved. Stop is not offered here.",
	);
});

test("shows a step's error each time a refused save repeats it", async () => {
	// Arrange
	const error = {
		location: "body.workflow.steps.1.body.0",
		message: "This solve cannot run here.",
		step_id: "solve",
	};
	server.use(
		getSaveWorkflowMockHandler(() => {
			throw problem(422, "/problems/invalid-workflow", "Refused.", {
				errors: [error, error],
			});
		}),
	);
	const logged = vi.spyOn(console, "error");
	onTestFinished(() => logged.mockRestore());
	await open("?tab=step&step=solve");
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	const panel = await screen.findByRole("tabpanel");
	expect(
		await within(panel).findAllByText("This solve cannot run here."),
	).toHaveLength(2);
	expect(screen.getAllByText("This solve cannot run here.")).toHaveLength(4);
	expect(logged.mock.calls.map(String).join("\n")).not.toContain("same key");
});

test("shows every error a refused save gives one change of the Step tab", async () => {
	// Arrange
	const location = "body.workflow.steps.1.body.2.keywords.p_nom";
	server.use(
		getSaveWorkflowMockHandler(() => {
			throw problem(422, "/problems/invalid-workflow", "Refused.", {
				errors: [
					{
						location,
						message: "Amount needs a number.",
						step_id: "raise",
						parameter: "p_nom",
					},
					{
						location,
						message: "Generators have no p_nom here.",
						step_id: "raise",
						parameter: "p_nom",
					},
				],
			});
		}),
	);
	await open("?tab=step&step=raise");
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	const panel = await screen.findByRole("tabpanel");
	const change = await within(panel).findByRole("group", {
		name: "The change of p_nom",
	});
	await expect
		.poll(() => change.getAttribute("aria-describedby"))
		.not.toBeNull();
	expect(within(change).getByText("Amount needs a number.")).toBeVisible();
	expect(
		within(change).getByText("Generators have no p_nom here."),
	).toBeVisible();
	expect(change).toHaveAccessibleDescription(
		"Amount needs a number. Generators have no p_nom here.",
	);
});

test("drops a refused save's errors after the next edit", async () => {
	// Arrange
	refuseSave();
	await open();
	await inputs();
	editStored(50);
	await userEvent.click(await saveButton());
	const change = await screen.findByRole("treeitem", {
		name: "Change step raise",
	});
	await expect.poll(() => change.getAttribute("aria-invalid")).toBe("true");

	// Act
	editStored(60);

	// Assert
	await expect.poll(() => change.getAttribute("aria-invalid")).toBeNull();

	// Act
	act(() => useWorkflowDrafts.getState().undo("Demo", "raise-gas", "stored"));

	// Assert
	expect(within(await inputs()).getByText("50")).toBeVisible();
	expect(change).not.toHaveAttribute("aria-invalid");
});

test("says when the server did not answer", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(() => {
			throw HttpResponse.error();
		}),
	);
	await open();
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByText("Could not save the workflow")).toBeVisible();
	expect(
		screen.getByText(
			"The server did not answer. Your changes are kept in this browser.",
		),
	).toBeVisible();
});

test("keeps the changes in this browser before saying so", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(() => {
			throw HttpResponse.error();
		}),
	);
	await open();
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(
		await screen.findByText(
			"The server did not answer. Your changes are kept in this browser.",
		),
	).toBeVisible();
	expect(localStorage.getItem("conductor:workflow-drafts")).toContain(
		'"default":50',
	);
});

test("says only that the server did not answer when the browser refused the changes", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(() => {
			throw HttpResponse.error();
		}),
	);
	await open();
	await inputs();
	refuseLocalStorageWrites("conductor:workflow-drafts");
	editStored(50);
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByText("Could not save the workflow")).toBeVisible();
	expect(screen.getByText("The server did not answer.")).toBeVisible();
	expect(screen.queryByText(/kept in this browser/)).toBeNull();
});

test("keeps a new workflow whose name was taken since", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));
	server.use(
		getCreateWorkflowMockHandler(() => {
			throw problem(
				409,
				"/problems/workflow-exists",
				"raise-gas already exists.",
			);
		}),
	);
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByText("raise-gas already exists.")).toBeVisible();
	expect(screen.getByText("Unsaved")).toBeVisible();
	expect(router.state.location.search).toHaveProperty("draft", true);
	expect(
		useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.draft,
	).toBeDefined();
});

test("writes the saved version's number for the locale", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) =>
			storedWorkflow("raise-gas", (await request.json()).workflow, 1234),
		),
	);
	await open();
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(await saveButton());

	// Assert
	expect(await screen.findByText("v1,234")).toBeVisible();
});

test("clears Saved on the next edit", async () => {
	// Arrange
	answerSaves();
	await open();
	await inputs();
	editStored(50);
	await userEvent.click(await saveButton());
	await screen.findByText("Saved");

	// Act
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "stored", setGasPrice(70), {
				base: {
					form: setGasPrice(50)(RAISE_GAS),
					baseVersionId: "raise-gas-v8",
				},
			}),
	);

	// Assert
	expect(await screen.findByText("Unsaved · 1 change")).toBeVisible();
	expect(screen.queryByText("Saved")).toBeNull();
	expect(screen.queryByText("v8")).toBeNull();
});

test("says nothing of the saved version once another workflow's version of that number is read", async () => {
	// Arrange
	answerSaves();
	const { queryClient } = await open();
	await inputs();
	editStored(50);
	await userEvent.click(await saveButton());
	await screen.findByText("Saved");
	const remade = storedWorkflow("raise-gas", RAISE_GAS, 8);
	remade.version.version_id = "remade-v8";

	// Act
	act(() => {
		queryClient.setQueryData(
			getGetWorkflowQueryKey("Demo", "raise-gas"),
			remade,
		);
	});

	// Assert
	await waitFor(() => expect(screen.queryByText("Saved")).toBeNull());
});
