import { getGetCapabilitiesQueryKey } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { ON_MAC } from "@/features/drafts/constants";
import { CHECK_PAUSE_MS } from "@/features/workflows/constants";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";
import {
	EXTRA_STEPS,
	RAISE_GAS,
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const V1_FORM: WorkflowForm = {
	...RAISE_GAS,
	variables: RAISE_GAS.variables.map((variable) =>
		variable.name === "gas_price" ? { ...variable, default: 40 } : variable,
	),
	steps: RAISE_GAS.steps.map((node) =>
		node.kind === "loop_until"
			? {
					...node,
					body: node.body.filter(
						(each) => each.kind !== "step" || each.id !== "raise",
					),
				}
			: node,
	),
};

const V1_CODE = "# raise_gas.py at version 1\ndef raise_gas(): ...\n";

const TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60_000).toISOString();

const V1_BASE = storedWorkflow("raise-gas", V1_FORM, 1, { code: V1_CODE });

const V1: StoredWorkflow = {
	...V1_BASE,
	version: { ...V1_BASE.version, created_at: TWO_HOURS_AGO },
};

const V2 = storedWorkflow("raise-gas", RAISE_GAS, 2);

const MOD = ON_MAC ? { metaKey: true } : { ctrlKey: true };

const serveVersions = (
	versions: Record<string, StoredWorkflow | Response>,
	current: StoredWorkflow = V2,
) =>
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			const answer = asked === null ? current : versions[asked];
			if (answer === undefined) throw new Error(`No version ${asked}`);
			if (answer instanceof Response) throw answer;
			return answer;
		}),
	);

const open = (search: string) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const pill = (name: string) => screen.findByRole("treeitem", { name });

const controlsIn = (element: HTMLElement) => [
	...within(element).queryAllByRole("button"),
	...within(element).queryAllByRole("combobox"),
];

const inputs = () => screen.findByRole("group", { name: "Inputs" });

const editStored = (price: number) =>
	act(() =>
		useWorkflowDrafts.getState().edit(
			"Demo",
			"raise-gas",
			"stored",
			(form) => ({
				...form,
				variables: form.variables.map((variable) =>
					variable.name === "gas_price"
						? { ...variable, default: price }
						: variable,
				),
			}),
			{ base: { form: RAISE_GAS, baseVersionId: V2.version.version_id } },
		),
	);

beforeEach(() => {
	serveVersions({ [V1.version.version_id]: V1 });
});

test("draws an old version's steps read-only", async () => {
	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	const solve = await pill("Solve step solve");
	expect(screen.queryByRole("treeitem", { name: "Change step raise" })).toBe(
		null,
	);
	expect(within(await inputs()).getByText("40")).toBeVisible();
	expect(screen.queryByRole("button", { name: /^Add a step/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /Add input/ })).toBeNull();
	expect(within(solve).getByText("continue")).toBeVisible();
	expect(controlsIn(solve)).toHaveLength(0);
});

test("draws an old version's changes and save target as text", async () => {
	// Arrange
	serveVersions({ [V1.version.version_id]: { ...V1, workflow: RAISE_GAS } });

	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	const raise = await pill("Change step raise");
	expect(within(raise).getByText("p_nom")).toBeVisible();
	expect(within(raise).getByText("add")).toBeVisible();
	expect(controlsIn(raise)).toHaveLength(0);
	const save = await pill("Save step save");
	expect(within(save).getByText("as new version of")).toBeVisible();
	expect(controlsIn(save)).toHaveLength(0);
});

test("shows an old version's code in the Code tab", async () => {
	// Arrange
	const checks: unknown[] = [];
	server.use(
		getCheckWorkflowMockHandler(async ({ request }) => {
			checks.push(await request.json());
			return { code: "# checked", refusal: null, functions: [] };
		}),
	);

	vi.useFakeTimers({ shouldAdvanceTime: true });
	onTestFinished(() => {
		vi.useRealTimers();
	});

	// Act
	const { queryClient } = await open(
		`?version=${V1.version.version_id}&tab=code`,
	);

	// Assert
	expect(await screen.findByText(/at version 1/)).toBeVisible();
	expect(screen.queryByText("· the draft as it stands")).toBeNull();
	await waitFor(() => expect(checks.length).toBeGreaterThan(0));
	await act(async () => {
		await vi.advanceTimersByTimeAsync(2 * CHECK_PAUSE_MS);
	});
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(checks).toEqual([{ workflow: RAISE_GAS }]);
	expect(
		queryClient
			.getQueryCache()
			.findAll({ queryKey: ["workflow-check"] })
			.filter((query) => query.queryKey[2] === undefined),
	).toHaveLength(0);
});

test("hides the draft controls and Save version while a version is viewed", async () => {
	// Arrange
	editStored(50);
	editStored(55);

	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	await pill("Solve step solve");
	expect(screen.getByText("Unsaved · 2 changes")).toBeVisible();
	expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
	expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
	expect(screen.queryByRole("button", { name: /Save version/ })).toBeNull();
	expect(screen.queryByText("No problems")).toBeNull();
	expect(screen.queryByText("Checking…")).toBeNull();
});

test("offers no edit while the current version is unknown and an old one is asked for", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	let isUnavailable = true;
	server.use(
		getGetCapabilitiesMockHandler(() => {
			const served = capabilities();
			return isUnavailable
				? {
						...served,
						workflow_runs: {
							...served.workflow_runs,
							is_available: false,
							reason: "workflow-engine-not-installed",
						},
					}
				: served;
		}),
		getGetWorkflowMockHandler(async ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === V1.version.version_id) return V1;
			await held;
			return V2;
		}),
	);
	editStored(50);

	const { queryClient } = await open(`?version=${V1.version.version_id}`);

	// Act
	isUnavailable = false;
	await act(async () => {
		await queryClient.invalidateQueries({
			queryKey: getGetCapabilitiesQueryKey(),
		});
	});

	// Assert
	expect(await screen.findByText("Viewing version…")).toBeVisible();
	expect(screen.queryByRole("button", { name: /Add input/ })).toBeNull();
	release();
	expect(await screen.findByText("Viewing version 1")).toBeVisible();
});

test("edits when the version named is the current one", async () => {
	// Act
	const { router } = await open(`?version=${V2.version.version_id}`);

	// Assert
	const solve = await pill("Solve step solve");
	expect(controlsIn(solve).length).toBeGreaterThan(0);
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("version"),
	);
});

test("selects and folds in an old version", async () => {
	// Arrange
	const { router } = await open(`?version=${V1.version.version_id}`);

	// Act
	await userEvent.click(await pill("Solve step solve"));
	await userEvent.click(screen.getByRole("tab", { name: "Step" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toMatchObject({ step: "solve" }),
	);
	expect(router.state.location.search).toMatchObject({
		version: V1.version.version_id,
	});
	expect(screen.queryByRole("button", { name: "Delete step" })).toBeNull();
	expect(controlsIn(screen.getByRole("tabpanel"))).toHaveLength(0);
	expect(screen.getByRole("textbox", { name: "On infeasible" })).toHaveValue(
		"continue",
	);
	await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));
	expect(await screen.findByText("1 step")).toBeVisible();
});

const banner = () => screen.findByRole("status", { name: /Viewing version/ });

test("keeps a fold of a frame only the current workflow holds while an old version is viewed", async () => {
	// Arrange
	useWorkflowFolds.setState({ folds: {} });
	const unlooped = storedWorkflow(
		"raise-gas",
		{
			...RAISE_GAS,
			steps: RAISE_GAS.steps.filter((node) => node.kind === "step"),
		},
		1,
	);
	serveVersions({ [unlooped.version.version_id]: unlooped });
	useWorkflowFolds
		.getState()
		.setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true);
	await open(`?version=${unlooped.version.version_id}`);
	await pill("Load step load");

	// Act
	await backToEditing();

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /Viewing/ })).toBeNull(),
	);
	expect(
		await screen.findByRole("button", { name: "Unfold raise-loop" }),
	).toBeVisible();
});

test("leaves the editing folds alone when Collapse all folds an old version", async () => {
	// Arrange
	useWorkflowFolds.setState({ folds: {} });
	await open(`?version=${V1.version.version_id}`);
	await userEvent.click(
		await screen.findByRole("button", { name: "Collapse all" }),
	);
	await screen.findByRole("button", { name: "Unfold raise-loop" });

	// Act
	await backToEditing();

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /Viewing/ })).toBeNull(),
	);
	expect(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	).toBeVisible();
});

test("names the version viewed and when it was saved", async () => {
	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	const shown = await banner();
	expect(within(shown).getByText("Viewing version 1")).toBeVisible();
	expect(within(shown).getByText("Saved 2h ago")).toBeVisible();
	expect(within(shown).queryByText(/by/)).toBeNull();
});

test("names who saved a version when the server says", async () => {
	// Arrange
	serveVersions({
		[V1.version.version_id]: {
			...V1,
			version: { ...V1.version, author: "Priya" },
		},
	});

	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	expect(
		within(await banner()).getByText("Saved 2h ago by Priya"),
	).toBeVisible();
});

test("goes back to editing", async () => {
	// Arrange
	const { router } = await open(
		`?version=${V1.version.version_id}&tab=step&step=solve`,
	);

	// Act
	await userEvent.click(
		within(await banner()).getByRole("button", { name: "Back to editing" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /Viewing/ })).toBeNull(),
	);
	expect(router.state.location.search).not.toHaveProperty("version");
	expect(router.state.location.search).toMatchObject({
		tab: "step",
		step: "solve",
	});
	expect(controlsIn(await pill("Solve step solve")).length).toBeGreaterThan(0);
});

test("keeps the draft untouched while a version is viewed", async () => {
	// Arrange
	editStored(50);
	editStored(55);
	const before = useWorkflowDrafts.getState().drafts;
	const { router } = await open(`?version=${V1.version.version_id}&step=solve`);
	const solve = await pill("Solve step solve");

	// Act
	solve.focus();
	fireEvent.keyDown(solve, { key: "Backspace" });
	fireEvent.keyDown(solve, { key: "d", ...MOD });
	fireEvent.keyDown(solve, { key: "ArrowUp", altKey: true });
	await userEvent.keyboard("{Meta>}z{/Meta}");
	await userEvent.keyboard("{Control>}z{/Control}");

	// Assert
	expect(router.state.location.search).toMatchObject({ step: "solve" });

	// Act
	await userEvent.click(
		within(await banner()).getByRole("button", { name: "Back to editing" }),
	);

	// Assert
	expect(useWorkflowDrafts.getState().drafts).toEqual(before);
	expect(await screen.findByText("Unsaved · 2 changes")).toBeVisible();
	expect(await pill("Solve step solve")).toBeVisible();
	await userEvent.click(screen.getByRole("button", { name: /Undo/ }));
	expect(await screen.findByText("Unsaved · 1 change")).toBeVisible();
});

test("selects nothing in a version that lacks the selected step", async () => {
	// Arrange
	const { router } = await open(
		`?version=${V1.version.version_id}&tab=step&step=raise`,
	);
	await banner();

	// Assert
	expect(await screen.findByText("Select a step.")).toBeVisible();
	await userEvent.click(screen.getByRole("tab", { name: "Code" }));
	expect(document.querySelector("[data-marked]")).toBeNull();

	// Act
	await userEvent.click(
		within(await banner()).getByRole("button", { name: "Back to editing" }),
	);

	// Assert
	expect(router.state.location.search).toMatchObject({ step: "raise" });
	await userEvent.click(screen.getByRole("tab", { name: "Step" }));
	expect(await screen.findByText("workflow.change")).toBeVisible();
});

test("shows a version that is not in the history as not found", async () => {
	// Arrange
	serveVersions({
		gone: HttpResponse.json(
			{
				type: "/problems/version-not-found",
				title: "Not found",
				status: 404,
				detail: "raise-gas has no version gone.",
			},
			{ status: 404 },
		),
	});

	// Act
	await open("?version=gone");

	// Assert
	expect(
		await screen.findByText("This version is not in the workflow's history."),
	).toBeVisible();
	const shown = await screen.findByRole("status", {
		name: "Viewing an earlier version",
	});
	expect(
		within(shown).getByRole("button", { name: "Back to editing" }),
	).toBeVisible();
	expect(within(shown).queryByRole("button", { name: /Restore/ })).toBeNull();
	expect(
		screen.getByRole("button", {
			name: "Earlier version, read-only, open versions",
		}),
	).toBeVisible();
});

test("settles the banner and the version chip when a version will not load", async () => {
	// Arrange
	serveVersions({
		[V1.version.version_id]: HttpResponse.json(
			{ type: "about:blank", title: "Server error", status: 500 },
			{ status: 500 },
		),
	});

	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	expect(await screen.findByText("Could not load this version.")).toBeVisible();
	expect(
		screen.getByRole("status", { name: "Viewing an earlier version" }),
	).toBeVisible();
	expect(
		screen.getByRole("button", {
			name: "Earlier version, read-only, open versions",
		}),
	).toBeVisible();
	expect(screen.queryByText(/…/)).toBeNull();
});

test("settles the Code tab when a version will not load", async () => {
	// Arrange
	serveVersions({
		[V1.version.version_id]: HttpResponse.json(
			{ type: "about:blank", title: "Server error", status: 500 },
			{ status: 500 },
		),
	});

	// Act
	await open(`?version=${V1.version.version_id}&tab=code`);

	// Assert
	const code = await screen.findByRole("tabpanel", { name: "Code" });
	expect(
		await within(code).findByText("Could not load this version."),
	).toBeVisible();
});

test("shows a version the server cannot read as an id as not found", async () => {
	// Arrange
	serveVersions({
		"@head": HttpResponse.json(
			{
				type: "/problems/validation",
				title: "Unprocessable",
				status: 422,
				detail: "version: String should match pattern '^$|^[^@]'",
			},
			{ status: 422 },
		),
	});

	// Act
	await open(`?version=${encodeURIComponent("@head")}`);

	// Assert
	expect(
		await screen.findByText("This version is not in the workflow's history."),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("shows an old version that cannot be read as steps", async () => {
	// Arrange
	serveVersions({
		[V1.version.version_id]: {
			...V1,
			workflow: null,
			unreadable_reason: "The step package old-steps is not installed.",
		},
	});

	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	expect(
		await screen.findByText("This workflow cannot be shown as steps."),
	).toBeVisible();
	expect(
		screen.getByText("The step package old-steps is not installed."),
	).toBeVisible();
	expect(screen.getByRole("tab", { name: "Code" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(await screen.findByText(/at version 1/)).toBeVisible();
});

test("offers to try again when a version will not load", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) return V2;
			reads += 1;
			if (reads === 1)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				);
			return V1;
		}),
	);
	await open(`?version=${V1.version.version_id}`);

	// Act
	expect(await screen.findByText("Could not load this version.")).toBeVisible();
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await pill("Solve step solve")).toBeVisible();
});

const withRaise = (form: WorkflowForm, raise: WorkflowNode): WorkflowForm => ({
	...form,
	steps: form.steps.map((node) =>
		node.kind === "loop_until"
			? {
					...node,
					body: node.body.map((each) =>
						each.kind === "step" && each.id === "raise" ? raise : each,
					),
				}
			: node,
	),
});

const viewVersion = (router: Awaited<ReturnType<typeof open>>["router"]) =>
	act(async () => {
		await router.navigate({
			to: ".",
			search: (prev: Record<string, unknown>) => ({
				...prev,
				version: V1.version.version_id,
			}),
		});
	});

const backToEditing = async () =>
	userEvent.click(
		within(await banner()).getByRole("button", { name: "Back to editing" }),
	);

// With the version read, the canvas stays mounted when it is viewed again.
const openVersionThenEdit = async () => {
	const opened = await open(`?version=${V1.version.version_id}`);
	await pill("Solve step solve");
	await backToEditing();
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /Viewing/ })).toBeNull(),
	);
	return opened;
};

test("closes the discard dialog when a version is viewed, and keeps the edits", async () => {
	// Arrange
	editStored(50);
	const { router } = await openVersionThenEdit();
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	expect(await screen.findByRole("dialog")).toBeVisible();
	const before = useWorkflowDrafts.getState().drafts;

	// Act
	await viewVersion(router);

	// Assert
	await banner();
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await backToEditing();
	await screen.findByText("Unsaved · 1 change");
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(useWorkflowDrafts.getState().drafts).toEqual(before);
});

test("closes a fixed value being entered for an amount when a version is viewed", async () => {
	// Arrange
	const raise: WorkflowNode = {
		kind: "step",
		id: "raise",
		step: "workflow.change",
		input: { $loop_input: {} },
		keywords: {
			component_type: "Generator",
			name: "gas",
			p_nom: { $add: { $var: "gas_price" } },
		},
	};
	serveVersions(
		{
			[V1.version.version_id]: { ...V1, workflow: withRaise(RAISE_GAS, raise) },
		},
		{ ...V2, workflow: withRaise(RAISE_GAS, raise) },
	);
	const { router } = await openVersionThenEdit();
	const step = await pill("Change step raise");
	await userEvent.click(
		within(step).getByRole("button", { name: "Amount of p_nom: gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);
	await screen.findByRole("textbox", { name: "Amount of p_nom" });

	// Act
	await viewVersion(router);

	// Assert
	await banner();
	const viewed = await pill("Change step raise");
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "Amount of p_nom" }),
		).toBeNull(),
	);
	expect(within(viewed).getByText("gas_price")).toBeVisible();
	await backToEditing();
	expect(
		await within(await pill("Change step raise")).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	).toBeVisible();
	expect(screen.queryByRole("textbox", { name: "Amount of p_nom" })).toBeNull();
});

test("closes the step picker when a version is viewed, and leaves it closed", async () => {
	// Arrange
	const { router } = await openVersionThenEdit();
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: /^Add a step/ })
		)[0] as HTMLElement,
	);
	expect(await screen.findByRole("dialog")).toBeVisible();

	// Act
	await viewVersion(router);

	// Assert
	await banner();
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await backToEditing();
	await pill("Solve step solve");
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("keeps an old version's keywords out of the step's names held for editing", async () => {
	// Arrange
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		}),
	);
	const sum: WorkflowNode = { kind: "step", id: "sum", step: "extra.combine" };
	serveVersions(
		{
			[V1.version.version_id]: {
				...V1,
				workflow: {
					...RAISE_GAS,
					steps: [{ ...sum, keywords: { values: [1, 2] } }],
				},
			},
		},
		{ ...V2, workflow: { ...RAISE_GAS, steps: [sum] } },
	);
	await open(`?version=${V1.version.version_id}`);
	await pill("Combine step sum");
	await backToEditing();

	// Act
	const step = await pill("Combine step sum");
	await userEvent.click(
		within(step).getByRole("button", { name: "Read values from…" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /gas_price/ }),
	);

	// Assert
	await waitFor(() =>
		expect(
			useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form
				.steps[0],
		).toEqual({ ...sum, input: { $var: "gas_price" } }),
	);
});

test("names a read-only reference by what it reads", async () => {
	// Arrange
	const save = {
		kind: "step" as const,
		id: "save",
		step: "workflow.save",
		keywords: { as_new_version_of: { $var: "gone_input" } },
	};
	serveVersions({
		[V1.version.version_id]: {
			...V1,
			workflow: {
				...V1_FORM,
				steps: V1_FORM.steps.map((node) =>
					node.kind === "step" && node.id === "save" ? save : node,
				),
			},
		},
	});

	// Act
	await open(`?version=${V1.version.version_id}`);

	// Assert
	const step = await pill("Save step save");
	expect(
		within(step).getByText(/: needs a source; gone_input is gone$/),
	).toBeInTheDocument();
	expect(
		within(await pill("Load step load")).getByText(/: base$/),
	).toBeInTheDocument();
});

test("draws a network the step reads from nowhere as an empty field", async () => {
	// Act
	await open(`?version=${V1.version.version_id}&tab=step&step=solve`);

	// Assert
	await banner();
	expect(await screen.findByRole("textbox", { name: "Net" })).toHaveValue("");
	expect(screen.queryByText("Choose what it reads")).toBeNull();
});

test("edits a workflow with functions", async () => {
	// Arrange
	const withFunctions: WorkflowForm = { ...TOP_UP_GAS, name: "raise-gas" };
	serveVersions({}, storedWorkflow("raise-gas", withFunctions, 2));
	server.use(
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
	const sent: WorkflowForm[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			const body = await request.json();
			sent.push(body.workflow);
			return storedWorkflow("raise-gas", body.workflow, 3);
		}),
	);
	await open("");
	const head = await pill("add-gas head-start");

	// Act
	await userEvent.click(within(head).getByRole("button", { name: "Mw" }));
	const field = await screen.findByRole("textbox", { name: "Mw" });
	await userEvent.clear(field);
	await userEvent.type(field, "15{Enter}");
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	expect(
		screen.queryByText("Functions are edited in code for now."),
	).toBeNull();
	await waitFor(() => expect(sent).toHaveLength(1));
	const call = sent[0]?.steps[1];
	expect(call?.kind === "call" ? call.arguments : undefined).toEqual({
		mw: 15,
	});
});

test("offers to view, not edit, a call's function in a version", async () => {
	// Arrange
	const v1 = storedWorkflow(
		"raise-gas",
		{ ...TOP_UP_GAS, name: "raise-gas" },
		1,
	);
	serveVersions({ [v1.version.version_id]: v1 });
	server.use(
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);

	// Act
	await open(`?version=${v1.version.version_id}&tab=step&step=head-start`);

	// Assert
	const shown = within(await screen.findByRole("tabpanel"));
	expect(
		await shown.findByRole("button", { name: "View function" }),
	).toBeVisible();
	expect(shown.queryByRole("button", { name: "Edit function" })).toBeNull();
});
