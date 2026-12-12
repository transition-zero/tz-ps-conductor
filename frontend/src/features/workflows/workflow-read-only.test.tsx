import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	act,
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

const V1 = storedWorkflow("raise-gas", V1_FORM, 1, { code: V1_CODE });

const V2 = storedWorkflow("raise-gas", RAISE_GAS, 2);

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
