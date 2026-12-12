import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getRestoreWorkflowVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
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

const V6_FORM: WorkflowForm = {
	...RAISE_GAS,
	variables: RAISE_GAS.variables.map((variable) =>
		variable.name === "gas_price" ? { ...variable, default: 40 } : variable,
	),
};

const V6 = storedWorkflow("raise-gas", V6_FORM, 6);
const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);
const V8_BY_OTHER = storedWorkflow("raise-gas", RAISE_GAS, 8);

const restoredAs = (number: number, from: StoredWorkflow = V6) => {
	const stored = storedWorkflow("raise-gas", from.workflow, number);
	return {
		...stored,
		code: from.code,
		version: { ...stored.version, restored_from: from.version.version_id },
	};
};

let current: StoredWorkflow = V7;

const serve = (viewed: StoredWorkflow = V6) =>
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) return current;
			if (asked === viewed.version.version_id) return viewed;
			throw new Error(`No version ${asked}`);
		}),
		getListWorkflowVersionsMockHandler(() => ({
			items: [viewed.version, current.version],
		})),
	);

// Answers each restore with `answer`, recording the If-Match each sent.
const serveRestore = (answer: (call: number) => StoredWorkflow | Response) => {
	const sent: (string | null)[] = [];
	server.use(
		getRestoreWorkflowVersionMockHandler(({ request }) => {
			sent.push(request.headers.get("If-Match"));
			const answered = answer(sent.length);
			if (answered instanceof Response) throw answered;
			current = answered;
			return answered;
		}),
	);
	return sent;
};

const open = (viewed: StoredWorkflow = V6) =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas?version=${viewed.version.version_id}`,
	});

const banner = () => screen.findByRole("status", { name: /^Viewing version/ });

const openDialog = async () => {
	await userEvent.click(
		within(await banner()).getByRole("button", {
			name: "Restore this version…",
		}),
	);
	return screen.findByRole("dialog");
};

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
			{ base: { form: RAISE_GAS, baseVersionId: V7.version.version_id } },
		),
	);

beforeEach(() => {
	current = V7;
	serve();
});

test("restores a version as a new one", async () => {
	// Arrange
	const sent = serveRestore(() => restoredAs(8));
	await open();
	const dialog = await openDialog();
	expect(within(dialog).getByText("Restore version 6?")).toBeVisible();
	expect(
		within(dialog).getByText(
			"It is saved as version 8. Every earlier version stays in the history.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Restore" }),
	);

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	expect(
		screen.getByText("raise-gas is back to how version 6 was."),
	).toBeVisible();
	expect(sent).toEqual([`"${V7.version.version_id}"`]);
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /^Viewing/ })).toBeNull(),
	);
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(screen.getByText("v8")).toBeVisible();
	expect(
		await screen.findByRole("button", { name: "V8, open versions" }),
	).toBeVisible();
	const inputs = await screen.findByRole("group", { name: "Inputs" });
	expect(within(inputs).getByText("40")).toBeVisible();
	expect(within(inputs).getAllByRole("button").length).toBeGreaterThan(0);
});

test("warns that unsaved changes are discarded, and discards them", async () => {
	// Arrange
	serveRestore(() => restoredAs(8));
	editStored(50);
	editStored(55);
	editStored(60);
	await open();

	// Act
	const dialog = await openDialog();

	// Assert
	expect(
		within(dialog).getByText("Your 3 unsaved changes are discarded."),
	).toBeVisible();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Restore" }),
	);
	await screen.findByText("Saved v8");
	await waitFor(() => expect(screen.queryByText(/^Unsaved/)).toBeNull());
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
});

test("refreshes the versions when someone saved since, and restores on the second try", async () => {
	// Arrange
	const sent = serveRestore((call) => {
		if (call === 1) {
			current = V8_BY_OTHER;
			return HttpResponse.json(
				{
					type: "/problems/precondition-failed",
					title: "Precondition failed",
					status: 412,
					detail: "raise-gas is at version 8.",
				},
				{ status: 412 },
			);
		}
		return restoredAs(9);
	});
	await open();
	const dialog = await openDialog();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Restore" }),
	);

	// Assert
	expect(
		await within(dialog).findByText(
			"Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.",
		),
	).toBeVisible();
	expect(
		await within(dialog).findByText(
			"It is saved as version 9. Every earlier version stays in the history.",
		),
	).toBeVisible();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Restore" }),
	);
	expect(await screen.findByText("Saved v9")).toBeVisible();
	expect(sent).toEqual([
		`"${V7.version.version_id}"`,
		`"${V8_BY_OTHER.version.version_id}"`,
	]);
});

test("shows the server's refusal", async () => {
	// Arrange
	serveRestore(() =>
		HttpResponse.json(
			{
				type: "/problems/validation",
				title: "Unprocessable",
				status: 422,
				detail: "The step package old-steps is not installed.",
			},
			{ status: 422 },
		),
	);
	await open();
	const dialog = await openDialog();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Restore" }),
	);

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The step package old-steps is not installed.",
	);
	expect(screen.getByRole("dialog")).toBeVisible();
});

test("cancels without writing", async () => {
	// Arrange
	const sent = serveRestore(() => restoredAs(8));
	await open();
	const dialog = await openDialog();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(sent).toEqual([]);
	expect(await banner()).toBeVisible();
});

test("restores an old version that cannot be read as steps", async () => {
	// Arrange
	const unreadable: StoredWorkflow = {
		...V6,
		workflow: null,
		code: "# raise_gas.py at version 6\n",
		unreadable_reason: "The step package old-steps is not installed.",
	};
	serve(unreadable);
	const sent = serveRestore(() => ({
		...restoredAs(8, unreadable),
		unreadable_reason: unreadable.unreadable_reason,
	}));
	await open(unreadable);
	const dialog = await openDialog();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Restore" }),
	);

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	expect(sent).toHaveLength(1);
});
