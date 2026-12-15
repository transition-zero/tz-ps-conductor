import { focusManager } from "@tanstack/react-query";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getCreateWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getCheckWorkflowMockHandler,
	getCreateWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { ON_MAC } from "@/features/drafts/constants";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import {
	pressOpen,
	RAISE_GAS,
	RUN_ID,
	runNodes,
	runPage,
	runSteps,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const MOD = ON_MAC ? { metaKey: true } : { ctrlKey: true };

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const runButton = () => screen.findByRole("button", { name: "Run" });

const moreWays = () =>
	screen.findByRole("button", { name: "More ways to run" });

// The bar's live status, among the editor's other live regions.
const liveStatus = () =>
	waitFor(() => {
		const found = screen
			.getAllByRole("status")
			.find((each) =>
				/^(Queued|Running|Cancelling)/.test(each.textContent ?? ""),
			);
		if (found === undefined) throw new Error("No live run status");
		return found;
	});

const problem = (status: number, type: string, detail: string, extra = {}) =>
	HttpResponse.json(
		{ type: `/problems/${type}`, title: "Refused", status, detail, ...extra },
		{ status },
	);

const editStored = (price: number) =>
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form: WorkflowForm) => ({
				...form,
				variables: form.variables.map((variable) =>
					variable.name === "gas_price"
						? { ...variable, default: price }
						: variable,
				),
			}),
			{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
		),
	);

type Sent = {
	body: WorkflowRunCreate;
	ifMatch: string | null;
	key: string | null;
};

const liveRun = (overrides: Partial<WorkflowRun> = {}) =>
	workflowRun({
		id: "7c1e9b20-4d3a-4f6e-8b2c-9a0d1e2f3a4b",
		status: "running",
		started_at: new Date().toISOString(),
		finished_at: null,
		...overrides,
	});

function serveLive(run: WorkflowRun) {
	server.use(
		getListWorkflowRunsMockHandler(runPage(run)),
		getListWorkflowRunNodesMockHandler(
			runNodes("running", [{ step_key: "load", status: "running" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
}

// Answers each start with a live run, which the runs list then holds, or with `answer`.
function answerStarts(
	answer?: (sent: Sent) => Response | undefined | Promise<Response | undefined>,
) {
	const sent: Sent[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			const entry = {
				body: await request.json(),
				ifMatch: request.headers.get("If-Match"),
				key: request.headers.get("Idempotency-Key"),
			};
			sent.push(entry);
			const refused = await answer?.(entry);
			if (refused !== undefined) throw refused;
			const run = liveRun();
			serveLive(run);
			return run;
		}),
	);
	return sent;
}

function answerSaves(answer?: () => Response) {
	const saved: WorkflowForm[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			saved.push(body.workflow);
			if (answer !== undefined) throw answer();
			const next = storedWorkflow("raise-gas", body.workflow, 8);
			server.use(getGetWorkflowMockHandler(next));
			return next;
		}),
	);
	return saved;
}

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(V7));
});

test("runs the saved workflow", async () => {
	// Arrange
	const sent = answerStarts();
	await open();

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await liveStatus()).toHaveTextContent(/^Running · \ds$/);
	expect(screen.getByRole("button", { name: "Cancel run" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
	expect(screen.queryByRole("button", { name: /Save version/ })).toBeNull();
	expect(sent).toEqual([
		{ body: {}, ifMatch: '"raise-gas-v7"', key: expect.any(String) },
	]);
});

test("says a refusal of the run's inputs, not asking for them, once an earlier version is shown", async () => {
	// Arrange
	const V6 = storedWorkflow("raise-gas", RAISE_GAS, 6);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sent = answerStarts(async () => {
		await held;
		return problem(
			422,
			"invalid-workflow-values",
			"the run values hold 1 problem",
			{
				errors: [{ location: "body.values.rate", message: "Required." }],
			},
		);
	});
	const { router } = await open();
	server.use(
		getGetWorkflowMockHandler(({ request }) =>
			new URL(request.url).searchParams.has("version") ? V6 : V7,
		),
	);
	await userEvent.click(await runButton());
	await waitFor(() => expect(sent).toHaveLength(1));
	await act(async () => {
		await router.navigate({
			to: ".",
			search: { version: V6.version.version_id },
		});
	});

	// Act
	release();

	// Assert
	expect(
		await screen.findByText("the run values hold 1 problem"),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Run raise-gas" })).toBeNull();
});

test("marks the project's workflows stale once a run starts", async () => {
	// Arrange
	answerStarts();
	const { queryClient } = await open();
	queryClient.setQueryData(getListWorkflowsQueryKey("Demo"), { items: [] });

	// Act
	await userEvent.click(await runButton());
	await liveStatus();

	// Assert
	expect(
		queryClient.getQueryState(getListWorkflowsQueryKey("Demo"))?.isInvalidated,
	).toBe(true);
});

test("follows a run started before the runs were first read", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListWorkflowRunsMockHandler(async () => {
			await held;
			return runPage();
		}),
	);
	const sent = answerStarts();
	await open();

	// Act
	await userEvent.click(await runButton());
	await waitFor(() => expect(sent).toHaveLength(1));
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Starting…" })).toBeNull(),
	);
	release();

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(screen.getByRole("button", { name: "Cancel run" })).toBeVisible();
});

test("saves the edits first, then runs the new version", async () => {
	// Arrange
	const saved = answerSaves();
	const sent = answerStarts();
	await open();
	editStored(50);

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(saved).toHaveLength(1);
	expect(sent.map(({ ifMatch }) => ifMatch)).toEqual(['"raise-gas-v8"']);
	expect(screen.getByText("v8")).toBeVisible();
	expect(screen.getByText("Saved")).toBeVisible();
});

test("saves a new workflow first and follows its run", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);
	server.use(
		getCreateWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			const created: StoredWorkflow = storedWorkflow(
				"raise-gas",
				body.workflow,
			);
			server.use(getGetWorkflowMockHandler(created));
			return created;
		}),
	);
	const sent = answerStarts();
	const { router } = await open("?draft=true");
	await screen.findByText("Unsaved");

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(sent.map(({ ifMatch }) => ifMatch)).toEqual(['"raise-gas-v1"']);
	await expect
		.poll(() => router.state.location.search)
		.not.toHaveProperty("draft");
	expect(await liveStatus()).toHaveTextContent(/Running/);
});

test("runs to the selected step", async () => {
	// Arrange
	const sent = answerStarts();
	await open("?step=solve");

	// Act
	await pressOpen(await moreWays());
	await userEvent.click(
		await screen.findByRole("menuitem", {
			name: /Run to raise-loop\/1\/solve/,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(sent.map(({ body }) => body)).toEqual([
			{ up_to: "raise-loop/1/solve" },
		]),
	);
});

test("runs from the selected step, reusing the shown run", async () => {
	// Arrange
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "infeasible" },
				{ step_key: "raise-loop/2/solve", status: "infeasible" },
				{ step_key: "raise-loop/3/solve", status: "succeeded" },
			]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const sent = answerStarts();
	await open("?step=solve");
	await screen.findByRole("treeitem", { name: /Solve step solve, Succeeded/ });

	// Act
	await pressOpen(await moreWays());
	const item = await screen.findByRole("menuitem", {
		name: /Run from raise-loop\/3\/solve/,
	});
	await userEvent.click(item);

	// Assert
	expect(item).toHaveTextContent("reuses run 3f9a2c71 above it");
	await waitFor(() =>
		expect(sent.map(({ body }) => body)).toEqual([
			{ from_run_id: RUN_ID, from_step_key: "raise-loop/3/solve" },
		]),
	);
});

test("offers no run to or from a loop's step until the run's passes are read", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(async () => {
			await held;
			return runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "infeasible" },
				{ step_key: "raise-loop/2/solve", status: "succeeded" },
			]);
		}),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	await open("?step=solve&tab=runs");
	const tab = await screen.findByRole("tabpanel");
	await within(tab).findByRole("button", { name: "Run with other inputs…" });

	// Act
	const pending = within(tab)
		.getAllByRole("button")
		.map((each) => [each.textContent, each.hasAttribute("disabled")]);
	release();

	// Assert
	expect(pending).toEqual([
		[expect.stringMatching(/^Save and run/), false],
		[expect.stringMatching(/^Run to the selected step/), true],
		[expect.stringMatching(/^Run from the selected step/), true],
		["Run with other inputs…", false],
	]);
	expect(
		await within(tab).findByRole("button", {
			name: /^Run from raise-loop\/2\/solve/,
		}),
	).toBeEnabled();
});

test("reads the run's passes again after the read fails, then offers Run from", async () => {
	// Arrange
	const answers = [problem(500, "internal-error", "The server failed.")];
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(() => {
			const failed = answers.shift();
			if (failed !== undefined) throw failed;
			return runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "infeasible" },
				{ step_key: "raise-loop/2/solve", status: "succeeded" },
			]);
		}),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);

	vi.useFakeTimers({ shouldAdvanceTime: true });
	await open("?step=solve&tab=runs");
	const tab = await screen.findByRole("tabpanel");
	await waitFor(() => expect(answers).toHaveLength(0));

	// Act
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});

	// Assert
	expect(
		await within(tab).findByRole("button", {
			name: /^Run from raise-loop\/2\/solve/,
		}),
	).toBeEnabled();
	vi.useRealTimers();
});

test("offers no Run from without an ended run", async () => {
	// Arrange
	await open("?step=solve");

	// Act
	await pressOpen(await moreWays());

	// Assert
	expect(
		await screen.findByRole("menuitem", {
			name: /Run from raise-loop\/1\/solve/,
		}),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		screen.getByRole("menuitem", { name: /Run to raise-loop\/1\/solve/ }),
	).not.toHaveAttribute("aria-disabled", "true");
});

test("reads the menu's items for no selection", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen(await moreWays());

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: /^Run to the selected step/ }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		screen.getByRole("menuitem", { name: /^Run from the selected step/ }),
	).toHaveAttribute("aria-disabled", "true");
});

test("says Starting… until the start answers", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	answerStarts(async () => {
		await held;
		return undefined;
	});
	await open();

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByRole("button", { name: "Starting…" }),
	).toBeDisabled();
	expect(await moreWays()).toBeDisabled();
	release();
	expect(await liveStatus()).toHaveTextContent(/Running/);
});

test("shows the live run when a start is refused for it", async () => {
	// Arrange
	answerStarts(() => {
		serveLive(liveRun({ id: "elsewhere-0000" }));
		return problem(
			409,
			"workflow-run-in-progress",
			"Workflow has a run in progress",
			{
				run_id: "elsewhere-0000",
			},
		);
	});
	await open();

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByText("A run of this workflow is in progress"),
	).toBeVisible();
	expect(
		screen.getByText("Wait for it to end, or cancel it, and run again."),
	).toBeVisible();
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(screen.getByRole("button", { name: "Cancel run" })).toBeVisible();
});

test("reads the newer version again on a stale start", async () => {
	// Arrange
	const v8 = storedWorkflow("raise-gas", RAISE_GAS, 8);
	answerStarts(() => {
		server.use(getGetWorkflowMockHandler(v8));
		return problem(
			412,
			"precondition-failed",
			"Workflow changed since the version the If-Match names",
		);
	});
	const { queryClient } = await open();

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByText(
			"Workflow changed since the version the If-Match names",
		),
	).toBeVisible();
	await waitFor(() =>
		expect(
			queryClient.getQueryData<StoredWorkflow>([
				"/projects/Demo/workflows/raise-gas",
			])?.version.version_number,
		).toBe(8),
	);
});

test("shows a stale start's refusal when the newer version cannot be read", async () => {
	// Arrange
	answerSaves();
	answerStarts(() => {
		editStored(60);
		server.use(
			getGetWorkflowMockHandler(() => {
				throw HttpResponse.json({ detail: "down" }, { status: 500 });
			}),
		);
		return problem(
			412,
			"precondition-failed",
			"Workflow changed since the version the If-Match names",
		);
	});
	await open();
	editStored(50);

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByText(
			/The version was saved, but the run was not started\. Workflow changed since/,
		),
	).toBeVisible();
});

test("shows the server's detail on any other refusal", async () => {
	// Arrange
	const refusals = [
		problem(409, "earlier-run-not-ended", "The earlier run has not ended."),
		problem(422, "step-key-not-found", "No step has the key raise-loop/9."),
	];
	answerStarts(() => refusals.shift());
	await open();

	// Act
	await userEvent.click(await runButton());
	await screen.findByText("The earlier run has not ended.");
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByText("No step has the key raise-loop/9."),
	).toBeVisible();
	expect(screen.getAllByText("Could not start the run")).toHaveLength(2);
});

test("says the version was saved when the start after it is refused", async () => {
	// Arrange
	answerSaves();
	answerStarts(() =>
		problem(422, "step-key-not-found", "No step has the key raise-loop/9."),
	);
	await open();
	editStored(50);

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByText(
			"The version was saved, but the run was not started. No step has the key raise-loop/9.",
		),
	).toBeVisible();
});

test("shows the run a start the server recorded but did not answer", async () => {
	// Arrange
	answerStarts(() => {
		serveLive(liveRun());
		return HttpResponse.error();
	});
	await open();

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByText("The server did not answer. Try again."),
	).toBeVisible();
	expect(await liveStatus()).toHaveTextContent(/Running/);
});

test("reads the runs again after a server error, which may have recorded the run", async () => {
	// Arrange
	answerSaves();
	answerStarts(() => {
		serveLive(liveRun());
		return problem(500, "internal-error", "The server failed.");
	});
	await open();
	editStored(50);

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(
		await screen.findByText(
			"The version was saved, but the run may not have started. The server failed.",
		),
	).toBeVisible();
	expect(await liveStatus()).toHaveTextContent(/Running/);
});

test.each([
	[
		"a server error",
		() => problem(500, "internal-error", "The server failed."),
	],
	[
		"a refusal for a live run",
		() =>
			problem(
				409,
				"workflow-run-in-progress",
				"Workflow has a run in progress",
			),
	],
])(
	"reads the runs afresh after %s, past a read sent before it",
	async (_, refused) => {
		// Arrange
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			getListWorkflowRunsMockHandler(async () => {
				await held;
				return runPage();
			}),
		);
		answerStarts(() => {
			serveLive(liveRun());
			return refused();
		});
		await open();

		// Act
		await userEvent.click(await runButton());
		await screen.findByText(/Could not start the run|in progress/);
		release();

		// Assert
		expect(await liveStatus()).toHaveTextContent(/Running/);
		expect(screen.getByRole("button", { name: "Cancel run" })).toBeVisible();
	},
);

test("sends the same key again after a server error, while the runs cannot be read", async () => {
	// Arrange
	server.use(
		getListWorkflowRunsMockHandler(runPage(liveRun({ id: "run-a" }))),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
	);
	const sent = answerStarts(() => {
		if (sent.length > 1) return undefined;
		server.use(
			getListWorkflowRunsMockHandler(() => {
				throw HttpResponse.error();
			}),
		);
		return problem(503, "unavailable", "The server is busy.");
	});
	await open();
	await screen.findByRole("treeitem", { name: /^Load step load, Succeeded/ });
	await userEvent.click(await runButton());
	await screen.findByText("The server is busy.");

	// Act
	await userEvent.click(await runButton());

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.key).toBe(sent[0]?.key);
});

test("sends a new key once the runs read after a server error list the run as ended", async () => {
	// Arrange
	const sent = answerStarts(() => {
		if (sent.length > 1) return undefined;
		server.use(
			getListWorkflowRunsMockHandler(
				runPage(workflowRun({ id: "run-0", status: "failed" })),
			),
			getListWorkflowRunNodesMockHandler(
				runNodes("failed", [{ step_key: "load", status: "failed" }]),
			),
		);
		return problem(500, "internal-error", "The server failed.");
	});
	await open();
	await userEvent.click(await runButton());
	await screen.findByText("The server failed.");
	await screen.findByRole("treeitem", { name: /^Load step load, Failed/ });

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(sent).toHaveLength(2);
	expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test("sends a new key once the run a server error recorded has ended", async () => {
	// Arrange
	const recorded = new Map<string, WorkflowRun>();
	const keys: (string | null)[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(({ request }) => {
			const key = request.headers.get("Idempotency-Key") ?? "";
			keys.push(key);
			const replayed = recorded.get(key);
			if (replayed !== undefined) return replayed;
			const run = liveRun({ id: `run-${recorded.size}` });
			recorded.set(key, run);
			serveLive(run);
			if (recorded.size === 1)
				throw problem(500, "internal-error", "The server failed.");
			return run;
		}),
	);
	await open();
	await userEvent.click(await runButton());
	await screen.findByText("The server failed.");
	expect(await liveStatus()).toHaveTextContent(/Running/);
	const ended = workflowRun({ id: "run-0" });
	for (const [key, run] of recorded)
		if (run.id === ended.id) recorded.set(key, ended);
	server.use(
		getListWorkflowRunsMockHandler(runPage(ended)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
	);
	await runButton();

	// Act
	await userEvent.click(await runButton());

	// Assert
	await waitFor(() => expect(keys).toHaveLength(2));
	expect(keys[1]).not.toBe(keys[0]);
	expect(await liveStatus()).toHaveTextContent(/Running/);
});

// The server records a run under each new key and answers a key sent again with it.
// The first start records an ended run and answers with `failFirst`.
function recordByKey(failFirst: () => Promise<Response>) {
	const recorded = new Map<string, WorkflowRun>();
	const keys: string[] = [];
	server.use(
		getCreateWorkflowRunMockHandler(async ({ request }) => {
			const key = request.headers.get("Idempotency-Key") ?? "";
			keys.push(key);
			const replayed = recorded.get(key);
			if (replayed !== undefined) return replayed;
			if (recorded.size === 0) {
				recorded.set(key, workflowRun({ id: "run-0" }));
				throw await failFirst();
			}
			const run = liveRun({ id: `run-${recorded.size}` });
			recorded.set(key, run);
			serveLive(run);
			return run;
		}),
	);
	return keys;
}

const serveEnded = () =>
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun({ id: "run-0" }))),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
	);

test("sends a new key once the runs are read on coming back to the window, after the read following a server error failed", async () => {
	// Arrange
	const keys = recordByKey(async () => {
		server.use(
			getListWorkflowRunsMockHandler(() => {
				throw HttpResponse.error();
			}),
		);
		return problem(500, "internal-error", "The server failed.");
	});
	await open();
	await userEvent.click(await runButton());
	await screen.findByText("The server failed.");
	serveEnded();
	act(() => {
		focusManager.setFocused(false);
		focusManager.setFocused(true);
	});
	await screen.findByRole("treeitem", { name: /^Load step load, Succeeded/ });

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(keys).toHaveLength(2);
	expect(keys[1]).not.toBe(keys[0]);
});

test("sends a new key once the runs are read on coming back to the editor a start went unanswered after", async () => {
	// Arrange
	let fail = () => {};
	const failed = new Promise<void>((resolve) => {
		fail = resolve;
	});
	const keys = recordByKey(async () => {
		serveEnded();
		await failed;
		return problem(500, "internal-error", "The server failed.");
	});
	const { router } = await open();
	await userEvent.click(await runButton());
	await waitFor(() => expect(keys).toHaveLength(1));
	await act(async () => {
		await router.navigate({
			to: "/projects/$project",
			params: { project: "Demo" },
		});
	});
	fail();
	await screen.findByText("The server failed.");
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/workflows/$workflow",
			params: { project: "Demo", workflow: "raise-gas" },
		});
	});
	await screen.findByRole("treeitem", { name: /^Load step load, Succeeded/ });

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(keys).toHaveLength(2);
	expect(keys[1]).not.toBe(keys[0]);
});

test("sends the same key again for a start that failed after the runs read for another was sent", async () => {
	// Arrange
	let lists: "answer" | "hold" | "fail" = "answer";
	let releaseList = () => {};
	server.use(
		getListWorkflowRunsMockHandler(async () => {
			if (lists === "fail") throw HttpResponse.error();
			if (lists === "hold")
				await new Promise<void>((resolve) => {
					releaseList = resolve;
				});
			return runPage();
		}),
	);
	let failRunTo = () => {};
	const sent = answerStarts(async ({ body }) => {
		if (sent.length > 2) return undefined;
		if (body.up_to === undefined) {
			lists = "hold";
			return problem(500, "internal-error", "The server failed.");
		}
		await new Promise<void>((resolve) => {
			failRunTo = resolve;
		});
		lists = "fail";
		return problem(503, "unavailable", "The server is busy.");
	});
	const runTo = async () => {
		await pressOpen(await moreWays());
		await userEvent.click(
			await screen.findByRole("menuitem", {
				name: /Run to raise-loop\/1\/solve/,
			}),
		);
	};
	const { queryClient } = await open("?step=solve");
	await userEvent.click(await runButton());
	await screen.findByText("The server failed.");
	await runTo();
	await waitFor(() => expect(sent).toHaveLength(2));
	releaseList();
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	failRunTo();
	await screen.findByText("The server is busy.");

	// Act
	await runTo();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(3));
	expect(sent[2]?.key).toBe(sent[1]?.key);
	expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test("sends a new key after a refusal", async () => {
	// Arrange
	const refusals = [
		problem(409, "earlier-run-not-ended", "The earlier run has not ended."),
	];
	const sent = answerStarts(() => refusals.shift());
	await open();
	await userEvent.click(await runButton());
	await screen.findByText("The earlier run has not ended.");

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(sent).toHaveLength(2);
	expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test("starts with ⌘↵, and not from inside a menu", async () => {
	// Arrange
	const sent = answerStarts();
	await open();
	await pressOpen(await moreWays());
	const menu = await screen.findByRole("menu");

	// Act
	fireEvent.keyDown(menu, { key: "Enter", ...MOD });
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	expect(sent).toHaveLength(0);
	fireEvent.keyDown(document.body, { key: "Enter", ...MOD });

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
});

test("starts nothing with ⌘↵ while the inputs dialog is open", async () => {
	// Arrange
	const sent = answerStarts();
	await open();
	await pressOpen(await moreWays());
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Run with other inputs…" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Run raise-gas" });

	// Act
	fireEvent.keyDown(document.body, { key: "Enter", ...MOD });
	const price = within(dialog).getByLabelText("gas_price");
	await userEvent.clear(price);
	await userEvent.type(price, "50");
	await userEvent.click(within(dialog).getByRole("button", { name: "Run" }));

	// Assert
	await waitFor(() =>
		expect(sent.map(({ body }) => body)).toEqual([
			{ values: { gas_price: 50 } },
		]),
	);
});

test("starts with ⌘↵ from a focused step", async () => {
	// Arrange
	const sent = answerStarts();
	await open();
	const save = await screen.findByRole("treeitem", { name: /^Save step save/ });
	save.focus();

	// Act
	fireEvent.keyDown(save, { key: "Enter", ...MOD });

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
});

test("runs while the check refuses, through the save's refusal", async () => {
	// Arrange
	const saved = answerSaves(() =>
		problem(422, "invalid-workflow", "The workflow holds 1 problem.", {
			errors: [
				{
					location: "body.workflow.steps.0",
					message: "Name a network.",
					step_id: "load",
					parameter: null,
				},
			],
		}),
	);
	const sent = answerStarts();
	server.use(
		getCheckWorkflowMockHandler({
			code: null,
			functions: null,
			refusal: {
				message: "Name a network.",
				step_id: "load",
				parameter: null,
				location: "body.workflow.steps.0",
			},
		}),
	);
	await open();
	editStored(50);
	await screen.findByRole("button", { name: "1 problem" });

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(await screen.findByText("Could not save the workflow")).toBeVisible();
	expect(saved).toHaveLength(1);
	expect(sent).toHaveLength(0);
	expect(await runButton()).toBeEnabled();
});

test("offers no Run in an old version, but shows the live run", async () => {
	// Arrange
	const v6 = storedWorkflow("raise-gas", RAISE_GAS, 6);
	server.use(
		getGetWorkflowMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === null ? V7 : v6,
		),
	);
	serveLive(liveRun());

	// Act
	await open(`?version=${v6.version.version_id}`);
	await screen.findByText(/Viewing version 6/);

	// Assert
	expect(await liveStatus()).toHaveTextContent(/Running/);
	expect(screen.getByRole("button", { name: "Cancel run" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
});

test("offers Save and run in an empty Runs tab", async () => {
	// Arrange
	const sent = answerStarts();
	await open("?tab=runs");
	const tab = await screen.findByRole("tabpanel");
	expect(within(tab).getByText("No runs yet")).toBeVisible();

	// Act
	await userEvent.click(
		within(tab).getByRole("button", { name: "Save and run" }),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
});

test("lists the run actions at the top of the Runs tab", async () => {
	// Arrange
	server.use(
		getListWorkflowRunsMockHandler(runPage(workflowRun())),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [
				{ step_key: "raise-loop/1/solve", status: "succeeded" },
			]),
		),
	);
	await open("?tab=runs&step=solve");
	const tab = await screen.findByRole("tabpanel");

	// Act
	const actions = await within(tab).findAllByRole("button");

	// Assert
	expect(actions.map((each) => each.textContent)).toEqual([
		expect.stringMatching(/^Save and run/),
		expect.stringMatching(/^Run to raise-loop\/1\/solve/),
		"Run from raise-loop/1/solvereuses run 3f9a2c71 above it",
		"Run with other inputs…",
	]);
	for (const action of actions) expect(action).toBeEnabled();
	answerStarts();
	await userEvent.click(
		within(tab).getByRole("button", { name: /^Save and run/ }),
	);
	await liveStatus();
	await waitFor(() => {
		for (const action of within(tab).getAllByRole("button"))
			expect(action).toBeDisabled();
	});
});

test("starts nothing from a toolbar while a save is in flight", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const saved: unknown[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			saved.push(await request.json());
			await held;
			const next = storedWorkflow("raise-gas", RAISE_GAS, 8);
			server.use(getGetWorkflowMockHandler(next));
			return next;
		}),
	);
	const sent = answerStarts();
	await open();
	editStored(50);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await waitFor(() => expect(saved).toHaveLength(1));

	// Act
	const solve = await screen.findByRole("treeitem", {
		name: /^Solve step solve/,
	});
	expect(
		within(solve).getByRole("button", { name: "Run to here" }),
	).toBeDisabled();
	await userEvent.click(
		within(solve).getByRole("button", { name: "Run to here" }),
	);
	release();

	// Assert
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(saved).toHaveLength(1);
	expect(sent).toHaveLength(0);
});

test("announces the live status without its ticking time", async () => {
	// Arrange
	answerStarts();
	await open();

	// Act
	await userEvent.click(await runButton());

	// Assert
	const status = await liveStatus();
	expect(
		within(status)
			.getByText(/^\d+s$/)
			.closest("[aria-hidden]"),
	).not.toBeNull();
	await userEvent.click(screen.getByRole("button", { name: "Cancel run" }));
	const dialog = await screen.findByRole("dialog", { name: "Cancel run" });
	expect(within(dialog).queryByRole("status")).toBeNull();
});

test("holds the live status's region before the run starts", async () => {
	// Arrange
	answerStarts();
	await open();
	await runButton();
	const regions = screen.getAllByRole("status");

	// Act
	await userEvent.click(await runButton());

	// Assert
	expect(regions).toContain(await liveStatus());
});

test("keeps Save version beside a live run while the draft holds edits", async () => {
	// Arrange
	serveLive(liveRun());
	await open();
	await liveStatus();

	// Act
	editStored(50);

	// Assert
	expect(
		await screen.findByRole("button", { name: /Save version/ }),
	).toBeEnabled();
});
