import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getRestoreWorkflowVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { renameMutationKey } from "@/features/workflows/use-workflow-rename";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { refuseLocalStorageWrites } from "@/test/local-storage";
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
import { anotherTab, holdElsewhere } from "@/test/web-locks";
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

const gate = () => {
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { waiting, release };
};

// Answers each restore with `answer`, recording the If-Match each sent; held until
// `release` when `held`.
const serveHeldRestore = (
	answer: (call: number) => StoredWorkflow | Response,
	{ held = true } = {},
) => {
	const sent: (string | null)[] = [];
	const { waiting, release } = gate();
	server.use(
		getRestoreWorkflowVersionMockHandler(async ({ request }) => {
			sent.push(request.headers.get("If-Match"));
			if (held) await waiting;
			const answered = answer(sent.length);
			if (answered instanceof Response) throw answered;
			current = answered;
			return answered;
		}),
	);
	return { sent, release };
};

const serveRestore = (answer: (call: number) => StoredWorkflow | Response) =>
	serveHeldRestore(answer, { held: false }).sent;

const stale = () =>
	HttpResponse.json(
		{
			type: "/problems/precondition-failed",
			title: "Precondition failed",
			status: 412,
			detail: "raise-gas is at version 8.",
		},
		{ status: 412 },
	);

const refusal = () =>
	HttpResponse.json(
		{
			type: "/problems/validation",
			title: "Unprocessable",
			status: 422,
			detail: "The step package old-steps is not installed.",
		},
		{ status: 422 },
	);

// Holds every read of the current workflow until `release`, answering what `answer` gives.
const holdCurrentReads = (
	answer: () => StoredWorkflow | Response,
	entered: () => void = () => {},
) => {
	const { waiting, release } = gate();
	server.use(
		getGetWorkflowMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === V6.version.version_id) return V6;
			entered();
			await waiting;
			const answered = answer();
			if (answered instanceof Response) throw answered;
			return answered;
		}),
	);
	return release;
};

const DRAFTS_KEY = "conductor:workflow-drafts";

const storedPrice = () =>
	useWorkflowDrafts
		.getState()
		.drafts.Demo?.["raise-gas"]?.stored?.form.variables.find(
			(variable) => variable.name === "gas_price",
		)?.default;

const restoreButton = (dialog: HTMLElement) =>
	within(dialog).getByRole("button", { name: "Restore" });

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

test("offers no restore while the workflow is renamed", async () => {
	// Arrange
	const { queryClient } = await open();
	await banner();

	// Act
	act(() => {
		void queryClient
			.getMutationCache()
			.build(queryClient, {
				mutationKey: renameMutationKey("Demo", "raise-gas"),
				mutationFn: () => new Promise<never>(() => {}),
			})
			.execute(undefined);
	});

	// Assert
	await waitFor(() =>
		expect(
			within(
				screen.getByRole("status", { name: /^Viewing version/ }),
			).getByRole("button", { name: "Restore this version…" }),
		).toBeDisabled(),
	);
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
			return stale();
		}
		return restoredAs(9);
	});
	editStored(50);
	editStored(55);
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});
	const before = useWorkflowDrafts.getState().drafts;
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
	expect(useWorkflowDrafts.getState().drafts).toEqual(before);
	expect(localStorage.getItem("conductor:workflow-drafts")).toContain(
		'"edits":2',
	);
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
	serveRestore(refusal);
	editStored(50);
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});
	const before = useWorkflowDrafts.getState().drafts;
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
	expect(useWorkflowDrafts.getState().drafts).toEqual(before);
	expect(localStorage.getItem("conductor:workflow-drafts")).toContain(
		'"edits":1',
	);
});

test("restores nothing when the browser will not store the changes it would discard", async () => {
	// Arrange
	const sent = serveRestore(() => restoredAs(8));
	await open();
	const dialog = await openDialog();
	editStored(50);
	refuseLocalStorageWrites(DRAFTS_KEY);

	// Act
	await userEvent.click(restoreButton(dialog));

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"Your changes could not be stored in this browser, so nothing was restored. Try again.",
	);
	expect(sent).toEqual([]);
	expect(storedPrice()).toBe(50);
});

test("restores nothing when storing the changes it would discard fails", async () => {
	// Arrange
	const sent = serveRestore(() => restoredAs(8));
	await open();
	const dialog = await openDialog();
	const { flush } = useWorkflowDrafts.getState();
	useWorkflowDrafts.setState({
		flush: () => Promise.reject(new Error("Lock broken.")),
	});
	onTestFinished(() => {
		useWorkflowDrafts.setState({ flush });
	});

	// Act
	await userEvent.click(restoreButton(dialog));

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"Your changes could not be stored in this browser, so nothing was restored. Try again.",
	);
	expect(sent).toEqual([]);
});

test("forgets a refusal once the dialog is closed", async () => {
	// Arrange
	serveRestore(refusal);
	await open();
	let dialog = await openDialog();
	await userEvent.click(restoreButton(dialog));
	await within(dialog).findByRole("alert");
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

	// Act
	dialog = await openDialog();

	// Assert
	expect(within(dialog).queryByRole("alert")).toBeNull();
});

test("describes the dialog with the unsaved changes it discards", async () => {
	// Arrange
	editStored(50);
	await open();

	// Act
	const dialog = await openDialog();

	// Assert
	expect(dialog).toHaveAccessibleDescription(
		/Your 1 unsaved change is discarded\./,
	);
});

test("keeps the changes another window made while the restore was sent", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	editStored(50);
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});
	await open();
	const dialog = await openDialog();
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	const later = {
		form: { ...RAISE_GAS, name: "later" },
		baseVersionId: V7.version.version_id,
		edits: 2,
	};
	await anotherTab().locks.request("conductor:workflow-drafts", () =>
		localStorage.setItem(
			"conductor:workflow-drafts",
			JSON.stringify({
				state: { drafts: { Demo: { "raise-gas": { stored: later } } } },
				version: 1,
			}),
		),
	);

	// Act
	answer();

	// Assert
	expect(
		await screen.findByText("Your later changes were kept in this browser."),
	).toBeVisible();
	expect(useWorkflowDrafts.getState().drafts).toEqual({
		Demo: { "raise-gas": { stored: later } },
	});
});

test("says nothing was kept when another window discarded the changes while the restore was sent", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	editStored(50);
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});
	await open();
	const dialog = await openDialog();
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	await anotherTab().locks.request(DRAFTS_KEY, () =>
		localStorage.setItem(
			DRAFTS_KEY,
			JSON.stringify({ state: { drafts: {} }, version: 1 }),
		),
	);

	// Act
	answer();

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	expect(
		screen.queryByText("Your later changes were kept in this browser."),
	).toBeNull();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
});

test("discards the changes still unwritten as the restore is confirmed", async () => {
	// Arrange
	serveRestore(() => restoredAs(8));
	await open();
	const dialog = await openDialog();
	editStored(50);

	// Act
	await userEvent.click(restoreButton(dialog));

	// Assert
	await screen.findByText("Saved v8");
	expect(
		screen.queryByText("Your later changes were kept in this browser."),
	).toBeNull();
	expect(useWorkflowDrafts.getState().drafts).toEqual({});
	expect(localStorage.getItem("conductor:workflow-drafts")).not.toContain(
		"raise-gas",
	);
});

test("keeps another window's newer changes when this one's were unwritten as the restore was confirmed", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	await open();
	const dialog = await openDialog();
	editStored(50);
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	const later = {
		form: { ...RAISE_GAS, name: "later" },
		baseVersionId: V7.version.version_id,
		edits: 2,
	};
	await anotherTab().locks.request("conductor:workflow-drafts", () =>
		localStorage.setItem(
			"conductor:workflow-drafts",
			JSON.stringify({
				state: { drafts: { Demo: { "raise-gas": { stored: later } } } },
				version: 1,
			}),
		),
	);

	// Act
	answer();

	// Assert
	expect(
		await screen.findByText("Your later changes were kept in this browser."),
	).toBeVisible();
	await act(async () => {
		await useWorkflowDrafts.getState().flush();
	});
	expect(
		JSON.parse(localStorage.getItem("conductor:workflow-drafts") ?? "{}").state
			.drafts,
	).toEqual({ Demo: { "raise-gas": { stored: later } } });
});

test("keeps an edit made after the restore was confirmed while the drafts were busy", async () => {
	// Arrange
	serveRestore(() => restoredAs(8));
	editStored(50);
	await open();
	const dialog = await openDialog();
	const release = holdElsewhere(DRAFTS_KEY);
	await userEvent.click(restoreButton(dialog));
	editStored(65);

	// Act
	release();

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	expect(
		screen.getByText("Your later changes were kept in this browser."),
	).toBeVisible();
	expect(storedPrice()).toBe(65);
});

test("sends one restore for a double click", async () => {
	// Arrange
	const sent = serveRestore(() => restoredAs(8));
	await open();
	const dialog = await openDialog();

	// Act
	fireEvent.click(restoreButton(dialog));
	fireEvent.click(restoreButton(dialog));

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	expect(sent).toHaveLength(1);
});

test("stays busy while it reads the newer version a refusal names", async () => {
	// Arrange
	const sent = serveRestore(() => {
		current = V8_BY_OTHER;
		return stale();
	});
	await open();
	const dialog = await openDialog();
	const release = holdCurrentReads(() => V8_BY_OTHER);

	// Act
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));

	// Assert
	expect(restoreButton(dialog)).toBeDisabled();
	expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
	release();
	await within(dialog).findByRole("alert");
	expect(restoreButton(dialog)).toBeEnabled();
});

test("leaves the page the user went to while the restore was sent", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	const { router } = await open();
	const dialog = await openDialog();
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	await act(async () => {
		await router.navigate({
			to: "/projects/$project",
			params: { project: "Demo" },
		});
	});

	// Act
	answer();

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(router.state.location.pathname).toBe("/projects/Demo");
});

test("stays on the version the user went to while the drafts were busy", async () => {
	// Arrange
	const v5 = storedWorkflow("raise-gas", RAISE_GAS, 5);
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) return current;
			return asked === v5.version.version_id ? v5 : V6;
		}),
	);
	serveRestore(() => restoredAs(8));
	editStored(50);
	const { router } = await open();
	const dialog = await openDialog();
	const release = holdElsewhere(DRAFTS_KEY);
	await userEvent.click(restoreButton(dialog));
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/workflows/$workflow",
			params: { project: "Demo", workflow: "raise-gas" },
			search: { version: v5.version.version_id },
		});
	});

	// Act
	release();

	// Assert
	expect(await screen.findByText("Saved v8")).toBeVisible();
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(router.state.location.search).toEqual({
		version: v5.version.version_id,
	});
});

test("keeps the restore under way shown and busy while the user goes to a version still loading", async () => {
	// Arrange
	const v5 = storedWorkflow("raise-gas", RAISE_GAS, 5);
	const { waiting, release: answerV5 } = gate();
	server.use(
		getGetWorkflowMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) return current;
			if (asked !== v5.version.version_id) return V6;
			await waiting;
			return v5;
		}),
	);
	serveRestore(() => restoredAs(8));
	editStored(50);
	const { router } = await open();
	const dialog = await openDialog();
	const release = holdElsewhere(DRAFTS_KEY);
	await userEvent.click(restoreButton(dialog));
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/workflows/$workflow",
			params: { project: "Demo", workflow: "raise-gas" },
			search: { version: v5.version.version_id },
		});
	});

	// Act
	answerV5();

	// Assert
	await screen.findByText("Viewing version 5");
	const shown = await screen.findByRole("dialog");
	expect(within(shown).getByText("Restore version 6?")).toBeVisible();
	expect(restoreButton(shown)).toBeDisabled();
	release();
	expect(await screen.findByText("Saved v8")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByText("Restore version 6?")).toBeNull(),
	);
});

test("says when the newer version a refusal names cannot be read, and reads it again", async () => {
	// Arrange
	const sent = serveRestore((call) => {
		if (call === 1) {
			current = V8_BY_OTHER;
			return stale();
		}
		return restoredAs(9);
	});
	await open();
	const dialog = await openDialog();
	let reads = 0;
	const release = holdCurrentReads(() => {
		reads += 1;
		return reads === 1
			? HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				)
			: V8_BY_OTHER;
	});
	release();
	await userEvent.click(restoreButton(dialog));

	// Act
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"Someone saved a newer version since you opened this, and it could not be read.",
	);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(
		await within(dialog).findByText(
			"Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.",
		),
	).toBeVisible();
	expect(
		within(dialog).getByText(
			"It is saved as version 9. Every earlier version stays in the history.",
		),
	).toBeVisible();
	expect(sent).toHaveLength(1);
});

test("reads past an older read of the workflow under way when a refusal names a newer one", async () => {
	// Arrange
	serveRestore(() => {
		current = V8_BY_OTHER;
		return stale();
	});
	const { queryClient } = await open();
	const dialog = await openDialog();
	let reads = 0;
	let entered = 0;
	const release = holdCurrentReads(
		() => {
			reads += 1;
			return reads === 1 ? V7 : V8_BY_OTHER;
		},
		() => {
			entered += 1;
		},
	);
	void queryClient
		.fetchQuery({
			...storedWorkflowQueryOptions("Demo", "raise-gas"),
			staleTime: 0,
		})
		.catch(() => undefined);
	await waitFor(() => expect(entered).toBe(1));

	// Act
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(entered).toBe(2));
	release();

	// Assert
	expect(
		await within(dialog).findByText(
			"It is saved as version 9. Every earlier version stays in the history.",
		),
	).toBeVisible();
});

test("keeps the restored version over an older read of the workflow under way", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	const { queryClient } = await open();
	const dialog = await openDialog();
	const release = holdCurrentReads(() => V7);
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	void queryClient
		.fetchQuery({
			...storedWorkflowQueryOptions("Demo", "raise-gas"),
			staleTime: 0,
		})
		.catch(() => undefined);

	// Act
	answer();
	await screen.findByText("Saved v8");
	release();

	// Assert
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(
		queryClient.getQueryData<StoredWorkflow>(
			storedWorkflowQueryOptions("Demo", "raise-gas").queryKey,
		)?.version.version_number,
	).toBe(8);
});

test("keeps a newer version read while the restore was sent", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	const { queryClient } = await open();
	const dialog = await openDialog();
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	const key = storedWorkflowQueryOptions("Demo", "raise-gas").queryKey;
	act(() => {
		queryClient.setQueryData(key, storedWorkflow("raise-gas", RAISE_GAS, 9));
	});

	// Act
	answer();

	// Assert
	await screen.findByText("Saved v8");
	expect(
		queryClient.getQueryData<StoredWorkflow>(key)?.version.version_number,
	).toBe(9);
});

test("takes the restored version over a read of the older one that lands while it is sent", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	const { queryClient } = await open();
	const dialog = await openDialog();
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	await act(async () => {
		await queryClient.fetchQuery({
			...storedWorkflowQueryOptions("Demo", "raise-gas"),
			staleTime: 0,
		});
	});

	// Act
	answer();

	// Assert
	await screen.findByText("Saved v8");
	expect(
		await screen.findByRole("button", { name: "V8, open versions" }),
	).toBeVisible();
});

test("says nothing of the restored version once a newer one is read", async () => {
	// Arrange
	const { sent, release: answer } = serveHeldRestore(() => restoredAs(8));
	const { queryClient } = await open();
	const dialog = await openDialog();
	await userEvent.click(restoreButton(dialog));
	await waitFor(() => expect(sent).toHaveLength(1));
	act(() => {
		queryClient.setQueryData(
			storedWorkflowQueryOptions("Demo", "raise-gas").queryKey,
			storedWorkflow("raise-gas", RAISE_GAS, 9),
		);
	});

	// Act
	answer();

	// Assert
	await screen.findByText("Saved v8");
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /^Viewing/ })).toBeNull(),
	);
	expect(
		await screen.findByRole("button", { name: "V9, open versions" }),
	).toBeVisible();
	expect(screen.queryByText("v8")).toBeNull();
});

test("says nothing of the restored version once a newer one is read after it", async () => {
	// Arrange
	serveRestore(() => restoredAs(8));
	const { queryClient } = await open();
	await userEvent.click(restoreButton(await openDialog()));
	await screen.findByText("Saved v8");
	expect(await screen.findByText("v8")).toBeVisible();

	// Act
	act(() => {
		queryClient.setQueryData(
			storedWorkflowQueryOptions("Demo", "raise-gas").queryKey,
			storedWorkflow("raise-gas", RAISE_GAS, 9),
		);
	});

	// Assert
	expect(
		await screen.findByRole("button", { name: "V9, open versions" }),
	).toBeVisible();
	expect(screen.queryByText("v8")).toBeNull();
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
