import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowUpdate } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowUpdate";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import {
	getGetWorkflowRunQueryKey,
	getListWorkflowsQueryKey,
	getListWorkflowsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowRunGraphMockHandler,
	getGetWorkflowRunMockHandler,
	getListWorkflowRunNodesMockHandler,
	getListWorkflowRunStepsMockHandler,
	getListWorkflowRunsMockHandler,
	getListWorkflowsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import {
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { WORKFLOW_RENAMES_CHANNEL } from "@/features/workflows/constants";
import {
	historyKey,
	useWorkflowDrafts,
} from "@/features/workflows/use-workflow-drafts";
import { olderRunsQueryKey } from "@/features/workflows/use-workflow-older-runs";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import {
	newerOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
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
import {
	pressOpen,
	RAISE_GAS,
	runGraph,
	runNodes,
	runSteps,
	storedWorkflow,
	workflowRun,
} from "@/test/workflows";

let stored: Record<string, StoredWorkflow>;

beforeEach(() => {
	stored = {
		"raise-gas": storedWorkflow("raise-gas", RAISE_GAS, 7),
		"retire-coal": storedWorkflow("retire-coal", {
			...RAISE_GAS,
			name: "retire-coal",
		}),
	};
	server.use(
		getGetWorkflowMockHandler(({ params }) => {
			const found = stored[params.name];
			if (found === undefined) throw new Error(`No workflow ${params.name}`);
			return found;
		}),
		getListWorkflowVersionsMockHandler(({ params }) => ({
			items: [stored[params.name]?.version].flatMap((each) =>
				each === undefined ? [] : [each],
			),
		})),
		getListWorkflowsMockHandler(() => ({
			items: Object.values(stored).map(({ name, version }) => ({
				name,
				version,
				latest_run: null,
			})),
		})),
		getListWorkflowRunsMockHandler({
			items: [],
			total: 0,
			limit: 10,
			offset: 0,
		}),
	);
});

// Another window's channel, which this window hears as it would another tab's.
const otherWindow = () => {
	const channel = new BroadcastChannel(WORKFLOW_RENAMES_CHANNEL);
	onTestFinished(() => channel.close());
	return channel;
};

const renamedElsewhere = (
	from: string,
	to: string,
	moved: "moved" | "kept" | "none" | "refused" = "moved",
) => {
	delete stored[from];
	stored[to] = storedWorkflow(to, { ...RAISE_GAS, name: to }, 8);
	otherWindow().postMessage({
		project: "Demo",
		from,
		to,
		isDraft: false,
		moved,
	});
};

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

test("follows a rename made in another window", async () => {
	// Arrange
	const { router } = await open("?tab=code&step=solve");
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(router.state.location.search).toEqual({ tab: "code", step: "solve" });
	expect(
		await screen.findByRole("button", {
			name: "Workflow raise-gas-price, switch network or workflow",
		}),
	).toBeVisible();
});

test("forgets the old name's workflow and reads the project's workflows again when it follows", async () => {
	// Arrange
	const { router, queryClient } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	await queryClient.fetchQuery(getListWorkflowsQueryOptions("Demo"));

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(
		queryClient.getQueryState(getListWorkflowsQueryKey("Demo"))?.isInvalidated,
	).toBe(true);
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getGetWorkflowQueryKey("Demo", "raise-gas")),
		).toBeUndefined(),
	);
});

test("forgets a rename once it has followed it", async () => {
	// Arrange
	const { router } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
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
});

test("opens a workflow that took the name it followed a rename from afresh", async () => {
	// Arrange
	const { router } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	renamedElsewhere("raise-gas", "raise-gas-price");
	await screen.findByRole("button", {
		name: "Workflow raise-gas-price, switch network or workflow",
	});
	act(() => useWorkflowPasses.getState().showOutput("load", true));
	stored["raise-gas"] = storedWorkflow("raise-gas", RAISE_GAS, 1);

	// Act
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/workflows/$workflow",
			params: { project: "Demo", workflow: "raise-gas" },
		});
	});

	// Assert
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	expect(useWorkflowPasses.getState().openOutputs).toEqual({});
});

test("stays on another workflow", async () => {
	// Arrange
	const { router } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});

	// Act
	renamedElsewhere("retire-coal", "retire-coal-2030");
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});

	// Assert
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
});

test("reads a renamed workflow's runs again on another workflow", async () => {
	// Arrange
	const ran = workflowRun({
		name: "retire-coal",
		workflow_version_id: "retire-coal-v1",
	});
	const { queryClient } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	queryClient.setQueryData(getGetWorkflowRunQueryKey(ran.id), ran);
	const oldList = workflowRunsQueryOptions("Demo", "retire-coal").queryKey;
	queryClient.setQueryData(oldList, {
		items: [ran],
		total: 1,
		limit: 10,
		offset: 0,
	});

	// Act
	renamedElsewhere("retire-coal", "retire-coal-2030");

	// Assert
	await waitFor(() =>
		expect(queryClient.getQueryState(oldList)?.isInvalidated).toBe(true),
	);
	expect(
		queryClient.getQueryState(getGetWorkflowRunQueryKey(ran.id))?.isInvalidated,
	).toBe(true);
});

test("forgets the old name's save state when it follows", async () => {
	// Arrange
	const { router } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	act(() =>
		useWorkflowSaved
			.getState()
			.setNewer("Demo", "raise-gas", "raise-gas-v6", "raise-gas-v7"),
	);

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(
		newerOf(useWorkflowSaved.getState().newer, "Demo", "raise-gas"),
	).toBeUndefined();
});

test("tells other windows of a rename made here", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = (await request.json()) as StoredWorkflowUpdate;
			return storedWorkflow(body.workflow.name, body.workflow, 8);
		}),
	);
	const heard: unknown[] = [];
	otherWindow().onmessage = (event) => heard.push(event.data);
	await open();
	await pressOpen(await screen.findByRole("button", { name: "Workflow menu" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Rename workflow" });
	const field = within(dialog).getByRole("textbox", { name: "Name" });

	// Act
	await userEvent.clear(field);
	await userEvent.type(field, "raise-gas-price");
	await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));

	// Assert
	await waitFor(() =>
		expect(heard).toEqual([
			{
				project: "Demo",
				from: "raise-gas",
				to: "raise-gas-price",
				isDraft: false,
				moved: "none",
			},
		]),
	);
});

test("keeps a viewed run when it follows a rename", async () => {
	// Arrange
	let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
	server.use(
		getListWorkflowRunsMockHandler(() => ({
			items: [run],
			total: 1,
			limit: 10,
			offset: 0,
		})),
		getGetWorkflowRunMockHandler(() => run),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router } = await open(`?run=${run.id}`);
	await screen.findByRole("status", { name: /^Viewing run/ });

	// Act
	run = { ...run, name: "raise-gas-price" };
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(
		await screen.findByRole("status", { name: /^Viewing run/ }),
	).toBeVisible();
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
});

test("keeps showing a viewed run while the new name's runs are read", async () => {
	// Arrange
	let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
	let release = () => {};
	const reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			const workflow = new URL(request.url).searchParams.get("workflow");
			if (workflow === "raise-gas-price") await reading;
			const items = [run].filter((each) => each.name === workflow);
			return { items, total: items.length, limit: 10, offset: 0 };
		}),
		getGetWorkflowRunMockHandler(() => run),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { queryClient } = await open(`?run=${run.id}`);
	await screen.findByRole("status", { name: /^Viewing run/ });

	// Act
	run = { ...run, name: "raise-gas-price" };
	renamedElsewhere("raise-gas", "raise-gas-price");
	await waitFor(() =>
		expect(
			queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(run.id))
				?.name,
		).toBe("raise-gas-price"),
	);
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	// Assert
	expect(screen.getByRole("status", { name: /^Viewing run/ })).toBeVisible();
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
	release();
});

test("keeps a viewed run that a read already answered under the new name when it follows", async () => {
	// Arrange
	let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
	server.use(
		getGetWorkflowRunMockHandler(() => run),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router, queryClient } = await open(`?run=${run.id}`);
	await screen.findByRole("status", { name: /^Viewing run/ });
	run = { ...run, name: "raise-gas-price" };
	queryClient.setQueryData(getGetWorkflowRunQueryKey(run.id), run);

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(router.state.location.search).toEqual({ run: run.id });
});

test("keeps a viewed run whose first read has not answered when it follows", async () => {
	// Arrange
	let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
	let release = () => {};
	const answered = new Promise<void>((resolve) => {
		release = resolve;
	});
	let isFirstRead = true;
	server.use(
		getGetWorkflowRunMockHandler(async () => {
			const read = run;
			if (isFirstRead) {
				isFirstRead = false;
				await answered;
			}
			return read;
		}),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router, queryClient } = await open(`?run=${run.id}`);
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});

	// Act
	run = { ...run, name: "raise-gas-price" };
	renamedElsewhere("raise-gas", "raise-gas-price");
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	release();
	await waitFor(() =>
		expect(
			queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(run.id)),
		).toBeDefined(),
	);

	// Assert
	expect(router.state.location.search).toEqual({ run: run.id });
	expect(
		queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(run.id))
			?.name,
	).toBe("raise-gas-price");
	expect(
		await screen.findByRole("status", { name: /^Viewing run/ }),
	).toBeVisible();
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
});

test("reads a viewed run again when its old-name answer lands while the editor moves", async () => {
	// Arrange
	let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
	let answerRun = () => {};
	const runAnswered = new Promise<void>((resolve) => {
		answerRun = resolve;
	});
	let openWorkflow = () => {};
	const workflowOpened = new Promise<void>((resolve) => {
		openWorkflow = resolve;
	});
	let isFirstRead = true;
	server.use(
		getGetWorkflowRunMockHandler(async () => {
			const read = run;
			if (isFirstRead) {
				isFirstRead = false;
				await runAnswered;
			}
			return read;
		}),
		getGetWorkflowMockHandler(async ({ params }) => {
			if (params.name === "raise-gas-price") await workflowOpened;
			const found = stored[params.name];
			if (found === undefined) throw new Error(`No workflow ${params.name}`);
			return found;
		}),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router, queryClient } = await open(`?run=${run.id}`);
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});

	// Act
	const unseen = run;
	run = { ...run, name: "raise-gas-price" };
	renamedElsewhere("raise-gas", "raise-gas-price");
	await waitFor(() => expect(router.state.status).toBe("pending"));
	answerRun();
	await waitFor(() =>
		expect(
			queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(run.id))
				?.name,
		).toBe(unseen.name),
	);
	openWorkflow();

	// Assert
	await waitFor(() =>
		expect(
			queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(run.id))
				?.name,
		).toBe("raise-gas-price"),
	);
	expect(router.state.location.search).toEqual({ run: run.id });
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
});

test("forgets the old name's older runs when it follows", async () => {
	// Arrange
	const { router, queryClient } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	queryClient.setQueryData(olderRunsQueryKey("Demo", "raise-gas"), {
		pages: [],
		pageParams: [],
	});

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	await waitFor(() =>
		expect(
			queryClient.getQueryData(olderRunsQueryKey("Demo", "raise-gas")),
		).toBeUndefined(),
	);
});

test("follows with its cached runs under the new name before any of them is read again", async () => {
	// Arrange
	const run = workflowRun({ workflow_version_id: "raise-gas-v7" });
	let isHeld = false;
	const held = new Promise<never>(() => {});
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			if (isHeld) await held;
			const items = [run].filter(
				(each) =>
					each.name === new URL(request.url).searchParams.get("workflow"),
			);
			return { items, total: items.length, limit: 10, offset: 0 };
		}),
		getGetWorkflowRunMockHandler(async () => {
			if (isHeld) await held;
			return run;
		}),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router, queryClient } = await open(`?run=${run.id}`);
	await screen.findByRole("status", { name: /^Viewing run/ });

	// Act
	isHeld = true;
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(
		queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(run.id))
			?.name,
	).toBe("raise-gas-price");
	expect(
		queryClient
			.getQueryData<{ items: WorkflowRun[] }>(
				workflowRunsQueryOptions("Demo", "raise-gas-price").queryKey,
			)
			?.items.map((each) => each.id),
	).toEqual([run.id]);
	expect(screen.getByRole("status", { name: /^Viewing run/ })).toBeVisible();
});

test.each([
	["the run it views", true],
	["its newest run", false],
])(
	"keeps the picked passes of %s when it follows a rename",
	async (_, isViewed) => {
		// Arrange
		let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
		server.use(
			getListWorkflowRunsMockHandler(({ request }) => {
				const items = [run].filter(
					(each) =>
						each.name === new URL(request.url).searchParams.get("workflow"),
				);
				return { items, total: items.length, limit: 10, offset: 0 };
			}),
			getGetWorkflowRunMockHandler(() => run),
			getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
			getListWorkflowRunNodesMockHandler(
				runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
			),
			getListWorkflowRunStepsMockHandler(runSteps([])),
		);
		const { router } = await open(isViewed ? `?run=${run.id}` : "");
		await waitFor(() =>
			expect(useWorkflowPasses.getState().runId).toBe(run.id),
		);
		act(() => useWorkflowPasses.getState().pick(run.id, "raise-loop", 1, 3));

		// Act
		run = { ...run, name: "raise-gas-price" };
		renamedElsewhere("raise-gas", "raise-gas-price");

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/projects/Demo/workflows/raise-gas-price",
			),
		);
		await waitFor(() =>
			expect(useWorkflowPasses.getState().runId).toBe(run.id),
		);
		expect(useWorkflowPasses.getState().picked).toEqual({ "raise-loop": 1 });
	},
);

test("stays with changes not yet written, and says the workflow was renamed", async () => {
	// Arrange
	refuseLocalStorageWrites("conductor:workflow-drafts");
	const { router } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit(
				"Demo",
				"raise-gas",
				"stored",
				(form) => ({ ...form, variables: [] }),
				{
					base: { form: RAISE_GAS, baseVersionId: "raise-gas-v7" },
				},
			),
	);

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	expect(
		await screen.findByText(
			"raise-gas was renamed to raise-gas-price in another window.",
		),
	).toBeVisible();
	expect(
		screen.getByText(
			"Copy what you need from the changes made here, then discard them.",
		),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/raise-gas",
	);
});

test.each(["kept", "refused"] as const)(
	"stays when the renaming window's browser %s the changes there",
	async (moved) => {
		// Arrange
		const { router } = await open();
		await screen.findByRole("button", {
			name: "Workflow raise-gas, switch network or workflow",
		});

		// Act
		renamedElsewhere("raise-gas", "raise-gas-price", moved);

		// Assert
		expect(
			await screen.findByText(
				"raise-gas was renamed to raise-gas-price in another window.",
			),
		).toBeVisible();
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas",
		);
		expect(
			isFollowedRename({
				project: "Demo",
				from: "raise-gas",
				to: "raise-gas-price",
				isDraft: false,
			}),
		).toBe(false);
	},
);

test("ends the old name's undo history when it follows", async () => {
	// Arrange
	const { router } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	act(() => {
		useWorkflowDrafts
			.getState()
			.edit(
				"Demo",
				"raise-gas",
				"stored",
				(form) => ({ ...form, variables: [] }),
				{ base: { form: RAISE_GAS, baseVersionId: "raise-gas-v7" } },
			);
		useWorkflowDrafts.getState().undo("Demo", "raise-gas", "stored");
	});
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);

	// Assert
	expect(
		Object.hasOwn(
			useWorkflowDrafts.getState().undone,
			historyKey("Demo", "raise-gas", "stored"),
		),
	).toBe(false);
});

test("follows a second rename heard before it has followed the first", async () => {
	// Arrange
	let isHeld = false;
	let release = () => {};
	const reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	let reads = 0;
	let secondReads = 0;
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			const workflow = new URL(request.url).searchParams.get("workflow");
			if (workflow === "gas-price") secondReads += 1;
			if (isHeld) {
				reads += 1;
				await reading;
			}
			return { items: [], total: 0, limit: 10, offset: 0 };
		}),
	);
	const { router } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	isHeld = true;
	renamedElsewhere("raise-gas", "raise-gas-price");
	await waitFor(() => expect(reads).toBeGreaterThan(0));

	// Act
	renamedElsewhere("raise-gas-price", "gas-price");
	await waitFor(() => expect(secondReads).toBeGreaterThan(0));
	release();

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/gas-price",
		),
	);
});

test("keeps the picked passes of its newest run when it follows a second rename heard before it has followed the first", async () => {
	// Arrange
	let isHeld = false;
	let release = () => {};
	const reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	let releaseSecond = () => {};
	const secondReading = new Promise<void>((resolve) => {
		releaseSecond = resolve;
	});
	let reads = 0;
	let secondReads = 0;
	let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			const workflow = new URL(request.url).searchParams.get("workflow");
			if (workflow === "gas-price") {
				secondReads += 1;
				await secondReading;
			}
			if (isHeld && workflow === "raise-gas-price") {
				reads += 1;
				await reading;
			}
			const items = [run].filter((each) => each.name === workflow);
			return { items, total: items.length, limit: 10, offset: 0 };
		}),
		getGetWorkflowRunMockHandler(() => run),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router } = await open();
	await waitFor(() => expect(useWorkflowPasses.getState().runId).toBe(run.id));
	act(() => useWorkflowPasses.getState().pick(run.id, "raise-loop", 1, 3));
	isHeld = true;
	run = { ...run, name: "raise-gas-price" };
	renamedElsewhere("raise-gas", "raise-gas-price");
	await waitFor(() => expect(reads).toBeGreaterThan(0));

	// Act
	run = { ...run, name: "gas-price" };
	renamedElsewhere("raise-gas-price", "gas-price");
	await waitFor(() => expect(secondReads).toBeGreaterThan(0));
	release();
	// Gives a read again of the name the editor shows time to land before it moves.
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});
	releaseSecond();

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/gas-price",
		),
	);
	await waitFor(() => expect(useWorkflowPasses.getState().runId).toBe(run.id));
	expect(useWorkflowPasses.getState().picked).toEqual({ "raise-loop": 1 });
});

// Holds the first rename's read of the new name's runs until `release`, once the viewed
// run's read again has given it the middle name.
const viewRunThroughTwoRenames = async () => {
	let isHeld = false;
	let release = () => {};
	const reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	let isRunHeld = false;
	let releaseRun = () => {};
	const runReading = new Promise<void>((resolve) => {
		releaseRun = resolve;
	});
	let run: WorkflowRun = workflowRun({ workflow_version_id: "raise-gas-v7" });
	server.use(
		getListWorkflowRunsMockHandler(async ({ request }) => {
			const workflow = new URL(request.url).searchParams.get("workflow");
			if (isHeld && workflow === "raise-gas-price") await reading;
			const items = [run].filter((each) => each.name === workflow);
			return { items, total: items.length, limit: 10, offset: 0 };
		}),
		getGetWorkflowRunMockHandler(async () => {
			if (isRunHeld) await runReading;
			return run;
		}),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const rendered = await open(`?run=${run.id}`);
	await waitFor(() => expect(useWorkflowPasses.getState().runId).toBe(run.id));
	act(() => useWorkflowPasses.getState().pick(run.id, "raise-loop", 1, 3));
	isHeld = true;
	run = { ...run, name: "raise-gas-price" };
	renamedElsewhere("raise-gas", "raise-gas-price");
	await waitFor(() =>
		expect(
			rendered.queryClient.getQueryData<WorkflowRun>(
				getGetWorkflowRunQueryKey(run.id),
			)?.name,
		).toBe("raise-gas-price"),
	);
	const renameAgain = (isRunReadHeld = false) => {
		isRunHeld = isRunReadHeld;
		run = { ...run, name: "gas-price" };
		renamedElsewhere("raise-gas-price", "gas-price");
	};
	return { ...rendered, runId: run.id, renameAgain, release, releaseRun };
};

test("keeps a viewed run when it follows a second rename heard before it has followed the first", async () => {
	// Arrange
	const { router, queryClient, runId, renameAgain, release } =
		await viewRunThroughTwoRenames();

	// Act
	renameAgain();
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/gas-price",
		),
	);
	release();

	// Assert
	await waitFor(() =>
		expect(
			queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(runId))
				?.name,
		).toBe("gas-price"),
	);
	expect(
		await screen.findByRole("status", { name: /^Viewing run/ }),
	).toBeVisible();
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
});

test("leaves a notebook run of the old name under that name when it follows", async () => {
	// Arrange
	const notebook = workflowRun({ workflow_version_id: null });
	const { router, queryClient } = await open();
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	queryClient.setQueryData(getGetWorkflowRunQueryKey(notebook.id), notebook);

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(
		queryClient.getQueryData<WorkflowRun>(
			getGetWorkflowRunQueryKey(notebook.id),
		)?.name,
	).toBe("raise-gas");
});

test("stops viewing a notebook run of the old name when it follows", async () => {
	// Arrange
	const notebook = workflowRun({ workflow_version_id: null });
	server.use(
		getGetWorkflowRunMockHandler(() => notebook),
		getGetWorkflowRunGraphMockHandler(runGraph(RAISE_GAS)),
		getListWorkflowRunNodesMockHandler(
			runNodes("succeeded", [{ step_key: "load", status: "succeeded" }]),
		),
		getListWorkflowRunStepsMockHandler(runSteps([])),
	);
	const { router } = await open(`?run=${notebook.id}`);
	await screen.findByRole("status", { name: /^Viewing run/ });

	// Act
	renamedElsewhere("raise-gas", "raise-gas-price");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-price",
		),
	);
	expect(router.state.location.search).not.toHaveProperty("run");
	expect(screen.queryByText(/not one of this workflow's runs/)).toBeNull();
});

test("leaves the runs of a stored workflow alone when an unsaved draft of its name is renamed", async () => {
	// Arrange
	const ran = workflowRun({ workflow_version_id: "raise-gas-v7" });
	await act(async () => {
		await useWorkflowDrafts.getState().create("Demo", "raise-gas", {
			...RAISE_GAS,
		});
	});
	const { router, queryClient } = await open("?draft=true");
	await screen.findByRole("button", {
		name: "Workflow raise-gas, switch network or workflow",
	});
	queryClient.setQueryData(getGetWorkflowRunQueryKey(ran.id), ran);

	// Act
	otherWindow().postMessage({
		project: "Demo",
		from: "raise-gas",
		to: "raise-gas-2030",
		isDraft: true,
		moved: "moved",
	});

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-2030",
		),
	);
	expect(
		queryClient.getQueryData<WorkflowRun>(getGetWorkflowRunQueryKey(ran.id))
			?.name,
	).toBe("raise-gas");
});
