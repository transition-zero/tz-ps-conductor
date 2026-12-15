import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowCopy } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowCopy";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getListWorkflowRunsMockHandler,
	getListWorkflowsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs.msw";
import {
	getCopyWorkflowMockHandler,
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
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
import { pressOpen, RAISE_GAS, storedWorkflow } from "@/test/workflows";

const V6 = storedWorkflow("raise-gas", RAISE_GAS, 6);
const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

let stored: Record<string, StoredWorkflow>;

const problem = (status: number, type: string, detail: string) =>
	HttpResponse.json({ type, title: "Refused", status, detail }, { status });

type Sent = { body: StoredWorkflowCopy; ifMatch: string | null };

function serve({
	answer,
	held = false,
}: {
	answer?: (sent: Sent) => StoredWorkflow | Response;
	held?: boolean;
} = {}) {
	const sent: Sent[] = [];
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetWorkflowMockHandler(({ params, request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === V6.version.version_id) return V6;
			const found = stored[params.name];
			if (found === undefined)
				throw problem(404, "/problems/not-found", "No such workflow.");
			return found;
		}),
		getListWorkflowVersionsMockHandler(({ params }) => ({
			items:
				params.name === "raise-gas"
					? [V6.version, V7.version]
					: [stored[params.name]?.version].flatMap((each) =>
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
		getCopyWorkflowMockHandler(async ({ request }) => {
			const each = {
				body: (await request.json()) as StoredWorkflowCopy,
				ifMatch: request.headers.get("If-Match"),
			};
			sent.push(each);
			if (held) await waiting;
			if (answer !== undefined) {
				const answered = answer(each);
				if (answered instanceof Response) throw answered;
				return answered;
			}
			const copy = storedWorkflow(each.body.name, {
				...RAISE_GAS,
				name: each.body.name,
			});
			stored[copy.name] = copy;
			return copy;
		}),
	);
	return { sent, release };
}

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const openCopy = async () => {
	await pressOpen(await screen.findByRole("button", { name: "Workflow menu" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	);
	return screen.findByRole("dialog", { name: "Make a copy of raise-gas" });
};

const nameField = (dialog: HTMLElement) =>
	within(dialog).getByRole("textbox", { name: "Name" });

const makeCopy = (dialog: HTMLElement) =>
	userEvent.click(within(dialog).getByRole("button", { name: "Make a copy" }));

const setGasPrice = (price: number) => (form: WorkflowForm) => ({
	...form,
	variables: form.variables.map((variable) =>
		variable.name === "gas_price" ? { ...variable, default: price } : variable,
	),
});

beforeEach(() => {
	stored = { "raise-gas": V7 };
});

test("offers Make a copy from the bar's menu", async () => {
	// Arrange
	serve();
	await open();

	// Act
	await pressOpen(await screen.findByRole("button", { name: "Workflow menu" }));

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	).toBeVisible();
	expect(screen.getByRole("menuitem", { name: "Rename…" })).toBeVisible();
});

test("suggests the name of a copy", async () => {
	// Arrange
	serve();
	await open();

	// Act
	const dialog = await openCopy();

	// Assert
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));
});

test("suggests the next name when the copy's name is taken", async () => {
	// Arrange
	stored["raise-gas-copy"] = storedWorkflow("raise-gas-copy", RAISE_GAS);
	serve();
	await open();

	// Act
	const dialog = await openCopy();

	// Assert
	await waitFor(() =>
		expect(nameField(dialog)).toHaveValue("raise-gas-copy-2"),
	);
});

test("suggests the next name when changes are left under the copy's name", async () => {
	// Arrange
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas-copy", "stored", setGasPrice(60), {
				base: {
					form: { ...RAISE_GAS, name: "raise-gas-copy" },
					baseVersionId: "gone",
				},
			}),
	);
	serve();
	await open();

	// Act
	const dialog = await openCopy();

	// Assert
	await waitFor(() =>
		expect(nameField(dialog)).toHaveValue("raise-gas-copy-2"),
	);
});

test("makes a copy of the current version and opens it", async () => {
	// Arrange
	const { sent } = serve();
	const { router } = await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await makeCopy(dialog);

	// Assert
	expect(await screen.findByText("Copy saved")).toBeVisible();
	expect(sent).toEqual([
		{ body: { name: "raise-gas-copy" }, ifMatch: `"${V7.version.version_id}"` },
	]);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Demo/workflows/raise-gas-copy",
		),
	);
	expect(
		await screen.findByRole("button", {
			name: "Workflow raise-gas-copy, switch network or workflow",
		}),
	).toBeVisible();
});

test("copies the version viewed", async () => {
	// Arrange
	const { sent } = serve();
	await open(`?version=${V6.version.version_id}`);
	await screen.findByRole("status", { name: /^Viewing version/ });
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await makeCopy(dialog);

	// Assert
	await screen.findByText("Copy saved");
	expect(sent).toEqual([
		{
			body: { name: "raise-gas-copy", version_id: V6.version.version_id },
			ifMatch: null,
		},
	]);
});

test("leaves the unsaved changes with the original", async () => {
	// Arrange
	serve();
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "stored", setGasPrice(50), {
				base: { form: RAISE_GAS, baseVersionId: V7.version.version_id },
			}),
	);
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "stored", setGasPrice(55)),
	);
	await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await makeCopy(dialog);

	// Assert
	await screen.findByText("Copy saved");
	await screen.findByRole("button", {
		name: "Workflow raise-gas-copy, switch network or workflow",
	});
	expect(screen.queryByText(/^Unsaved/)).toBeNull();
	expect(
		workflowDraftOf(
			useWorkflowDrafts.getState().drafts,
			"Demo",
			"raise-gas",
			"stored",
		)?.edits,
	).toBe(2);
});

test("stays where the person went while it waits to keep the original's changes", async () => {
	// Arrange
	stored["retire-coal"] = storedWorkflow("retire-coal", {
		...RAISE_GAS,
		name: "retire-coal",
	});
	serve();
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "stored", setGasPrice(50), {
				base: { form: RAISE_GAS, baseVersionId: V7.version.version_id },
			}),
	);
	const { router } = await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));
	const release = holdElsewhere("conductor:workflow-drafts");
	await waitFor(async () =>
		expect((await navigator.locks.query()).held).toHaveLength(1),
	);
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "stored", setGasPrice(55)),
	);
	await makeCopy(dialog);
	await screen.findByText("Copy saved");
	expect(useWorkflowDrafts.getState().unwritten).not.toEqual({});

	// Act
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/workflows/$workflow",
			params: { project: "Demo", workflow: "retire-coal" },
			ignoreBlocker: true,
		});
	});
	release();

	// Assert
	await waitFor(() =>
		expect(useWorkflowDrafts.getState().unwritten).toEqual({}),
	);
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(router.state.location.pathname).toBe(
		"/projects/Demo/workflows/retire-coal",
	);
});

test("refuses a taken name", async () => {
	// Arrange
	stored["retire-coal"] = storedWorkflow("retire-coal", RAISE_GAS);
	const { sent } = serve();
	await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await userEvent.clear(nameField(dialog));
	await userEvent.type(nameField(dialog), "retire-coal");
	await makeCopy(dialog);

	// Assert
	expect(
		await within(dialog).findByText(
			"This project already has a workflow named retire-coal.",
		),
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
				"Project Demo already has a workflow named raise-gas-copy.",
			),
	});
	await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await makeCopy(dialog);

	// Assert
	expect(
		await within(dialog).findByText(
			"Project Demo already has a workflow named raise-gas-copy.",
		),
	).toBeVisible();
	expect(nameField(dialog)).toHaveAttribute("aria-invalid", "true");
});

test("says someone saved a newer version", async () => {
	// Arrange
	serve({
		answer: () => {
			stored["raise-gas"] = storedWorkflow("raise-gas", RAISE_GAS, 8);
			return problem(
				412,
				"/problems/precondition-failed",
				"raise-gas is at version 8.",
			);
		},
	});
	await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await makeCopy(dialog);

	// Assert
	expect(
		await within(dialog).findByText(
			"Someone saved a newer version since you opened this. Make the copy again to copy it.",
		),
	).toBeVisible();
});

test("shows the server's reason a version cannot be copied", async () => {
	// Arrange
	serve({
		answer: () =>
			problem(
				409,
				"/problems/workflow-unreadable",
				"The step package old-steps is not installed.",
			),
	});
	await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await makeCopy(dialog);

	// Assert
	expect(
		await within(dialog).findByText(
			"The step package old-steps is not installed.",
		),
	).toBeVisible();
	expect(nameField(dialog)).toHaveAttribute("aria-invalid", "false");
});

test("shows Making a copy… while it is sent", async () => {
	// Arrange
	const { release } = serve({ held: true });
	await open();
	const dialog = await openCopy();
	await waitFor(() => expect(nameField(dialog)).toHaveValue("raise-gas-copy"));

	// Act
	await makeCopy(dialog);

	// Assert
	expect(
		await within(dialog).findByRole("button", { name: "Making a copy…" }),
	).toBeDisabled();
	release();
	await screen.findByText("Copy saved");
});
