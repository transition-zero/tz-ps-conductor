import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowUpdate } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowUpdate";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { getGetWorkflowRunQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
	getListWorkflowsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import {
	isFoldedIn,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { isFollowedRename } from "@/features/workflows/workflow-renames";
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
	pressOpen,
	RAISE_GAS,
	runGraph,
	runNodes,
	runSteps,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V7: StoredWorkflow = {
	...storedWorkflow("raise-gas", RAISE_GAS, 7),
	version: {
		...storedWorkflow("raise-gas", RAISE_GAS, 7).version,
		title: "Raise gas",
	},
};

const RETIRE_COAL = storedWorkflow(
	"retire-coal",
	{ ...RAISE_GAS, name: "retire-coal" },
	2,
);

const R2 = workflowRun({
	id: "b2b2b2b2-0000-4000-8000-000000000002",
	workflow_version_id: V7.version.version_id,
	submitted_at: "2026-12-12T10:00:00Z",
});
const R1 = workflowRun({
	id: "a1a1a1a1-0000-4000-8000-000000000001",
	workflow_version_id: V7.version.version_id,
	submitted_at: "2026-12-11T10:00:00Z",
});

let stored: Record<string, StoredWorkflow>;
let runs: WorkflowRun[];

const notFound = (name: string) =>
	HttpResponse.json(
		{
			type: "/problems/not-found",
			title: "Not found",
			status: 404,
			detail: `No workflow named ${name}.`,
		},
		{ status: 404 },
	);

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json({ type, title: "Refused", status, detail }, { status });

// The server's rename: the workflow, its history and its runs take the new name.
const renamedAs = (from: string, body: StoredWorkflowUpdate) => {
	const was = stored[from] as StoredWorkflow;
	const next = storedWorkflow(
		body.workflow.name,
		body.workflow,
		was.version.version_number + 1,
	);
	next.version.title = body.title;
	delete stored[from];
	stored[next.name] = next;
	runs = runs.map((run) =>
		run.name === from && run.workflow_version_id !== null
			? { ...run, name: next.name }
			: run,
	);
	return next;
};

type Sent = {
	name: string;
	body: StoredWorkflowUpdate;
	ifMatch: string | null;
};

function serve({
	answer = (sent: Sent) =>
		runs.find(
			(run) =>
				run.name === sent.name &&
				run.workflow_version_id !== null &&
				["queued", "running"].includes(run.status),
		) === undefined
			? renamedAs(sent.name, sent.body)
			: problem(
					409,
					"/problems/workflow-run-in-progress",
					`the workflow '${sent.name}' of the project 'Demo' has a run in progress.`,
				),
	held = false,
}: {
	answer?: (sent: Sent, call: number) => StoredWorkflow | Response;
	held?: boolean;
} = {}) {
	const sent: Sent[] = [];
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetWorkflowMockHandler(({ params }) => {
			const found = stored[params.name];
			if (found === undefined) throw notFound(params.name);
			return found;
		}),
		getListWorkflowVersionsMockHandler(({ params }) => {
			const found = stored[params.name];
			return { items: found === undefined ? [] : [found.version] };
		}),
		getListWorkflowsMockHandler(() => ({
			items: Object.values(stored).map(({ name, version }) => ({
				name,
				version,
				latest_run: runs.find((run) => run.name === name) ?? null,
			})),
		})),
		getSaveWorkflowMockHandler(async ({ params, request }) => {
			const each = {
				name: params.name,
				body: (await request.json()) as StoredWorkflowUpdate,
				ifMatch: request.headers.get("If-Match"),
			};
			sent.push(each);
			if (held) await waiting;
			const answered = answer(each, sent.length);
			if (answered instanceof Response) throw answered;
			return answered;
		}),
		getListWorkflowRunsMockHandler(({ request }) => {
			const workflow = new URL(request.url).searchParams.get("workflow");
			const items = runs.filter(
				(run) => workflow === null || run.name === workflow,
			);
			return { items, total: items.length, limit: 10, offset: 0 };
		}),
		getGetWorkflowRunMockHandler(({ params }) => {
			const found = runs.find((run) => run.id === params.id);
			if (found === undefined) throw new Error(`No run ${params.id}`);
			return found;
		}),
		getGetWorkflowRunGraphMockHandler(({ params }) =>
			runGraph(RAISE_GAS, { id: params.id }),
		),
		getListWorkflowRunNodesMockHandler(({ params }) =>
			runNodes(
				runs.find((run) => run.id === params.id)?.status ?? "succeeded",
				[{ step_key: "load", status: "succeeded" }],
			),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	return { sent, release };
}

const open = (search = "", name = "raise-gas") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/${name}${search}`,
	});

const openRename = async () => {
	await pressOpen(await screen.findByRole("button", { name: "Workflow menu" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	return screen.findByRole("dialog", { name: "Rename workflow" });
};

const renameTo = async (dialog: HTMLElement, name: string) => {
	const field = within(dialog).getByRole("textbox", { name: "Name" });
	await userEvent.clear(field);
	await userEvent.type(field, name);
	await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
};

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

const toast = (title: string) => screen.findByText(title);

beforeEach(() => {
	stored = { "raise-gas": V7, "retire-coal": RETIRE_COAL };
	runs = [R2, R1];
});

test("offers Rename from the bar's menu", async () => {
	// Arrange
	serve();
	await open();

	// Act
	await pressOpen(await screen.findByRole("button", { name: "Workflow menu" }));

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	).toBeVisible();
});

test("renames a workflow from the bar and follows it", async () => {
	// Arrange
	const { sent } = serve();
	const { router } = await open("?tab=step&step=solve");
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(await toast("Workflow renamed")).toBeVisible();
	expect(sent).toHaveLength(1);
	expect(sent[0]?.name).toBe("raise-gas");
	expect(sent[0]?.body.workflow.name).toBe("raise-gas-price");
	expect(sent[0]?.body.title).toBe("Raise gas");
	expect(sent[0]?.ifMatch).toBe(`"${V7.version.version_id}"`);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(router.state.location.search).toEqual({ tab: "step", step: "solve" });
	expect(
		await screen.findByRole("button", {
			name: "Workflow raise-gas-price, switch workflow",
		}),
	).toBeVisible();
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Rename workflow" }),
		).toBeNull(),
	);
});

test("moves the unsaved changes to the new name", async () => {
	// Arrange
	const { sent } = serve({
		answer: (each, call) =>
			call === 1
				? renamedAs(each.name, each.body)
				: storedWorkflow(each.body.workflow.name, each.body.workflow, 9),
	});
	editStored(50);
	editStored(55);
	await open();
	await renameTo(await openRename(), "raise-gas-price");
	await toast("Workflow renamed");

	// Act
	expect(await screen.findByText("Unsaved · 2 changes")).toBeVisible();
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.name).toBe("raise-gas-price");
	expect(sent[1]?.ifMatch).toBe('"raise-gas-price-v8"');
	expect(sent[1]?.body.workflow.name).toBe("raise-gas-price");
	expect(await screen.findByText("Saved")).toBeVisible();
});

test("keeps the folds of a renamed workflow", async () => {
	// Arrange
	serve();
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);

	// Act
	await renameTo(await openRename(), "raise-gas-price");
	await toast("Workflow renamed");

	// Assert
	expect(
		await screen.findByRole("button", { name: "Unfold raise-loop" }),
	).toBeVisible();
	expect(
		isFoldedIn(
			useWorkflowFolds.getState().folds,
			{ project: "Demo", name: "raise-gas-price" },
			"raise-loop",
		),
	).toBe(true);
});

test("leaves without asking after a rename", async () => {
	// Arrange
	serve();
	editStored(50);
	editStored(55);
	const { router } = await open();

	// Act
	await renameTo(await openRename(), "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(screen.queryByRole("alertdialog")).toBeNull();
	expect(screen.queryByText("Leave with unsaved changes?")).toBeNull();
});

test("leaves an unsaved draft of the old name where it is", async () => {
	// Arrange
	serve();
	await act(async () => {
		await useWorkflowDrafts.getState().create("Demo", "raise-gas", {
			name: "raise-gas",
			variables: [],
			steps: [],
		});
	});
	await open();

	// Act
	await renameTo(await openRename(), "raise-gas-price");
	await toast("Workflow renamed");

	// Assert
	expect(
		workflowDraftOf(
			useWorkflowDrafts.getState().drafts,
			"Demo",
			"raise-gas",
			"draft",
		),
	).toBeDefined();
});

test("refuses a name the project has", async () => {
	// Arrange
	const { sent } = serve();
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "retire-coal");

	// Assert
	expect(
		await within(dialog).findByText(
			"This project already has a workflow named retire-coal.",
		),
	).toBeVisible();
	expect(sent).toHaveLength(0);
});

test("refuses a name changes are left under", async () => {
	// Arrange
	const { sent } = serve();
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas-price", "stored", setGasPrice(60), {
				base: {
					form: { ...RAISE_GAS, name: "raise-gas-price" },
					baseVersionId: "gone",
				},
			}),
	);
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(
		await within(dialog).findByText(
			"This project already has a workflow named raise-gas-price.",
		),
	).toBeVisible();
	expect(sent).toHaveLength(0);
});

test("refuses a name outside the rule", async () => {
	// Arrange
	const { sent } = serve();
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "Raise_Gas");

	// Assert
	expect(
		await within(dialog).findByText("Start with a lower-case letter."),
	).toBeVisible();
	expect(sent).toHaveLength(0);
});

test("shows the server's refusal of a name", async () => {
	// Arrange
	serve({
		answer: () =>
			problem(
				409,
				"/problems/workflow-exists",
				"Project Demo already has a workflow named raise-gas-price.",
			),
	});
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	const field = within(dialog).getByRole("textbox", { name: "Name" });
	expect(
		await within(dialog).findByText(
			"Project Demo already has a workflow named raise-gas-price.",
		),
	).toBeVisible();
	expect(field).toHaveAttribute("aria-invalid", "true");
});

test("says a workflow with a run in progress is not renamed", async () => {
	// Arrange
	serve({
		answer: () =>
			problem(
				409,
				"/problems/workflow-run-in-progress",
				"the workflow 'raise-gas' of the project 'Demo' has the run 'b2b2' in progress.",
			),
	});
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(
		await within(dialog).findByText(
			"A run of this workflow is in progress. Wait for it to end, or cancel it, and rename again.",
		),
	).toBeVisible();
	expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("shows any other refusal above the field", async () => {
	// Arrange
	serve({
		answer: () =>
			problem(
				422,
				"/problems/invalid-workflow",
				"The step package old-steps is not installed.",
			),
	});
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(
		await within(dialog).findByText(
			"The step package old-steps is not installed.",
		),
	).toBeVisible();
});

test("shows Renaming… while it is sent", async () => {
	// Arrange
	const { release } = serve({ held: true });
	editStored(50);
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(
		await within(dialog).findByRole("button", { name: "Renaming…" }),
	).toBeDisabled();
	expect(
		screen.getByRole("button", { name: /Save version/, hidden: true }),
	).toBeDisabled();
	expect(
		screen.getByRole("button", { name: "Discard", hidden: true }),
	).toBeDisabled();
	expect(
		screen.getByRole("button", { name: "Run", hidden: true }),
	).toBeDisabled();
	release();
	await toast("Workflow renamed");
});

test("says someone saved a newer version", async () => {
	// Arrange
	const V8 = storedWorkflow("raise-gas", RAISE_GAS, 8);
	serve({
		answer: () => {
			stored["raise-gas"] = V8;
			return problem(
				412,
				"/problems/precondition-failed",
				"raise-gas is at version 8.",
			);
		},
	});
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(
		await within(dialog).findByText(
			"Someone saved a newer version since you opened this. Rename again to rename it.",
		),
	).toBeVisible();
});

test("says why a workflow that cannot be read is not renamed", async () => {
	// Arrange
	stored["raise-gas"] = {
		...V7,
		workflow: null,
		unreadable_reason: "The step package old-steps is not installed.",
	};
	const { sent } = serve();
	await open();
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(
		await within(dialog).findByText(
			"The step package old-steps is not installed.",
		),
	).toBeVisible();
	expect(sent).toHaveLength(0);
});

test("lists the workflow's runs under its new name", async () => {
	// Arrange
	serve();
	const { router } = await open("?tab=runs");
	await screen.findByRole("list", { name: "Earlier runs" });

	// Act
	await renameTo(await openRename(), "raise-gas-price");
	await toast("Workflow renamed");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(
		await screen.findByRole("button", {
			name: "Workflow raise-gas-price, switch workflow",
		}),
	).toBeVisible();
	await waitFor(() =>
		expect(
			within(screen.getByRole("list", { name: "Earlier runs" })).getAllByRole(
				"listitem",
			),
		).toHaveLength(2),
	);
	expect(
		screen.queryByText("This run is not one of this workflow's runs."),
	).toBeNull();
});

test("keeps a viewed run across a rename", async () => {
	// Arrange
	serve();
	const { router } = await open(`?run=${R1.id}`);
	await screen.findByRole("status", { name: /^Viewing run/ });

	// Act
	await renameTo(await openRename(), "raise-gas-price");
	await toast("Workflow renamed");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(router.state.location.search).toEqual({ run: R1.id });
	expect(
		await screen.findByRole("status", { name: /^Viewing run/ }),
	).toBeVisible();
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
});

test("keeps a live run on the bar when its workflow's rename is refused", async () => {
	// Arrange
	runs = [{ ...R2, status: "running", finished_at: null }, R1];
	serve();
	await open();
	expect(
		await screen.findByRole("button", { name: "Cancel run" }),
	).toBeVisible();

	// Act
	const dialog = await openRename();
	await renameTo(dialog, "raise-gas-price");

	// Assert
	expect(
		await within(dialog).findByText(/A run of this workflow is in progress/),
	).toBeVisible();
	expect(stored["raise-gas"]).toBeDefined();
	expect(runs.map((run) => run.name)).toEqual([R2.name, R1.name]);
	expect(
		screen.getByRole("button", { name: "Cancel run", hidden: true }),
	).toBeInTheDocument();
});

test("renames an unsaved draft in this browser only", async () => {
	// Arrange
	const { sent } = serve();
	await act(async () => {
		await useWorkflowDrafts.getState().create("Demo", "sweep", {
			name: "sweep",
			variables: [],
			steps: [],
		});
	});
	const { router } = await open("?draft=true", "sweep");

	// Act
	await renameTo(await openRename(), "sweep-carbon");
	await toast("Workflow renamed");

	// Assert
	expect(sent).toHaveLength(0);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/sweep-carbon",
		),
	);
	expect(router.state.location.search).toEqual({ draft: true });
	expect(
		workflowDraftOf(
			useWorkflowDrafts.getState().drafts,
			"Demo",
			"sweep-carbon",
			"draft",
		)?.form.name,
	).toBe("sweep-carbon");
});

test("refuses a draft's rename to a stored name submitted before the workflow names load", async () => {
	// Arrange
	serve();
	let release = () => {};
	const loading = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListWorkflowsMockHandler(async () => {
			await loading;
			return {
				items: Object.values(stored).map(({ name, version }) => ({
					name,
					version,
					latest_run: null,
				})),
			};
		}),
	);
	await act(async () => {
		await useWorkflowDrafts.getState().create("Demo", "sweep", {
			name: "sweep",
			variables: [],
			steps: [],
		});
	});
	await open("?draft=true", "sweep");
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "retire-coal");
	release();

	// Assert
	expect(
		await within(dialog).findByText(
			"This project already has a workflow named retire-coal.",
		),
	).toBeVisible();
});

test("refuses a draft's rename to a name another window stored since the workflow names loaded", async () => {
	// Arrange
	serve();
	await act(async () => {
		await useWorkflowDrafts.getState().create("Demo", "sweep", {
			name: "sweep",
			variables: [],
			steps: [],
		});
	});
	await open("?draft=true", "sweep");
	const dialog = await openRename();
	stored["sweep-carbon"] = storedWorkflow("sweep-carbon", {
		...RAISE_GAS,
		name: "sweep-carbon",
	});

	// Act
	await renameTo(dialog, "sweep-carbon");

	// Assert
	expect(
		await within(dialog).findByText(
			"This project already has a workflow named sweep-carbon.",
		),
	).toBeVisible();
});

test("keeps a draft under its name when the workflow names will not load", async () => {
	// Arrange
	serve();
	server.use(
		getListWorkflowsMockHandler(() => {
			throw problem(500, "/problems/internal", "Down.");
		}),
	);
	await act(async () => {
		await useWorkflowDrafts.getState().create("Demo", "sweep", {
			name: "sweep",
			variables: [],
			steps: [],
		});
	});
	const { router } = await open("?draft=true", "sweep");
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "sweep-carbon");

	// Assert
	expect(
		await within(dialog).findByText(
			"Could not check the workflow names. Try again.",
		),
	).toBeVisible();
	expect(router.state.location.pathname).toBe("/projects/Demo/workflows/sweep");
});

test("puts the changes over ones left under the new name by a workflow no longer stored", async () => {
	// Arrange
	const { release } = serve({ held: true });
	editStored(50);
	const { router } = await open();
	await renameTo(await openRename(), "raise-gas-price");
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas-price", "stored", setGasPrice(60), {
				base: {
					form: { ...RAISE_GAS, name: "raise-gas-price" },
					baseVersionId: "old",
				},
			}),
	);

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(await screen.findByText("Unsaved · 1 change")).toBeVisible();
	expect(
		workflowDraftOf(
			useWorkflowDrafts.getState().drafts,
			"Demo",
			"raise-gas-price",
			"stored",
		)?.baseVersionId,
	).toBe("raise-gas-price-v8");
});

test("keeps changes left under the new name when the workflow's versions will not load", async () => {
	// Arrange
	const { release } = serve({ held: true });
	server.use(
		getListWorkflowVersionsMockHandler(() => {
			throw new HttpResponse(null, { status: 500 });
		}),
	);
	editStored(50);
	await open();
	await renameTo(await openRename(), "raise-gas-price");
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas-price", "stored", setGasPrice(60), {
				base: {
					form: { ...RAISE_GAS, name: "raise-gas-price" },
					baseVersionId: "raise-gas-v6",
				},
			}),
	);

	// Act
	release();

	// Assert
	expect(await screen.findByText("Leave without saving?")).toBeVisible();
	expect(
		workflowDraftOf(
			useWorkflowDrafts.getState().drafts,
			"Demo",
			"raise-gas-price",
			"stored",
		)?.baseVersionId,
	).toBe("raise-gas-v6");
});

test("keeps changes made to the renamed workflow under its new name before the rename answered", async () => {
	// Arrange
	const { release } = serve({ held: true });
	editStored(50);
	await open();
	await renameTo(await openRename(), "raise-gas-price");
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas-price", "stored", setGasPrice(60), {
				base: {
					form: { ...RAISE_GAS, name: "raise-gas-price" },
					baseVersionId: "raise-gas-price-v8",
				},
			}),
	);

	// Act
	release();

	// Assert
	expect(await screen.findByText("Leave without saving?")).toBeVisible();
	const { drafts } = useWorkflowDrafts.getState();
	expect(
		workflowDraftOf(drafts, "Demo", "raise-gas-price", "stored")?.form
			.variables,
	).toEqual(setGasPrice(60)(RAISE_GAS).variables);
	expect(
		workflowDraftOf(drafts, "Demo", "raise-gas", "stored")?.form.variables,
	).toEqual(setGasPrice(50)(RAISE_GAS).variables);
});

test("forgets the rename when the person stays with the changes it kept under the old name", async () => {
	// Arrange
	const { release } = serve({ held: true });
	editStored(50);
	const { router } = await open();
	await renameTo(await openRename(), "raise-gas-price");
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas-price", "stored", setGasPrice(60), {
				base: {
					form: { ...RAISE_GAS, name: "raise-gas-price" },
					baseVersionId: "raise-gas-price-v8",
				},
			}),
	);
	release();
	await screen.findByText("Leave without saving?");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Stay" }));

	// Assert
	await waitFor(() =>
		expect(
			isFollowedRename({
				project: "Demo",
				from: "raise-gas",
				to: "raise-gas-price",
				isDraft: false,
			}),
		).toBe(false),
	);
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
});

test("records no followed rename for a workflow renamed from the project's grid", async () => {
	// Arrange
	serve();
	await renderWithRouter({ initialLocation: "/projects/Demo" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Actions for raise-gas" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Rename workflow" });

	// Act
	await renameTo(dialog, "raise-gas-price");
	await toast("Workflow renamed");

	// Assert
	expect(
		isFollowedRename({
			project: "Demo",
			from: "raise-gas",
			to: "raise-gas-price",
			isDraft: false,
		}),
	).toBe(false);
});

test("asks before leaving the changes the browser would not move", async () => {
	// Arrange
	serve();
	editStored(50);
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});
	refuseLocalStorageWrites("conductor:workflow-drafts");
	await open();

	// Act
	await renameTo(await openRename(), "raise-gas-price");

	// Assert
	expect(
		await toast("This browser would not move your changes to raise-gas-price."),
	).toBeVisible();
	expect(await screen.findByText("Leave without saving?")).toBeVisible();
});

test("says when another window already holds unsaved changes under the new name", async () => {
	// Arrange
	const { sent } = serve();
	await act(async () => {
		await useWorkflowDrafts.getState().create("Demo", "sweep", {
			name: "sweep",
			variables: [],
			steps: [],
		});
	});
	await open("?draft=true", "sweep");
	const dialog = await openRename();
	const held = JSON.parse(
		localStorage.getItem("conductor:workflow-drafts") ?? "{}",
	);
	held.state.drafts.Demo["sweep-carbon"] = {
		draft: {
			form: { name: "sweep-carbon", variables: [], steps: [] },
			edits: 0,
		},
	};
	localStorage.setItem("conductor:workflow-drafts", JSON.stringify(held));

	// Act
	await renameTo(dialog, "sweep-carbon");

	// Assert
	expect(
		await within(dialog).findByText(
			"sweep-carbon already holds unsaved changes in another window.",
		),
	).toBeVisible();
	expect(sent).toHaveLength(0);
});

test("keeps Save, Run and Discard off until the rename has handed over", async () => {
	// Arrange
	serve();
	editStored(50);
	const { router } = await open();
	await screen.findByText("Unsaved · 1 change");
	const release = holdElsewhere("conductor:workflow-drafts");
	await waitFor(async () =>
		expect((await navigator.locks.query()).held).toHaveLength(1),
	);

	// Act
	await renameTo(await openRename(), "raise-gas-price");
	await toast("Workflow renamed");

	// Assert
	expect(
		screen.getByRole("button", { name: /Save version/, hidden: true }),
	).toBeDisabled();
	expect(
		screen.getByRole("button", { name: "Discard", hidden: true }),
	).toBeDisabled();
	expect(
		screen.getByRole("button", { name: "Run", hidden: true }),
	).toBeDisabled();
	release();
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
});

test("keeps the picked passes and open outputs of the run it shows across a rename", async () => {
	// Arrange
	serve();
	const { router } = await open();
	await waitFor(() => expect(useWorkflowPasses.getState().runId).toBe(R2.id));
	act(() => {
		useWorkflowPasses.getState().pick(R2.id, "raise-loop", 1, 3);
		useWorkflowPasses.getState().showOutput("solve", true);
	});

	// Act
	await renameTo(await openRename(), "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(useWorkflowPasses.getState()).toMatchObject({
		runId: R2.id,
		picked: { "raise-loop": 1 },
		openOutputs: { solve: true },
	});
});

test("keeps the run it shows and its picked passes while the rename waits for the drafts", async () => {
	// Arrange
	serve();
	const { queryClient } = await open(`?run=${R1.id}`);
	await screen.findByRole("status", { name: /^Viewing run/ });
	await waitFor(() => expect(useWorkflowPasses.getState().runId).toBe(R1.id));
	act(() => useWorkflowPasses.getState().pick(R1.id, "raise-loop", 1, 3));
	const release = holdElsewhere("conductor:workflow-drafts");
	await waitFor(async () =>
		expect((await navigator.locks.query()).held).toHaveLength(1),
	);

	// Act
	await renameTo(await openRename(), "raise-gas-price");
	await waitFor(() =>
		expect(
			queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(R1.id))
				?.name,
		).toBe("raise-gas-price"),
	);
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	// Assert
	expect(
		screen
			.getAllByRole("status", { hidden: true })
			.map((each) => each.textContent),
	).toContainEqual(expect.stringMatching(/^Viewing run/));
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
	expect(useWorkflowPasses.getState()).toMatchObject({
		runId: R1.id,
		picked: { "raise-loop": 1 },
	});
	release();
});

test("counts only the runs it moved while the new name's runs are read again", async () => {
	// Arrange
	runs = [
		workflowRun({
			id: "c3c3c3c3-0000-4000-8000-000000000003",
			workflow_version_id: null,
			submitted_at: "2026-12-13T10:00:00Z",
		}),
		...Array.from({ length: 10 }, (_, i) =>
			workflowRun({
				id: `d4d4d4d4-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
				workflow_version_id: V7.version.version_id,
				submitted_at: `2026-12-12T${String(10 + i).padStart(2, "0")}:00:00Z`,
			}),
		),
	];
	serve();
	let release = () => {};
	const reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			const workflow = new URL(request.url).searchParams.get("workflow");
			if (workflow === "raise-gas-price") await reading;
			const items = runs.filter((run) => run.name === workflow);
			return {
				items: items.slice(0, 10),
				total: items.length,
				limit: 10,
				offset: 0,
			};
		}),
	);
	const { router } = await open("?tab=runs");
	expect(
		await screen.findByRole("button", { name: "Show older runs" }),
	).toBeVisible();

	// Act
	await renameTo(await openRename(), "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(screen.queryByRole("button", { name: "Show older runs" })).toBeNull();
	release();
});

test("keeps the runs the new name already holds while its runs are read again", async () => {
	// Arrange
	const notebook = workflowRun({
		id: "e5e5e5e5-0000-4000-8000-000000000005",
		name: "raise-gas-price",
		workflow_version_id: null,
		submitted_at: "2026-12-11T12:00:00Z",
	});
	runs = [R2, R1, notebook];
	serve();
	let isHeld = false;
	let release = () => {};
	const reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			const workflow = new URL(request.url).searchParams.get("workflow");
			if (isHeld && workflow === "raise-gas-price") await reading;
			const items = runs.filter((run) => run.name === workflow);
			return { items, total: items.length, limit: 10, offset: 0 };
		}),
	);
	const { router, queryClient } = await open("?tab=runs");
	await queryClient.fetchQuery(
		workflowRunsQueryOptions("Demo", "raise-gas-price"),
	);
	isHeld = true;

	// Act
	await renameTo(await openRename(), "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	const page = queryClient.getQueryData(
		workflowRunsQueryOptions("Demo", "raise-gas-price").queryKey,
	);
	expect(page?.items.map((run) => run.id)).toEqual([R2.id, notebook.id, R1.id]);
	expect(page?.total).toBe(3);
	release();
});

test("follows a rename of a stored workflow opened at a draft's address", async () => {
	// Arrange
	serve();
	const { router } = await open("?draft=true");
	const dialog = await openRename();

	// Act
	await renameTo(dialog, "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(router.state.location.search).toEqual({});
});
