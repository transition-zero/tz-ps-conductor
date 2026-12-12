import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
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
import { RAISE_GAS, storedWorkflow } from "@/test/workflows";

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

const serveVersions = (versions: Record<string, StoredWorkflow | Response>) =>
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			const answer = asked === null ? V2 : versions[asked];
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
			return { code: "# checked", refusal: null };
		}),
	);

	// Act
	await open(`?version=${V1.version.version_id}&tab=code`);

	// Assert
	expect(await screen.findByText(/at version 1/)).toBeVisible();
	expect(screen.queryByText("· the draft as it stands")).toBeNull();
	await waitFor(() =>
		expect(
			checks.some((sent) => JSON.stringify(sent).includes('"default":40')),
		).toBe(false),
	);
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
	await open(`?version=${V1.version.version_id}&step=solve`);
	const solve = await pill("Solve step solve");

	// Act
	solve.focus();
	fireEvent.keyDown(solve, { key: "Backspace" });
	fireEvent.keyDown(solve, { key: "d", ...MOD });
	fireEvent.keyDown(solve, { key: "ArrowUp", altKey: true });
	await userEvent.keyboard("{Meta>}z{/Meta}");
	await userEvent.keyboard("{Control>}z{/Control}");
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
	const shown = await screen.findByRole("status", { name: /Viewing version/ });
	expect(
		within(shown).getByRole("button", { name: "Back to editing" }),
	).toBeVisible();
	expect(within(shown).queryByRole("button", { name: /Restore/ })).toBeNull();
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
