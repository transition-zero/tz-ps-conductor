import { HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { editField } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftAccess,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
	loadDraft,
	readDraft,
	updateDraft,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { arrange, field, NETWORK } from "@/test/components";
import {
	abortIndexedDbCommits,
	failIndexedDbReads,
	heldIndexedDbRequests,
	holdIndexedDbReads,
	holdIndexedDbWrites,
	indexedDbReads,
	openInAnotherTab,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	createEvent,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { anotherTab, holdElsewhere, holdLockRequests } from "@/test/web-locks";

const onMac = vi.hoisted(() => ({ value: true }));

vi.mock("@/features/drafts/constants", () => ({
	get ON_MAC() {
		return onMac.value;
	},
}));

const KEY = draftKey("gb", "zonal");
const LOCK = "conductor.draft/gb/zonal";
const SERIES = { generators: { p_max_pu: { g1: { "0": "0.5" } } } };

beforeEach(() => {
	onMac.value = true;
	arrange();
});

// As a page that was open before would have left it, in the old app's format.
function storeDraft(entries: unknown[], extra: Record<string, unknown> = {}) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries,
		series: {},
		...extra,
	});
}

const update = (name: string, field: string, from: unknown, to: unknown) => ({
	op: "update",
	type: "generators",
	name,
	patch: { [field]: to },
	before: { [field]: from },
});

function edit(name: string, field: string, value: unknown) {
	act(() =>
		useDraftUndo
			.getState()
			.undoable("gb", "zonal", () =>
				updateDraft("gb", "zonal", "v7", (draft) =>
					editField(
						draft,
						{ type: "generators", name },
						field,
						value,
						undefined,
					),
				),
			),
	);
}

const chip = () => screen.findByRole("button", { name: /^V3\b/ });

async function expectChip(text: string | RegExp) {
	const found = await chip();
	await waitFor(() => expect(found).toHaveTextContent(text));
}

test("a draft stored before the page loaded shows in the version chip", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20), update("g2", "p_nom", 5, 6)]);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "V3 · Draft · 2 changes, open versions",
		}),
	).toHaveTextContent("V3 · Draft · 2 changes");
	expect(screen.getByRole("button", { name: "Discard" })).toBeVisible();
});

test("with no draft the chip reads the version's save message, and with one it reads the draft's changes", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await expectChip("V3 · Edit 3");
	expect(await chip()).toHaveAttribute("title", "Edit 3");

	// Act
	edit("g1", "p_nom", 30);

	// Assert
	await expectChip("V3 · Draft · 1 change");
	expect(await chip()).not.toHaveAttribute("title", "Edit 3");
});

test("an edit survives a reload", async () => {
	// Arrange
	const first = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	first.unmount();
	forgetLoadedDrafts();

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await expectChip("V3 · Draft · 1 change");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		baseVersion: "v7",
		entries: [update("g1", "p_nom", null, 30)],
	});
});

test("edits made while the stored draft cannot be read keep it once it can", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const stopReads = failIndexedDbReads();
	const first = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());
	stopReads();

	// Act
	edit("g3", "p_nom", 50);
	await act(async () => draftsSettled());

	// Assert
	await expectChip("V3 · Draft · 3 changes");
	first.unmount();
	forgetLoadedDrafts();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await expectChip("V3 · Draft · 3 changes");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [
			update("g1", "p_nom", 10, 20),
			update("g2", "p_nom", null, 40),
			update("g3", "p_nom", null, 50),
		],
	});
});

test("Discard empties the draft once confirmed", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	expect(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).toHaveTextContent("p_nom: 10 → 20");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	await expectChip(/^V3 · Edit 3$/);
	expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("Keep editing leaves the draft as it was", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Keep editing" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	await expectChip("V3 · Draft · 1 change");
});

test("Discard empties the series part too", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)], {
		series: { generators: { p_max_pu: { g1: { "0": "0.5" } } } },
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined(),
	);
});

test("a draft of series alone shows in the chip and can be discarded", async () => {
	// Arrange
	storeDraft([], { series: SERIES });
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await expectChip("V3 · Draft · 1 change");
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));
	expect(
		await screen.findByRole("menuitem", { name: "Discard draft" }),
	).toBeVisible();
	await userEvent.keyboard("{Escape}");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	expect(dialog).toHaveTextContent("Your 1 change to zonal is lost.");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await expectChip(/^V3 · Edit 3$/);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("Discard lists a draft's changes and its series", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)], { series: SERIES });
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	expect(dialog).toHaveTextContent("Your 2 changes to zonal are lost.");
	expect(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).toHaveTextContent("p_nom: 10 → 20");
	expect(
		within(dialog).getByRole("list", { name: "Series to discard" }),
	).toHaveTextContent("Generatorg1p_max_pu");
});

test("Discard shows a number field's unbounded value as ∞ and a text field's as typed", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_nom_max"),
				field("p_min_pu"),
				field("carrier", { value_type: "string" }),
			],
		},
	});
	storeDraft([
		update("g1", "p_nom_max", 100, "Infinity"),
		update("g2", "p_min_pu", "-Infinity", 0),
		update("g3", "carrier", "gas", "Infinity"),
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Assert
	const list = within(
		await screen.findByRole("list", { name: "Changes to discard" }),
	);
	await waitFor(() =>
		expect(list.getAllByRole("listitem").map((row) => row.textContent)).toEqual(
			[
				"Generatorg1p_nom_max: 100 → ∞",
				"Generatorg2p_min_pu: -∞ → 0",
				"Generatorg3carrier: gas → Infinity",
			],
		),
	);
});

test("Discard shows each value as the grid does, under its type's singular name", async () => {
	// Arrange
	storeDraft([
		update("g1", "marginal_cost", 0.00012, 0.00018),
		update("g2", "committable", false, true),
		update("g3", "efficiency_curve", null, { "0": 0.4, "1": 0.5 }),
		update("g4", "carrier", "", null),
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const rows = within(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).getAllByRole("listitem");
	expect(rows.map((row) => row.textContent)).toEqual([
		"Generatorg1marginal_cost: 0.00012 → 0.00018",
		"Generatorg2committable: False → True",
		"Generatorg3efficiency_curve: empty → Curve · 2 points",
		"Generatorg4carrier: empty → empty",
	]);
});

test("a Discard the browser refuses keeps the draft and offers it again", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const stop = abortIndexedDbCommits();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The draft could not be discarded.",
	);
	expect(
		screen.queryByText("This browser would not store your draft."),
	).toBeNull();
	expect(
		await screen.findByRole("button", { name: /^V3\b/, hidden: true }),
	).toHaveTextContent("V3 · Draft · 1 change");
	stop();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Try again" }),
	);
	await expectChip(/^V3 · Edit 3$/);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("an edit keeps the series part it found", async () => {
	// Arrange
	const series = SERIES;
	storeDraft([update("g1", "p_nom", 10, 20)], { series });
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();

	// Act
	edit("g2", "p_nom", 7);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		series,
		entries: [update("g1", "p_nom", 10, 20), update("g2", "p_nom", null, 7)],
	});
});

test("Undo takes back the last edit, then the one before", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
	edit("g1", "p_nom", 30);
	edit("g2", "p_nom", 40);
	await expectChip("V3 · Draft · 2 changes");
	const undo = screen.getByRole("button", { name: "Undo last edit" });

	// Act
	await userEvent.click(undo);

	// Assert
	await expectChip("V3 · Draft · 1 change");
	await act(async () => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [update("g1", "p_nom", null, 30)],
	});
	await userEvent.click(undo);
	await expectChip(/^V3 · Edit 3$/);
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
	await act(async () => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("⌘Z takes back the last edit, but not from a text field", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	edit("g2", "p_nom", 40);
	const search = await screen.findByRole("searchbox", { name: "Filter rows" });

	// Act
	fireEvent.keyDown(search, { key: "z", metaKey: true });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
	await expectChip("V3 · Draft · 2 changes");
	fireEvent.keyDown(document.body, { key: "z", metaKey: true });

	// Assert
	await expectChip("V3 · Draft · 1 change");
});

test("Undo has nothing to take back once the draft is discarded", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

function tellThisTab() {
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage(KEY);
	other.close();
}

test("Undo after another tab's write it has not heard of leaves that write stored", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const theirs = [update("g1", "p_nom", null, 30), update("g2", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
	await expectChip("V3 · Draft · 2 changes");
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

async function undoWhileStored(name: string) {
	const release = holdIndexedDbWrites();
	edit(name, "p_nom", 40);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	release();
	await act(async () => draftsSettled());
}

test("an edit over another tab's write it has not heard of is not stored, and says so", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const theirs = [update("g1", "p_nom", null, 30), update("g3", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });

	// Act
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
	await expectChip("V3 · Draft · 2 changes");
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

test("Undo of an edit stored over a draft this tab could not read leaves that draft stored", async () => {
	// Arrange
	const stored = [update("g3", "p_nom", 5, 6)];
	storeDraft(stored);
	const stopReads = failIndexedDbReads();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	stopReads();

	// Act
	await undoWhileStored("g2");

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: stored,
	});
	await expectChip("V3 · Draft · 1 change");
});

test("an edit over another tab's later change is not stored and keeps both earlier changes", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await expectChip("V3 · Draft · 1 change");
	const theirs = [update("g1", "p_nom", 10, 20), update("g2", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });

	// Act
	edit("g3", "p_nom", 40);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
	await expectChip("V3 · Draft · 2 changes");
});

test("two edits written together over another tab's write leave only that write, with one notice", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const theirs = [update("g1", "p_nom", null, 30), update("g3", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });

	// Act
	edit("g2", "p_nom", 40);
	edit("g4", "p_nom", 60);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
	await expectChip("V3 · Draft · 2 changes");
	expect(
		await screen.findAllByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toHaveLength(1);
});

test("another tab's change leaves nothing to undo", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const undo = screen.getByRole("button", { name: "Undo last edit" });
	expect(undo).toBeEnabled();

	// Act
	storeDraft([update("g1", "p_nom", null, 30), update("g2", "p_nom", 5, 6)], {
		stamp: "another tab",
	});
	tellThisTab();

	// Assert
	await expectChip("V3 · Draft · 2 changes");
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
	fireEvent.keyDown(document.body, { key: "z", metaKey: true });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
	await act(async () => draftsSettled());
	await expectChip("V3 · Draft · 2 changes");
	expect(
		screen.queryByText(
			"Another tab changed the draft, so Undo was not applied.",
		),
	).toBeNull();
});

test("Undo of removing the last change to a component, on a draft that holds series, brings it back and keeps the series", async () => {
	// Arrange
	storeDraft([], { series: SERIES });
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await expectChip("V3 · Draft · 1 change");
	edit("g1", "p_nom", 30);
	edit("g1", "p_nom", null);
	await expectChip("V3 · Draft · 1 change");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await act(async () => draftsSettled());

	// Assert
	await expectChip("V3 · Draft · 2 changes");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [update("g1", "p_nom", null, 30)],
		series: SERIES,
	});
});

test("an Undo over another tab's write it has not heard of is not stored, and says so", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const theirs = [update("g1", "p_nom", null, 30), update("g3", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	await expectChip("V3 · Draft · 2 changes");
});

test("Undo pressed from the keyboard with nothing left to take back hands focus to the version chip", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	act(() => screen.getByRole("button", { name: "Discard" }).focus());
	await userEvent.tab();
	expect(screen.getByRole("button", { name: "Undo last edit" })).toHaveFocus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await expectChip(/^V3 · Edit 3$/);
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
	expect(await chip()).toHaveFocus();
});

test("Undo pressed from the keyboard with nothing left to take back and no version chip hands focus to the header's next control", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/versions/:versionId", () =>
			HttpResponse.json(
				{ type: "about:blank", title: "Failed", status: 500 },
				{ status: 500 },
			),
		),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("button", { name: "Network menu" });
	await waitFor(() => expect(draftAccess("gb", "zonal")).toBe("writer"));
	edit("g1", "p_nom", 30);
	act(() => screen.getByRole("button", { name: "Discard" }).focus());
	await userEvent.tab();
	expect(screen.getByRole("button", { name: "Undo last edit" })).toHaveFocus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull(),
	);
	expect(screen.queryByRole("button", { name: /open versions$/ })).toBeNull();
	expect(screen.getByRole("button", { name: "Solve" })).toHaveFocus();
});

test("an edit that empties the draft leaves nothing to undo", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);

	// Act
	edit("g1", "p_nom", null);

	// Assert
	await expectChip(/^V3 · Edit 3$/);
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

test("the version chip's menu holds the draft and its Discard", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await userEvent.click(await chip());

	// Assert
	expect(await screen.findByText("Draft · 1 unsaved change")).toHaveTextContent(
		"Draft · 1 unsaved change· on v3",
	);
	await userEvent.click(screen.getByRole("menuitem", { name: "Discard" }));
	expect(
		await screen.findByRole("dialog", { name: "Discard the draft?" }),
	).toBeVisible();
});

test("while a draft is open the ✓ marks the draft, not the current version", async () => {
	// Arrange
	arrange({
		versions: [
			{
				version_id: "v7",
				version_number: 3,
				title: "Edit 3",
				created_at: "2026-11-01T09:30:00Z",
				copied_from: null,
				parent_version_id: null,
				status: "not_run",
			},
		],
	});
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await userEvent.click(await chip());

	// Assert
	const line = (await screen.findByText("Draft · 1 unsaved change")).closest(
		"div",
	);
	expect(line?.querySelector(".lucide-check")).not.toBeNull();
	const current = await screen.findByRole("menuitem", { name: /^v3/ });
	expect(current.querySelector(".lucide-check")).toBeNull();
});

test("from 1,000 changes the chip's tooltip holds the exact count", async () => {
	// Arrange
	storeDraft(
		Array.from({ length: 1234 }, (_, index) =>
			update(`g${index}`, "p_nom", 1, 2),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await expectChip("V3 · Draft · 1.2k changes");
	expect(await chip()).toHaveAttribute("title", "1,234 changes on v3");
});

test("an earlier version shows no draft and no draft controls", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});

	// Assert
	expect(
		await screen.findByRole("button", { name: /^V3 · Edit 3, read-only/ }),
	).not.toHaveTextContent("Draft");
	expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

test("an earlier version renders while the draft database waits on an upgrade", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const closeOther = openInAnotherTab("conductor", 3);

	try {
		// Act
		await renderWithRouter({
			initialLocation: `${NETWORK}/versions/v3/components/generators`,
		});

		// Assert
		expect(
			await screen.findByRole("button", { name: /^V3 · Edit 3, read-only/ }),
		).toBeVisible();
		expect(
			screen.queryByText("Close Conductor's other tabs to load your drafts."),
		).toBeNull();
	} finally {
		closeOther();
	}
});

test("a network page opened directly while the draft database waits on an upgrade names the tab holding it", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const closeOther = openInAnotherTab("conductor", 3);

	// Act
	const rendering = renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	try {
		expect(
			await screen.findByText(
				"Close Conductor's other tabs to load your drafts.",
			),
		).toBeVisible();
	} finally {
		closeOther();
	}
	await rendering;
	expect(await screen.findByRole("button", { name: "Discard" })).toBeVisible();
});

test("Discard asks again when another tab adds a change it has not shown", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const theirs = [update("g1", "p_nom", 10, 20), update("g2", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The draft has changed.",
	);
	expect(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).toHaveTextContent("p_nom: 5 → 6");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);
	await expectChip(/^V3 · Edit 3$/);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("Undo after a refused edit and another tab's write takes the edit back and leaves that write stored", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const stop = abortIndexedDbCommits();
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());
	stop();
	const theirs = [update("g1", "p_nom", null, 30), update("g3", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
	await expectChip("V3 · Draft · 1 change");
	expect(readDraft("gb", "zonal")?.entries.map((entry) => entry.name)).toEqual([
		"g1",
	]);
});

test("after a refused Discard the last edit can still be undone", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const stop = abortIndexedDbCommits();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);
	await within(dialog).findByRole("alert");
	stop();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Keep editing" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await expectChip(/^V3 · Edit 3$/);
});

test("the draft's Discard is reached from the version filter by keyboard", async () => {
	// Arrange
	arrange({
		versions: [
			{
				version_id: "v7",
				version_number: 3,
				title: "Edit 3",
				created_at: "2026-11-01T09:30:00Z",
				copied_from: null,
				parent_version_id: null,
				status: "not_run",
			},
		],
	});
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await chip());
	const filter = await screen.findByRole("searchbox", {
		name: "Filter versions",
	});

	// Act
	await userEvent.type(filter, "nothing matches");
	expect(screen.getByRole("menu")).toHaveTextContent(
		"Draft · 1 unsaved change",
	);
	await userEvent.keyboard("{ArrowDown}{Enter}");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Discard the draft?" }),
	).toBeVisible();
});

test.each([
	["Ctrl+Z on a Mac", true, { ctrlKey: true }],
	["⌘Z elsewhere", false, { metaKey: true }],
	["⌘Ctrl+Z on a Mac", true, { metaKey: true, ctrlKey: true }],
])("%s takes back nothing", async (_, mac, modifiers) => {
	// Arrange
	onMac.value = mac;
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);

	// Act
	fireEvent.keyDown(document.body, { key: "z", code: "KeyZ", ...modifiers });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

	// Assert
	await expectChip("V3 · Draft · 1 change");
});

test.each([
	["Ctrl+Z off a Mac", false, { ctrlKey: true }],
	["⌘Z on a Mac", true, { metaKey: true }],
])(
	"%s takes back the last edit on a layout that types no Latin letter",
	async (_, mac, modifiers) => {
		// Arrange
		onMac.value = mac;
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/generators`,
		});
		await chip();
		edit("g1", "p_nom", 30);

		// Act
		fireEvent.keyDown(document.body, { key: "я", code: "KeyZ", ...modifiers });

		// Assert
		await expectChip(/^V3 · Edit 3$/);
	},
);

test("⌘Z stands aside for a handler that takes the key after a microtask", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	const event = createEvent.keyDown(document.body, {
		key: "z",
		metaKey: true,
	});

	// Act
	fireEvent(document.body, event);
	// A browser runs microtasks between the listeners of a key it dispatches.
	await Promise.resolve();
	event.preventDefault();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

	// Assert
	await expectChip("V3 · Draft · 1 change");
});

test("⌘Z does nothing while the Discard dialog is open", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});

	// Act
	fireEvent.keyDown(dialog, { key: "z", metaKey: true });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

	// Assert
	expect(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).toHaveTextContent("p_nom");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Keep editing" }),
	);
	await expectChip("V3 · Draft · 1 change");
});

test("Discard asks again when an edit lands before it is stored", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});

	// Act
	fireEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The draft has changed.",
	);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [update("g1", "p_nom", null, 30), update("g2", "p_nom", null, 40)],
	});
});

test("the Discard dialog closes when another tab empties the draft", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	await screen.findByRole("dialog", { name: "Discard the draft?" });

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, undefined);
	tellThisTab();

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	await expectChip(/^V3 · Edit 3$/);
});

test("Discard over another tab's write asks again, and drops the edits held only here", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const stop = abortIndexedDbCommits();
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());
	stop();
	const theirs = [update("g1", "p_nom", null, 30), update("g3", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The draft has changed.",
	);
	await waitFor(() =>
		expect(readDraft("gb", "zonal")?.entries).toEqual(theirs),
	);
	await act(async () => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: theirs,
	});
});

test("a second Discard over another tab's write deletes the draft as now shown", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	const stop = abortIndexedDbCommits();
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());
	stop();
	const theirs = [update("g1", "p_nom", null, 30), update("g3", "p_nom", 5, 6)];
	storeDraft(theirs, { stamp: "another tab" });
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const confirm = within(dialog).getByRole("button", {
		name: "Discard changes",
	});
	await userEvent.click(confirm);
	await within(dialog).findByRole("alert");

	// Act
	await userEvent.click(confirm);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	await act(async () => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
	await expectChip(/^V3 · Edit 3$/);
});

test("the Discard confirmation closes when the page moves to another project's network of the same name", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	await screen.findByRole("dialog", { name: "Discard the draft?" });

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components",
			params: { project: "uk", name: "zonal" },
		}),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [update("g1", "p_nom", 10, 20)],
	});
});

test("the Discard confirmation closes when the page moves to an earlier version", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	await screen.findByRole("dialog", { name: "Discard the draft?" });

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/versions/$version/components",
			params: { project: "gb", name: "zonal", version: "v3" },
		}),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
});

test("Discard asks again when an edit lands after it began but before it deletes", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const before = indexedDbReads();
	const release = holdIndexedDbReads();
	try {
		fireEvent.click(
			within(dialog).getByRole("button", { name: "Discard changes" }),
		);
		await waitFor(() => expect(indexedDbReads()).toBe(before + 1));

		// Act
		edit("g2", "p_nom", 40);
	} finally {
		release();
	}
	await act(async () => draftsSettled());

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The draft has changed.",
	);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [update("g1", "p_nom", 10, 20), update("g2", "p_nom", null, 40)],
	});
});

async function holdDiscard() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const release = holdIndexedDbWrites();
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	return release;
}

async function expectDiscardLists(names: string[]) {
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const listed = within(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).getAllByRole("listitem");
	expect(listed).toHaveLength(names.length);
	names.forEach((name, index) => {
		expect(listed[index]).toHaveTextContent(name);
	});
}

test("an edit the browser refuses while a Discard is stored shows on the emptied draft", async () => {
	// Arrange
	const release = await holdDiscard();
	edit("g2", "p_nom", 40);
	const stop = abortIndexedDbCommits();

	// Act
	release();
	await act(async () => draftsSettled());
	stop();

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
	await expectChip("V3 · Draft · 1 change");
	await expectDiscardLists(["g2"]);
});

test("edits the browser refuses while a Discard is stored keep the emptied draft for the next edit", async () => {
	// Arrange
	const release = await holdDiscard();
	edit("g2", "p_nom", 40);
	edit("g3", "p_nom", 50);
	const stop = abortIndexedDbCommits();
	release();
	await act(async () => draftsSettled());
	stop();

	// Act
	edit("g4", "p_nom", 60);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [
			update("g2", "p_nom", null, 40),
			update("g3", "p_nom", null, 50),
			update("g4", "p_nom", null, 60),
		],
	});
	await expectChip("V3 · Draft · 3 changes");
	await expectDiscardLists(["g2", "g3", "g4"]);
});

test("an edit whose read fails after a refused edit over a stored Discard is kept for the next edit", async () => {
	// Arrange
	const release = await holdDiscard();
	edit("g2", "p_nom", 40);
	edit("g3", "p_nom", 50);
	const releaseReads = holdIndexedDbReads();
	const reads = indexedDbReads();
	const stop = abortIndexedDbCommits();
	release();
	await waitFor(() => expect(indexedDbReads()).toBe(reads + 1));
	const stopReads = failIndexedDbReads();
	releaseReads();
	await act(async () => draftsSettled());
	stopReads();
	stop();
	await expectChip("V3 · Draft · 2 changes");

	// Act
	edit("g4", "p_nom", 60);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [
			update("g2", "p_nom", null, 40),
			update("g3", "p_nom", null, 50),
			update("g4", "p_nom", null, 60),
		],
	});
	await expectChip("V3 · Draft · 3 changes");
});

test("edits whose first read fails after a stored Discard keep the emptied draft", async () => {
	// Arrange
	const release = await holdDiscard();
	edit("g2", "p_nom", 40);
	edit("g3", "p_nom", 50);
	const stopReads = failIndexedDbReads();
	release();
	await act(async () => draftsSettled());
	stopReads();
	await expectChip("V3 · Draft · 2 changes");

	// Act
	edit("g4", "p_nom", 60);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [
			update("g2", "p_nom", null, 40),
			update("g3", "p_nom", null, 50),
			update("g4", "p_nom", null, 60),
		],
	});
	await expectChip("V3 · Draft · 3 changes");
});

test("an edit undone while the stored draft cannot be read is not stored once it can", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const stopReads = failIndexedDbReads();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await act(async () => draftsSettled());
	stopReads();

	// Act
	edit("g3", "p_nom", 50);
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [update("g1", "p_nom", 10, 20), update("g3", "p_nom", null, 50)],
	});
	await expectChip("V3 · Draft · 2 changes");
});

test("an edit stored once reads recover, with nothing stored, keeps the Undo history", async () => {
	// Arrange
	const stopReads = failIndexedDbReads();
	const first = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	stopReads();
	edit("g2", "p_nom", 40);
	await act(async () => draftsSettled());

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);
	await act(async () => draftsSettled());

	// Assert
	await expectChip("V3 · Draft · 1 change");
	first.unmount();
	forgetLoadedDrafts();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await expectChip("V3 · Draft · 1 change");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		entries: [update("g1", "p_nom", null, 30)],
	});
});

test("an edit made before reads recover keeps its Undo once the empty store is read", async () => {
	// Arrange
	const stopReads = failIndexedDbReads();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	stopReads();

	// Act
	await act(async () => loadDraft("gb", "zonal"));
	await act(async () => draftsSettled());

	// Assert
	await userEvent.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);
	await act(async () => draftsSettled());
	await expectChip(/^V3 · Edit 3$/);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("a Discard of an edit made before reads recover deletes it", async () => {
	// Arrange
	const stopReads = failIndexedDbReads();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	stopReads();
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);
	await act(async () => draftsSettled());

	// Assert
	expect(await screen.findByText("Draft discarded")).toBeVisible();
	expect(screen.queryByRole("alert")).toBeNull();
	await expectChip(/^V3 · Edit 3$/);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

function missingNetwork() {
	server.use(
		http.get("*/projects/gb/networks/gone", () =>
			HttpResponse.json(
				{ type: "about:blank", title: "Not Found", status: 404 },
				{ status: 404 },
			),
		),
	);
}

test("the Discard confirmation does not reopen when Back returns from a page the shell does not draw", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	missingNetwork();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	await screen.findByRole("dialog", { name: "Discard the draft?" });
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components",
			params: { project: "gb", name: "gone" },
		}),
	);
	await screen.findByRole("heading", { name: "Page not found" });

	// Act
	await act(async () => router.history.back());

	// Assert
	await screen.findByRole("button", { name: "Discard" });
	expect(
		screen.queryByRole("dialog", { name: "Discard the draft?" }),
	).toBeNull();
});

test("a Discard finishing after the page moved on does not close another network's confirmation", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "other"), {
		baseVersion: "v7",
		entries: [update("g1", "p_nom", 10, 20)],
		series: {},
	});
	await loadDraft("gb", "other");
	missingNetwork();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const first = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const release = holdIndexedDbWrites();
	await userEvent.click(
		within(first).getByRole("button", { name: "Discard changes" }),
	);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components",
			params: { project: "gb", name: "gone" },
		}),
	);
	await screen.findByRole("heading", { name: "Page not found" });
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components",
			params: { project: "gb", name: "other" },
		}),
	);
	await userEvent.click(await chip());
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Discard" }),
	);
	await screen.findByRole("dialog", { name: "Discard the draft?" });

	// Act
	release();
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
	expect(
		screen.getByRole("dialog", { name: "Discard the draft?" }),
	).toBeVisible();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "other")),
	).toBeDefined();
});

// Another tab that holds the network's lock, and answers a Take over by letting go.
function writerElsewhere() {
	const tab = anotherTab();
	let letGo = () => {};
	const held = tab.locks
		.request(
			LOCK,
			() =>
				new Promise<void>((resolve) => {
					letGo = resolve;
				}),
		)
		.catch((error: unknown) => error);
	const channel = new BroadcastChannel("conductor.drafts");
	channel.onmessage = ({ data }) => {
		if (data?.kind !== "release" || data.key !== KEY) return;
		channel.postMessage({ kind: "releasing", key: KEY, id: data.id });
		channel.postMessage({ kind: "released", key: KEY, id: data.id });
		letGo();
	};
	onTestFinished(() => channel.close());
	return { held, channel };
}

test("a second tab on a network reads it: its draft bar says so, without Save, Discard or Undo", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	writerElsewhere();

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	expect(await screen.findByText("Editing in another tab")).toBeVisible();
	expect(screen.getByRole("button", { name: "Take over" })).toBeVisible();
	await expectChip("V3 · Draft · 1 change");
	expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
	expect(screen.queryByRole("button", { name: /Save version/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /Save and solve/ })).toBeNull();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

test("a reader's network menu offers no rename, discard or delete, but still copies", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	holdElsewhere(LOCK);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByText("Editing in another tab");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	).toBeVisible();
	expect(screen.queryByRole("menuitem", { name: "Rename…" })).toBeNull();
	expect(screen.queryByRole("menuitem", { name: "Discard draft" })).toBeNull();
	expect(screen.queryByRole("menuitem", { name: "Delete…" })).toBeNull();
});

test("the first tab on a network writes it, with no banner", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	expect(await screen.findByRole("button", { name: "Discard" })).toBeVisible();
	expect(screen.queryByText("Editing in another tab")).toBeNull();
});

test("⌘S and ⌘Z leave a reader's draft alone", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	writerElsewhere();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByText("Editing in another tab");
	const save = createEvent.keyDown(window, { key: "s", metaKey: true });

	// Act
	fireEvent(window, save);
	fireEvent.keyDown(document.body, { key: "z", metaKey: true });
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

	// Assert
	expect(save.defaultPrevented).toBe(false);
	expect(screen.queryByRole("dialog")).toBeNull();
	await expectChip("V3 · Draft · 1 change");
});

test("Take over makes a reader the writer", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const writer = writerElsewhere();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const user = userEvent.setup();

	// Act
	await user.click(await screen.findByRole("button", { name: "Take over" }));

	// Assert
	expect(await screen.findByRole("button", { name: "Discard" })).toBeVisible();
	expect(screen.queryByText("Editing in another tab")).toBeNull();
	await expect(writer.held).resolves.toBeUndefined();
	edit("g2", "p_nom", 6);
	await expectChip("V3 · Draft · 2 changes");
});

test("Take over from the version chip's menu sends draft_taken_over once this tab writes", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([update("g1", "p_nom", 10, 20)]);
	writerElsewhere();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByText("Editing in another tab");
	await userEvent.click(await chip());

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Take over" }),
	);

	// Assert
	expect(await screen.findByRole("button", { name: "Discard" })).toBeVisible();
	await waitFor(() =>
		expect(
			track.mock.calls.filter(([event]) => event === "draft_taken_over"),
		).toEqual([["draft_taken_over", { from: "version_switcher" }]]),
	);
});

test("Take over from the Draft behind band sends draft_taken_over from the band", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([update("g1", "p_nom", 10, 20)], { baseVersion: "v6" });
	writerElsewhere();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const band = within(
		await screen.findByRole("region", { name: "Draft behind" }),
	);

	// Act
	await userEvent.click(await band.findByRole("button", { name: "Take over" }));

	// Assert
	await waitFor(() =>
		expect(
			track.mock.calls.filter(([event]) => event === "draft_taken_over"),
		).toEqual([["draft_taken_over", { from: "band" }]]),
	);
});

test("Take over from the header's banner sends draft_taken_over from the header", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([update("g1", "p_nom", 10, 20)]);
	writerElsewhere();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Take over" }),
	);

	// Assert
	expect(await screen.findByRole("button", { name: "Discard" })).toBeVisible();
	expect(
		track.mock.calls.filter(([event]) => event === "draft_taken_over"),
	).toEqual([["draft_taken_over", { from: "header" }]]);
});

test("an earlier version shows no banner while another tab edits the draft", async () => {
	// Arrange
	writerElsewhere();

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});

	// Assert
	expect(
		await screen.findByRole("button", { name: /^V3 · Edit 3, read-only/ }),
	).toBeVisible();
	expect(screen.queryByText("Editing in another tab")).toBeNull();
});

test("a reader reads the network again when the writer saves a version", async () => {
	// Arrange
	const { channel } = writerElsewhere();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByText("Editing in another tab");
	let reads = 0;
	const count = ({ request }: { request: Request }) => {
		const url = new URL(request.url);
		if (url.pathname === "/api/projects/gb/networks/zonal") reads += 1;
	};
	server.events.on("request:start", count);
	onTestFinished(() => server.events.removeListener("request:start", count));

	// Act
	channel.postMessage({ kind: "saved", key: KEY });

	// Assert
	await waitFor(() => expect(reads).toBeGreaterThan(0));
});

test("a reader follows a rename made in the writer's tab, and asks no more for the old name's lock", async () => {
	// Arrange
	const { channel } = writerElsewhere();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByText("Editing in another tab");

	// Act
	channel.postMessage({ kind: "renamed", key: KEY, to: "regional" });

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe(
			"/projects/gb/networks/regional/components/generators",
		),
	);
	const { pending = [] } = await navigator.locks.query();
	expect(pending.map((each) => each.name)).not.toContain(LOCK);
});

test("a tab opened on an earlier version leaves the draft's lock to the next tab", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});
	await screen.findByRole("button", { name: /^V3 · Edit 3, read-only/ });

	// Act
	const free = await anotherTab().locks.request(
		LOCK,
		{ ifAvailable: true },
		(lock) => lock !== null,
	);

	// Assert
	expect(free).toBe(true);
});

test("the draft bar shows neither the writer's controls nor the banner until the lock answers", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	const release = holdLockRequests();
	onTestFinished(release);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await expectChip("V3 · Draft · 1 change");
	const before = {
		discard: screen.queryByRole("button", { name: "Discard" }),
		banner: screen.queryByText("Editing in another tab"),
	};

	// Act
	release();

	// Assert
	expect(before).toEqual({ discard: null, banner: null });
	expect(await screen.findByRole("button", { name: "Discard" })).toBeVisible();
});

test("moving to a network another tab edits never draws its writer's draft bar, the first render included", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "other"), {
		baseVersion: "v7",
		entries: [update("g1", "p_nom", 10, 20)],
		series: {},
	});
	void anotherTab().locks.request(
		"conductor.draft/gb/other",
		() => new Promise<void>(() => {}),
	);
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	let drawn = false;
	const observer = new MutationObserver((records) => {
		for (const { addedNodes } of records) {
			for (const node of addedNodes) {
				if (
					node instanceof HTMLElement &&
					[node, ...node.querySelectorAll("button")].some(
						(each) =>
							each.tagName === "BUTTON" && each.textContent === "Discard",
					)
				)
					drawn = true;
			}
		}
	});
	observer.observe(document.body, { childList: true, subtree: true });
	onTestFinished(() => observer.disconnect());

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project: "gb", name: "other", type: "generators" },
		}),
	);

	// Assert
	expect(await screen.findByText("Editing in another tab")).toBeVisible();
	expect(drawn).toBe(false);
});

test("a confirmed Discard sends draft_discarded once", async () => {
	// Arrange
	const track = startUserpilot();
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await expectChip("V3 · Edit 3");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track.mock.calls).toEqual([["draft_discarded"]]);
});

test("a Discard the browser refuses sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(async () => draftsSettled());
	await userEvent.click(screen.getByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await within(dialog).findByRole("alert");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track).not.toHaveBeenCalled();
});

test("a tab whose fence the browser refuses says it could not start editing, not that another tab edits", async () => {
	// Arrange
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	expect(
		await screen.findByText("This tab could not start editing"),
	).toBeVisible();
	expect(screen.queryByText("Editing in another tab")).toBeNull();
	expect(screen.getByRole("button", { name: "Take over" })).toBeVisible();
});
