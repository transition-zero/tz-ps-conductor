import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getGetWorkflowMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import {
	type Drafts,
	useWorkflowDrafts,
} from "@/features/workflows/use-workflow-drafts";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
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
import { EMPTY_WORKFLOW, RAISE_GAS, storedWorkflow } from "@/test/workflows";

const setGasPrice = (price: number) => (form: WorkflowForm) => ({
	...form,
	variables: form.variables.map((variable) =>
		variable.name === "gas_price" ? { ...variable, default: price } : variable,
	),
});

const V7 = storedWorkflow("raise-gas", RAISE_GAS, 7);

const V8 = storedWorkflow("raise-gas", setGasPrice(80)(RAISE_GAS), 8);

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const inputs = () => screen.findByRole("group", { name: "Inputs" });

const banner = () => screen.findByRole("alert");

const editStored = (price: number) =>
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit("Demo", "raise-gas", "stored", setGasPrice(price), {
				base: { form: RAISE_GAS, baseVersionId: V7.version.version_id },
			}),
	);

const stale = () =>
	HttpResponse.json(
		{
			type: "/problems/version-mismatch",
			title: "Precondition failed",
			status: 412,
			detail: "raise-gas is at version raise-gas-v8, not raise-gas-v7.",
		},
		{ status: 412 },
	);

// The first save is stale, and someone else's version 8 is then read.
function saveFindsNewer() {
	server.use(
		getSaveWorkflowMockHandler(
			() => {
				server.use(getGetWorkflowMockHandler(V8));
				throw stale();
			},
			{ once: true },
		),
	);
}

async function openStale() {
	await open();
	await inputs();
	editStored(50);
	editStored(55);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	return banner();
}

// Another tab's write, as its storage event brings it here.
const writeFromOtherTab = (drafts: Drafts) =>
	act(async () => {
		localStorage.setItem(
			"conductor:workflow-drafts",
			JSON.stringify({ state: { drafts }, version: 1 }),
		);
		await useWorkflowDrafts.persist.rehydrate();
	});

beforeEach(() => {
	server.use(getGetWorkflowMockHandler(V7));
});

test("shows the banner when a save finds a newer version", async () => {
	// Arrange
	saveFindsNewer();

	// Act
	const shown = await openStale();

	// Assert
	expect(
		within(shown).getByText("This workflow changed since you opened it."),
	).toBeVisible();
	expect(within(shown).getByText("Someone saved version 8.")).toBeVisible();
	expect(screen.queryByText("Could not save the workflow")).toBeNull();
	expect(screen.getByText("Unsaved · 2 changes")).toBeVisible();
});

test("offers the version a stale save finds when the workflow was made again since", async () => {
	// Arrange
	const remade = storedWorkflow("raise-gas", setGasPrice(80)(RAISE_GAS), 1);
	remade.version.version_id = "remade-v1";
	remade.version.created_at = "2026-12-02T10:00:00Z";
	server.use(
		getSaveWorkflowMockHandler(
			() => {
				server.use(getGetWorkflowMockHandler(remade));
				throw stale();
			},
			{ once: true },
		),
	);

	// Act
	const shown = await openStale();

	// Assert
	expect(within(shown).getByText("Someone saved version 1.")).toBeVisible();
});

test("offers the version a stale save finds when the workflow made again carries an earlier time", async () => {
	// Arrange
	const remade = storedWorkflow("raise-gas", setGasPrice(80)(RAISE_GAS), 1);
	remade.version.version_id = "remade-v1";
	remade.version.created_at = "2026-11-01T10:00:00Z";
	server.use(
		getSaveWorkflowMockHandler(
			() => {
				server.use(getGetWorkflowMockHandler(remade));
				throw stale();
			},
			{ once: true },
		),
	);

	// Act
	const shown = await openStale();

	// Assert
	expect(within(shown).getByText("Someone saved version 1.")).toBeVisible();
});

// Answers each read of the workflow with `answer`, counting them.
function countReads(answer: typeof V7) {
	const reads: string[] = [];
	server.use(
		getGetWorkflowMockHandler(() => {
			reads.push(answer.version.version_id);
			return answer;
		}),
	);
	return reads;
}

test("offers the newer version a stale save read, without reading it again", async () => {
	// Arrange
	let reads: string[] = [];
	server.use(
		getSaveWorkflowMockHandler(
			() => {
				reads = countReads(V8);
				throw stale();
			},
			{ once: true },
		),
	);

	// Act
	const shown = await openStale();

	// Assert
	expect(within(shown).getByText("Someone saved version 8.")).toBeVisible();
	expect(reads).toHaveLength(1);
});

test("shows the banner when a stale save finds a read of the workflow under way", async () => {
	// Arrange
	const { queryClient } = await open();
	await inputs();
	editStored(50);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	let reads = 0;
	server.use(
		getGetWorkflowMockHandler(async () => {
			reads += 1;
			if (reads > 1) return V8;
			await held;
			return V7;
		}),
	);
	void queryClient.fetchQuery({
		...storedWorkflowQueryOptions("Demo", "raise-gas"),
		staleTime: 0,
	});
	await waitFor(() => expect(reads).toBe(1));
	server.use(
		getSaveWorkflowMockHandler(
			() => {
				throw stale();
			},
			{ once: true },
		),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	expect(
		within(await banner()).getByText("Someone saved version 8."),
	).toBeVisible();
});

test("reads the workflow no more while a save that landed settles", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) =>
			storedWorkflow("raise-gas", (await request.json()).workflow, 8),
		),
	);
	await open();
	await inputs();
	editStored(50);
	await useWorkflowDrafts.getState().flush();
	const reads = countReads(V7);
	const release = holdElsewhere("conductor:workflow-drafts");
	onTestFinished(release);
	await waitFor(async () =>
		expect((await navigator.locks.query()).held).toHaveLength(1),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});
	release();

	// Assert
	expect(await screen.findByText("Saved")).toBeVisible();
	expect(reads).toEqual([]);
	expect(screen.queryByRole("alert")).toBeNull();
});

test("shows the banner on opening changes made on an older version", async () => {
	// Arrange
	server.use(getGetWorkflowMockHandler(V8));
	editStored(50);
	await useWorkflowDrafts.getState().flush();

	// Act
	await open();

	// Assert
	expect(
		within(await banner()).getByText("Someone saved version 8."),
	).toBeVisible();
	expect(within(await inputs()).getByText("50")).toBeVisible();
});

test("reloads the newer version, dropping my changes", async () => {
	// Arrange
	saveFindsNewer();
	const shown = await openStale();

	// Act
	await userEvent.click(within(shown).getByRole("button", { name: "Reload" }));

	// Assert
	expect(within(await inputs()).getByText("80")).toBeVisible();
	await expect.poll(() => screen.queryByRole("alert")).toBeNull();
	expect(screen.queryByText(/Unsaved/)).toBeNull();
});

test("keeps my changes and saves over the newer version", async () => {
	// Arrange
	saveFindsNewer();
	const shown = await openStale();
	const sent: (string | null)[] = [];
	server.use(
		getSaveWorkflowMockHandler(async ({ request }) => {
			sent.push(request.headers.get("If-Match"));
			const saved = storedWorkflow(
				"raise-gas",
				(await request.json()).workflow,
				9,
			);
			server.use(getGetWorkflowMockHandler(saved));
			return saved;
		}),
	);

	// Act
	await userEvent.click(
		within(shown).getByRole("button", { name: "Keep my changes" }),
	);

	// Assert
	await expect.poll(() => screen.queryByRole("alert")).toBeNull();
	expect(screen.getByText("Unsaved · 2 changes")).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: /Save version/ }));

	// Assert
	expect(await screen.findByText("v9")).toBeVisible();
	expect(sent).toEqual([`"${V8.version.version_id}"`]);
	expect(within(await inputs()).getByText("55")).toBeVisible();
});

test("says why when the newer version cannot be read", async () => {
	// Arrange
	server.use(
		getSaveWorkflowMockHandler(
			() => {
				server.use(
					getGetWorkflowMockHandler(() => {
						throw HttpResponse.json({ detail: "Broken." }, { status: 500 });
					}),
				);
				throw stale();
			},
			{ once: true },
		),
	);
	await open();
	await inputs();
	editStored(50);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);

	// Assert
	expect(await screen.findByText("Could not save the workflow")).toBeVisible();
	expect(
		screen.getByText("raise-gas is at version raise-gas-v8, not raise-gas-v7."),
	).toBeVisible();
	expect(screen.queryByRole("alert")).toBeNull();
});

test("shows no banner for a new workflow", async () => {
	// Arrange
	await useWorkflowDrafts
		.getState()
		.create("Demo", "raise-gas", EMPTY_WORKFLOW("raise-gas"));

	// Act
	await open("?draft=true");
	await screen.findByText("Unsaved");

	// Assert
	expect(screen.queryByRole("alert")).toBeNull();
});

test("shows the version another tab saved once its save drops the changes here", async () => {
	// Arrange
	await open();
	await inputs();
	editStored(50);
	await useWorkflowDrafts.getState().flush();
	expect(within(await inputs()).getByText("50")).toBeVisible();
	server.use(getGetWorkflowMockHandler(V8));

	// Act
	await writeFromOtherTab({});

	// Assert
	expect(await within(await inputs()).findByText("80")).toBeVisible();
	expect(screen.queryByText(/Unsaved/)).toBeNull();
});

test("keeps the saved version over a read that started before the save", async () => {
	// Arrange
	await open();
	await inputs();
	editStored(50);
	await useWorkflowDrafts.getState().flush();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let reading = false;
	server.use(
		getGetWorkflowMockHandler(async () => {
			reading = true;
			await answered;
			return V7;
		}),
		getSaveWorkflowMockHandler(async ({ request }) =>
			storedWorkflow("raise-gas", (await request.json()).workflow, 8),
		),
	);
	await writeFromOtherTab({});
	await waitFor(() => expect(reading).toBe(true));
	editStored(55);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	expect(await screen.findByText("Saved")).toBeVisible();

	// Act
	await act(async () => {
		answer();
		await new Promise((resolve) => setTimeout(resolve, 50));
	});

	// Assert
	expect(within(await inputs()).getByText("55")).toBeVisible();
});

test("reads the workflow again before offering changes made on a version newer than it holds", async () => {
	// Arrange
	await open();
	await inputs();
	server.use(getGetWorkflowMockHandler(V8));
	const seen = new Set<string>();
	const observer = new MutationObserver(() =>
		seen.add(document.body.textContent ?? ""),
	);
	observer.observe(document.body, { childList: true, subtree: true });
	onTestFinished(() => observer.disconnect());

	// Act
	await writeFromOtherTab({
		Demo: {
			"raise-gas": {
				stored: {
					form: setGasPrice(50)(RAISE_GAS),
					baseVersionId: V8.version.version_id,
					edits: 1,
				},
			},
		},
	});

	// Assert
	expect(await within(await inputs()).findByText("50")).toBeVisible();
	await expect.poll(() => screen.queryByRole("alert")).toBeNull();
	expect([...seen].join("\n")).not.toContain("Someone saved version 7.");
});
