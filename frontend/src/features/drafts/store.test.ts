import { renderHook, waitFor } from "@testing-library/react";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import {
	createEntry,
	type Draft,
	type DraftEntry,
	editField,
	emptyDraft,
	revertField,
} from "@/features/drafts/draft";
import {
	removeSeries,
	type SeriesAddress,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import {
	clearSaved,
	DRAFT_STORE,
	DRAFT_VALUE_CAP,
	discardDraft,
	draftLife,
	draftRevision,
	draftsSettled,
	forgetLoadedDrafts,
	loadDraft,
	moveDraft,
	readDraft,
	readDraftRecord,
	replaceDraft,
	setDraftAccess,
	subscribeDrafts,
	takeDraftWrites,
	undoEdit,
	updateConstraints,
	updateDraft,
	updateSeries,
	updateSeriesAt,
	type WriteOutcome,
	writeDraft,
} from "@/features/drafts/store";
import { useCanUndo, useDraftUndo } from "@/features/drafts/use-draft-undo";
import "@/i18n";
import {
	abortIndexedDbCommits,
	closeIndexedDbConnections,
	deleteInIndexedDb,
	failIndexedDbOpens,
	failIndexedDbReads,
	heldIndexedDbRequests,
	holdIndexedDbReads,
	holdIndexedDbWrites,
	indexedDbReads,
	refusedIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import { withoutWebLocks } from "@/test/web-locks";
import { toast } from "@/ui/toast";

const G1 = { type: "generators", name: "g1" };
const G2 = { type: "generators", name: "g2" };
const G3 = { type: "generators", name: "g3" };
const edited = editField(emptyDraft("v7"), G1, "p_nom", 20, undefined);
const SERIES = { generators: { p_max_pu: { g1: { "0": "0.5" } } } };

// These write with no claim of the draft, as a tab without Web Locks does.
beforeEach(() => {
	withoutWebLocks();
});

afterEach(() => {
	vi.restoreAllMocks();
});

function tellThisTab() {
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage("p/n");
	other.close();
}

// Microtasks, not timers: by a timer's turn the next write's read has begun too.
async function readBegun(before: number) {
	for (let turns = 0; indexedDbReads() === before; turns += 1) {
		if (turns === 1000) throw new Error("No read began");
		await Promise.resolve();
	}
}

const warnings = (add: { mock: { calls: { type?: string }[][] } }) =>
	add.mock.calls.filter(([options]) => options?.type === "warning");

test("a draft another tab writes reaches this one", async () => {
	// Arrange
	await loadDraft("p", "n");
	const listener = vi.fn();
	const unsubscribe = subscribeDrafts(listener);

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});
	tellThisTab();

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));
	expect(listener).toHaveBeenCalled();
	unsubscribe();
});

test("a write over another tab's unannounced write is refused, and leaves that write", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const theirs = editField(edited, G2, "p_nom", 6, undefined);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: theirs.entries,
		series: SERIES,
		stamp: "another tab",
	});

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, { type: "generators", name: "g3" }, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
		series: SERIES,
		entries: theirs.entries,
	});
	expect(readDraftRecord("p", "n")).toMatchObject({
		series: SERIES,
		entries: theirs.entries,
	});
});

test("a write the browser refuses keeps the draft in the tab and warns once", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	await loadDraft("p", "n");
	refuseIndexedDbWrites();

	// Act
	writeDraft("p", "n", edited);
	await draftsSettled();
	writeDraft("p", "n", editField(edited, G2, "p_nom", 6, undefined));
	await draftsSettled();

	// Assert
	expect(warnings(add)).toEqual([
		[
			expect.objectContaining({
				title: "This browser would not store your draft.",
			}),
		],
	]);
	expect(readDraft("p", "n")?.entries).toHaveLength(2);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a stored record that is not a draft reads as none", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v1",
		entries: [{ op: "rename", type: "buses", name: "b" }],
		series: {},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, "p/m", { entries: 3 });
	storeInIndexedDb("conductor", DRAFT_STORE, "p/o", {
		baseVersion: "v1",
		entries: [{ op: "create", type: "buses", name: "b", id: 7, body: {} }],
		series: {},
	});

	// Act
	await loadDraft("p", "n");
	await loadDraft("p", "m");
	await loadDraft("p", "o");

	// Assert
	expect([
		readDraftRecord("p", "n"),
		readDraftRecord("p", "m"),
		readDraftRecord("p", "o"),
	]).toEqual([undefined, undefined, undefined]);
});

test("an edit its replay drops leaves the draft as stored, not as first shown", async () => {
	// Arrange
	await loadDraft("p", "n");
	let replayed = false;
	updateDraft("p", "n", "v7", (draft) =>
		replayed ? draft : editField(draft, G1, "p_nom", 20, undefined),
	);
	expect(readDraft("p", "n")).toEqual(edited);

	// Act
	replayed = true;
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
	expect(readDraft("p", "n")).toBeUndefined();
});

test("a write made before the stored draft is read keeps what was stored", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
	});

	// Act
	updateDraft("p", "n", "v7", () => edited);
	await draftsSettled();

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	expect(readDraftRecord("p", "n")?.series).toEqual(SERIES);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
		series: SERIES,
	});
});

test("a draft over the cap of values warns once", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { g1: new Float64Array(DRAFT_VALUE_CAP + 1) },
			},
		},
	});
	await loadDraft("p", "n");

	// Act
	writeDraft("p", "n", edited);
	writeDraft("p", "n", editField(edited, G2, "p_nom", 6, undefined));
	await draftsSettled();

	// Assert
	expect(warnings(add)).toEqual([
		[
			expect.objectContaining({
				title: "This draft holds over 2,000,000 values.",
			}),
		],
	]);
});

test("a write after this tab's own reads no stored record", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const before = indexedDbReads();

	// Act
	writeDraft("p", "n", editField(edited, G2, "p_nom", 6, undefined));
	await draftsSettled();

	// Assert
	expect(indexedDbReads()).toBe(before);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: [
			expect.objectContaining({ name: "g1" }),
			expect.objectContaining({ name: "g2" }),
		],
	});
});

test("a component edit leaves a series part on another base where it rests", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: SERIES,
		seriesBaseVersion: "v6",
	});
	await loadDraft("p", "n");

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);

	// Assert
	expect(readDraftRecord("p", "n")?.seriesBaseVersion).toBe("v6");
	await draftsSettled();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		baseVersion: "v7",
		seriesBaseVersion: "v6",
		series: SERIES,
	});
});

test("a draft is stored after the browser closes the database under this tab", async () => {
	// Arrange
	await loadDraft("p", "n");
	closeIndexedDbConnections("conductor");

	// Act
	writeDraft("p", "n", edited);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("a write is announced to other tabs while nothing here subscribes", async () => {
	// Arrange
	await loadDraft("p", "n");
	const heard: unknown[] = [];
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	other.onmessage = (event) => heard.push(event.data);

	// Act
	writeDraft("p", "n", edited);
	await draftsSettled();

	// Assert
	await waitFor(() => expect(heard).toContain("p/n"));
});

test("a draft another tab writes while nothing here subscribes is shown once a page subscribes again", async () => {
	// Arrange
	await loadDraft("p", "n");
	subscribeDrafts(() => {})();
	await draftsSettled();
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});
	tellThisTab();
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));

	// Act
	const listener = vi.fn();
	const unsubscribe = subscribeDrafts(listener);
	onTestFinished(unsubscribe);

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	expect(listener).not.toHaveBeenCalled();
});

test("a created component's series follow its rename and leave with its create", async () => {
	// Arrange
	const body = { bus: "b1" };
	const created = {
		op: "create" as const,
		type: "generators",
		name: "New wind",
		body,
	};
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [created],
		series: { generators: { p_max_pu: { "New wind": { "0": "0.4" } } } },
	});
	await loadDraft("p", "n");
	const held = readDraft("p", "n");
	const entry = held?.entries[0];
	if (held === undefined || entry === undefined) throw new Error("no draft");

	// Act
	writeDraft("p", "n", { ...held, entries: [{ ...entry, name: "Wind 2" }] });
	const renamed = readDraftRecord("p", "n")?.series;
	await draftsSettled();
	forgetLoadedDrafts();
	await loadDraft("p", "n");
	const reloaded = readDraftRecord("p", "n")?.series;
	writeDraft("p", "n", undefined);

	// Assert
	const moved = { generators: { p_max_pu: { "Wind 2": { "0": "0.4" } } } };
	expect(renamed).toEqual(moved);
	expect(reloaded).toEqual(moved);
	expect(readDraftRecord("p", "n")).toBeUndefined();
	await draftsSettled();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a write pending when another tab's draft is heard is refused over that draft, which this tab then shows", async () => {
	// Arrange
	await loadDraft("p", "n");
	const before = indexedDbReads();
	const stop = abortIndexedDbCommits();
	const release = holdIndexedDbWrites();
	writeDraft("p", "n", edited);
	const theirs = editField(emptyDraft("v7"), G2, "p_nom", 6, undefined);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: theirs.entries,
		series: {},
		stamp: "another tab",
	});
	const witness = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => witness.close());
	const heard = new Promise((resolve) => {
		witness.onmessage = resolve;
	});
	tellThisTab();
	await heard;

	// Act
	release();
	await draftsSettled();
	stop();

	// Assert
	expect(readDraft("p", "n")).toEqual(theirs);
	expect(indexedDbReads()).toBeGreaterThan(before);
});

test("a created component's series leave with its create when only empty series are left", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v6",
		entries: [{ op: "create", type: "generators", name: "New wind", body: {} }],
		series: {
			generators: { p_max_pu: { "New wind": { "0": "0.4" }, g2: {} } },
		},
	});
	await loadDraft("p", "n");

	// Act
	writeDraft("p", "n", undefined);
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G1, "p_nom", 20, undefined),
	);

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	await draftsSettled();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		baseVersion: "v7",
	});
});

test("a draft is stored once the database opens after it first would not", async () => {
	// Arrange
	vi.spyOn(toast, "add");
	const stop = failIndexedDbOpens();
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	stop();
	expect(readDraft("p", "n")).toEqual(edited);

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: [
			expect.objectContaining({ name: "g1" }),
			expect.objectContaining({ name: "g2" }),
		],
	});
});

test("an edit after another tab discards a draft stored with no stamp is refused, and does not bring it back", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", undefined);

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
	expect(readDraft("p", "n")).toBeUndefined();
});

test("an edit made while a Discard is being stored lands on the emptied draft", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const release = holdIndexedDbWrites();
	const discarded = discardDraft("p", "n", draftRevision("p", "n"));
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	release();

	// Assert
	expect(await discarded).toBe("stored");
	await draftsSettled();
	const after = editField(emptyDraft("v7"), G2, "p_nom", 6, undefined);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: after.entries,
	});
	expect(readDraft("p", "n")).toEqual(after);
});

// The page cannot order this: its Discard dialog covers the Undo control and takes ⌘Z
// until the Discard is stored.
test("an Undo after a refused edit that a Discard stored under leaves the emptied draft empty", async () => {
	// Arrange
	vi.spyOn(toast, "add");
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const release = holdIndexedDbWrites();
	void discardDraft("p", "n", draftRevision("p", "n"));
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	const before = readDraftRecord("p", "n");
	const g2 = updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	const stop = abortIndexedDbCommits();
	release();
	await draftsSettled();
	stop();
	expect(refusedIndexedDbWrites()).toBe(1);
	expect(readDraft("p", "n")).toEqual(
		editField(emptyDraft("v7"), G2, "p_nom", 6, undefined),
	);

	// Act
	undoEdit("p", "n", g2, before);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
	expect(readDraft("p", "n")).toBeUndefined();
});

test("another tab's notification this tab cannot read leaves the draft as it was until the next load", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});
	await loadDraft("p", "n");
	const revision = draftRevision("p", "n");
	const theirs = editField(edited, G2, "p_nom", 6, undefined);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: theirs.entries,
		series: {},
		stamp: "another tab, later",
	});
	const before = indexedDbReads();
	const stop = failIndexedDbReads();

	// Act
	tellThisTab();
	await waitFor(() => expect(indexedDbReads()).toBe(before + 1));
	await draftsSettled();
	stop();

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	expect(draftRevision("p", "n")).toBe(revision);
	await loadDraft("p", "n");
	expect(readDraft("p", "n")).toEqual(theirs);
});

test("a notification of the write this tab already rests on leaves the revision", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const revision = draftRevision("p", "n");
	const before = indexedDbReads();

	// Act
	tellThisTab();
	await waitFor(() => expect(indexedDbReads()).toBe(before + 1));
	await draftsSettled();

	// Assert
	expect(draftRevision("p", "n")).toBe(revision);
	expect(readDraft("p", "n")).toEqual(edited);
});

test("a stored draft that could not be read is read again by the next load", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
	});
	const stop = failIndexedDbReads();
	await loadDraft("p", "n");
	stop();

	// Act
	await loadDraft("p", "n");

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
});

test("edits after a failed first read are refused over the draft found stored, which this tab then shows", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: SERIES,
	});
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	stopReads();

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		series: SERIES,
		entries: edited.entries,
	});
	expect(readDraftRecord("p", "n")).toMatchObject({
		series: SERIES,
		entries: edited.entries,
	});
});

test("an edit made while no read succeeds is kept over the draft a later load reads, and stored with the next write", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: SERIES,
		stamp: "stored",
	});
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	await draftsSettled();
	stopReads();
	await loadDraft("p", "n");

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		series: SERIES,
		entries: [
			...edited.entries,
			expect.objectContaining({ name: "g2" }),
			expect.objectContaining({ name: "g3" }),
		],
	});
});

test("an edit made while no read succeeds is not replayed over a draft another tab writes after a later load", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: SERIES,
		stamp: "stored",
	});
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	await draftsSettled();
	stopReads();
	await loadDraft("p", "n");
	const theirs = editField(edited, G2, "p_nom", 9, undefined);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...theirs,
		series: SERIES,
		stamp: "another tab",
	});
	const add = vi.spyOn(toast, "add");
	tellThisTab();
	await waitFor(() => expect(readDraft("p", "n")).toEqual(theirs));

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 1, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: editField(theirs, G3, "p_nom", 1, undefined).entries,
	});
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed this draft, so your change was not stored.",
		}),
	);
});

test("an edit that writes a field the draft holds a series for stores the rest of the edit and leaves the series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: SERIES,
	});
	await loadDraft("p", "n");

	// Act
	const outcome = await new Promise<WriteOutcome>((resolve) => {
		updateDraft(
			"p",
			"n",
			"v7",
			(draft) =>
				editField(
					editField(draft, G1, "p_max_pu", 0.7, undefined),
					G2,
					"p_nom",
					6,
					undefined,
				),
			resolve,
		);
	});
	await draftsSettled();

	// Assert
	expect(outcome).toBe("stored");
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as Draft & {
		series: unknown;
	};
	expect(stored.entries).toEqual(
		editField(edited, G2, "p_nom", 6, undefined).entries,
	);
	expect(stored.series).toEqual(SERIES);
});

// The page cannot order this: it needs the edit's read to fail between two microtasks.
test("a Discard made while an earlier write's read fails waits for its own write", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
	});
	await loadDraft("p", "n");
	vi.spyOn(toast, "add");
	const before = indexedDbReads();
	const stopReads = failIndexedDbReads();
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	const discarded = discardDraft("p", "n", draftRevision("p", "n"));
	await readBegun(before);
	stopReads();

	// Act
	const outcome = await discarded;
	await draftsSettled();

	// Assert
	expect(outcome).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
	expect(readDraftRecord("p", "n")).toBeUndefined();
});

test("an Undo queued behind a Discard is dropped and does not bring the discarded edit back", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	await loadDraft("p", "n");
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G1, "p_nom", 20, undefined),
	);
	const before = readDraftRecord("p", "n");
	const operation = updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	await draftsSettled();
	const release = holdIndexedDbWrites();
	const discarded = discardDraft("p", "n", draftRevision("p", "n"));
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	undoEdit("p", "n", operation, before);
	release();
	expect(await discarded).toBe("stored");
	await draftsSettled();

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	const after = editField(emptyDraft("v7"), G3, "p_nom", 9, undefined);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: after.entries,
	});
	expect(readDraft("p", "n")).toEqual(after);
	expect(add).not.toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed the draft, so Undo was not applied.",
		}),
	);
});

test("an Undo over another tab's write since says it was not applied", async () => {
	// Arrange
	await loadDraft("p", "n");
	const before = readDraftRecord("p", "n");
	const operation = updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G1, "p_nom", 20, undefined),
	);
	await draftsSettled();
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...editField(edited, G2, "p_nom", 6, undefined),
		series: {},
		stamp: "another tab",
	});
	const add = vi.spyOn(toast, "add");

	// Act
	undoEdit("p", "n", operation, before);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
	});
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed the draft, so Undo was not applied.",
		}),
	);
});

const NEW_WIND = {
	op: "create" as const,
	type: "generators",
	name: "New wind",
	body: { bus: "b1" },
};
const WIND_SERIES = {
	generators: { p_max_pu: { "New wind": { "0": "0.4" } } },
};
const windValues = () => ({
	generators: { p_set: { "New wind": new Float64Array([1, 2]) } },
});
const WITH_G3 = editField(edited, G3, "p_nom", 9, undefined).entries;
// A Float64Array read back from the fake is another realm's, which toEqual tells apart.
const windValuesIn = (record: unknown) =>
	Array.from(
		(
			record as
				| { values?: { generators?: { p_set?: Record<string, Float64Array> } } }
				| undefined
		)?.values?.generators?.p_set?.["New wind"] ?? [],
	);

function removeNewWind() {
	useDraftUndo.getState().undoable("p", "n", () =>
		updateDraft("p", "n", "v7", (draft) => ({
			...draft,
			entries: draft.entries.filter((entry) => entry.name !== "New wind"),
		})),
	);
}

test("Undo of removing a created component brings back its series cells and values", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND, ...edited.entries],
		series: WIND_SERIES,
		values: windValues(),
	});
	await loadDraft("p", "n");
	removeNewWind();
	await draftsSettled();
	expect(readDraftRecord("p", "n")?.series).toEqual({});

	// Act
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();

	// Assert
	const restored = {
		entries: [NEW_WIND, ...edited.entries],
		series: WIND_SERIES,
	};
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n");
	expect(readDraftRecord("p", "n")).toMatchObject(restored);
	expect(windValuesIn(readDraftRecord("p", "n"))).toEqual([1, 2]);
	expect(stored).toMatchObject(restored);
	expect(windValuesIn(stored)).toEqual([1, 2]);
});

test("removing a created component over another tab's write is refused, and keeps that write's series cells and values", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND, ...edited.entries],
		series: WIND_SERIES,
		values: windValues(),
		stamp: "another tab",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND, ...WITH_G3],
		series: WIND_SERIES,
		values: windValues(),
		stamp: "another tab, later",
	});

	// Act
	removeNewWind();
	await draftsSettled();

	// Assert
	const theirs = { entries: [NEW_WIND, ...WITH_G3], series: WIND_SERIES };
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n");
	expect(stored).toMatchObject(theirs);
	expect(windValuesIn(stored)).toEqual([1, 2]);
	expect(readDraftRecord("p", "n")).toMatchObject(theirs);
	expect(windValuesIn(readDraftRecord("p", "n"))).toEqual([1, 2]);
});

test("a rename over another tab's write is refused, and keeps the created component's series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND],
		series: WIND_SERIES,
		stamp: "another tab",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND, ...edited.entries],
		series: WIND_SERIES,
		stamp: "another tab, later",
	});
	const held = readDraft("p", "n");
	const entry = held?.entries[0];
	if (held === undefined || entry === undefined) throw new Error("no draft");

	// Act
	writeDraft("p", "n", {
		...held,
		entries: [{ ...entry, name: "Wind 2" }],
	});
	await draftsSettled();

	// Assert
	const theirs = {
		entries: [NEW_WIND, ...edited.entries],
		series: WIND_SERIES,
	};
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject(
		theirs,
	);
	expect(readDraftRecord("p", "n")).toMatchObject(theirs);
});

test("an Undo history keeps its own edits and Undos and is released once another write moves the draft on", async () => {
	// Arrange
	await loadDraft("p", "n");
	for (const [name, value] of [
		[G1, 20],
		[G2, 6],
	] as const) {
		useDraftUndo
			.getState()
			.undoable("p", "n", () =>
				updateDraft("p", "n", "v7", (draft) =>
					editField(draft, name, "p_nom", value, undefined),
				),
			);
	}
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();
	const canUndo = renderHook(() => useCanUndo("p", "n"));
	const kept = canUndo.result.current;

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: WITH_G3,
		series: {},
		stamp: "another tab",
	});
	tellThisTab();

	// Assert
	expect(kept).toBe(true);
	await waitFor(() => expect(canUndo.result.current).toBe(false));
});

test("a whole-draft write retried after another tab's write is refused, and keeps that write", async () => {
	// Arrange
	vi.spyOn(toast, "add");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND],
		series: WIND_SERIES,
	});
	await loadDraft("p", "n");
	const held = readDraft("p", "n");
	const entry = held?.entries[0];
	if (held === undefined || entry === undefined) throw new Error("no draft");
	const stop = abortIndexedDbCommits();
	writeDraft("p", "n", { ...held, entries: [{ ...entry, name: "Wind 2" }] });
	await draftsSettled();
	stop();
	const theirs = editField(emptyDraft("v7"), G2, "p_nom", 6, undefined);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND, ...theirs.entries],
		series: WIND_SERIES,
		stamp: "another tab",
	});

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
		entries: [NEW_WIND, ...theirs.entries],
		series: WIND_SERIES,
	});
});

function renameWind(to: string, body?: Record<string, unknown>) {
	const held = readDraft("p", "n");
	const entry = held?.entries[0];
	if (held === undefined || entry?.op !== "create")
		throw new Error("no create");
	writeDraft("p", "n", {
		...held,
		entries: [{ ...entry, name: to, body: body ?? entry.body }],
	});
}

const windSeriesAt = (name: string) => ({
	generators: { p_max_pu: { [name]: { "0": "0.4" } } },
});

test("a created component renamed twice across a write and a reload keeps its id, and its series follow", async () => {
	// Arrange
	const created = createEntry(
		{ type: "generators", name: "New wind" },
		{ bus: "b1" },
	);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [created],
		series: WIND_SERIES,
	});
	await loadDraft("p", "n");
	renameWind("Wind 2");
	await draftsSettled();
	forgetLoadedDrafts();
	await loadDraft("p", "n");

	// Act
	renameWind("Wind 3", { bus: "b1", p_nom: 5 });
	await draftsSettled();

	// Assert
	const renamed = {
		entries: [{ id: created.id, name: "Wind 3", body: { p_nom: 5 } }],
		series: windSeriesAt("Wind 3"),
	};
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject(
		renamed,
	);
	expect(readDraftRecord("p", "n")).toMatchObject(renamed);
});

test("a rename of a created component over another tab's rename of it is refused, and keeps that tab's rename", async () => {
	// Arrange
	const created = createEntry(
		{ type: "generators", name: "New wind" },
		{ bus: "b1" },
	);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [created],
		series: WIND_SERIES,
	});
	await loadDraft("p", "n");
	const stop = abortIndexedDbCommits();
	renameWind("Wind 2");
	await draftsSettled();
	stop();
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [{ ...created, name: "Their wind" }],
		series: windSeriesAt("Their wind"),
		stamp: "another tab",
	});

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
		entries: [{ id: created.id, name: "Their wind" }],
		series: windSeriesAt("Their wind"),
	});
});

test("a rename of a created component over another tab's create under that name is refused, and keeps that tab's components", async () => {
	// Arrange
	const created = createEntry(
		{ type: "generators", name: "New wind" },
		{ bus: "b1" },
	);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [created],
		series: WIND_SERIES,
	});
	await loadDraft("p", "n");
	const stop = abortIndexedDbCommits();
	renameWind("Wind 2");
	await draftsSettled();
	stop();
	const theirs = createEntry(
		{ type: "generators", name: "Wind 2" },
		{ bus: "b2" },
	);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [created, theirs],
		series: seriesAt({ "New wind": "0.4", "Wind 2": "0.9" }),
		stamp: "another tab",
	});

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
		entries: [
			{ id: created.id, name: "New wind" },
			{ id: theirs.id, name: "Wind 2" },
		],
		series: seriesAt({ "New wind": "0.4", "Wind 2": "0.9" }),
	});
});

const seriesAt = (cells: Record<string, string>) => ({
	generators: {
		p_max_pu: Object.fromEntries(
			Object.entries(cells).map(([name, cell]) => [name, { "0": cell }]),
		),
	},
});

// Stores `base`, then writes `mine` as a whole draft that the browser refuses, so the
// next write replays it over `theirs`, which another tab stored meanwhile.
async function replayOver(
	base: { entries: unknown[]; series: unknown },
	mine: (draft: Draft) => Draft,
	theirs: { entries: unknown[]; series: unknown },
) {
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		...base,
	});
	await loadDraft("p", "n");
	const held = readDraft("p", "n");
	if (held === undefined) throw new Error("no draft");
	const stop = abortIndexedDbCommits();
	writeDraft("p", "n", mine(held));
	await draftsSettled();
	stop();
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		...theirs,
		stamp: "another tab",
	});
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();
	return storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as {
		entries: DraftEntry[];
		series: unknown;
	};
}

const renamed = (draft: Draft, from: string, to: string): Draft => ({
	...draft,
	entries: draft.entries.map((entry) =>
		entry.name === from ? { ...entry, name: to } : entry,
	),
});

test("clearing this tab's last change over another tab's unseen write is refused, and keeps that tab's draft", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const theirs = editField(
		editField(emptyDraft("v8"), G1, "marginal_cost", 4, undefined),
		G2,
		"p_nom",
		6,
		undefined,
	);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v8",
		entries: editField(
			edited,
			G1,
			"marginal_cost",
			4,
			undefined,
		).entries.concat(theirs.entries[1] ?? []),
		series: {},
		stamp: "another tab",
	});

	// Act
	writeDraft("p", "n", undefined);
	await draftsSettled();
	forgetLoadedDrafts();
	await loadDraft("p", "n");

	// Assert
	expect(readDraft("p", "n")).toEqual({
		baseVersion: "v8",
		entries: editField(
			edited,
			G1,
			"marginal_cost",
			4,
			undefined,
		).entries.concat(theirs.entries[1] ?? []),
	});
});

test("a rename over another tab's rename of a second create onto the same name is refused, and keeps that tab's draft", async () => {
	// Arrange
	const a = createEntry({ type: "generators", name: "A" }, { bus: "b1" });
	const b = createEntry({ type: "generators", name: "B" }, { bus: "b2" });

	const theirs = {
		entries: [{ ...b, name: "C" }, a],
		series: seriesAt({ A: "0.1", C: "0.2" }),
	};

	// Act
	const stored = await replayOver(
		{ entries: [b, a], series: seriesAt({ A: "0.1", B: "0.2" }) },
		(draft) => renamed(draft, "A", "C"),
		theirs,
	);

	// Assert
	expect(stored).toMatchObject({ ...theirs, stamp: "another tab" });
});

test("a create over another tab's rename onto its name is refused, and keeps that tab's draft", async () => {
	// Arrange
	const x = createEntry({ type: "generators", name: "X" }, { bus: "b1" });
	const y = createEntry({ type: "generators", name: "Their" }, { bus: "b2" });

	const theirs = {
		entries: [{ ...x, name: "Their" }],
		series: seriesAt({ Their: "0.1" }),
	};

	// Act
	const stored = await replayOver(
		{ entries: [x], series: seriesAt({ X: "0.1" }) },
		(draft) => ({ ...draft, entries: [...draft.entries, y] }),
		theirs,
	);

	// Assert
	expect(stored).toMatchObject({ ...theirs, stamp: "another tab" });
});

test("a rename over another tab's draft that moved the names is refused, and keeps that tab's draft", async () => {
	// Arrange
	const a = createEntry({ type: "generators", name: "A" }, { bus: "b1" });
	const b = createEntry({ type: "generators", name: "B" }, { bus: "b2" });
	const c = createEntry({ type: "generators", name: "C" }, { bus: "b3" });

	const theirs = {
		entries: [{ ...b, name: "A" }, { ...a, name: "X" }, c],
		series: seriesAt({ A: "0.2", X: "0.1", C: "0.3" }),
	};

	// Act
	const stored = await replayOver(
		{ entries: [b, a, c], series: seriesAt({ A: "0.1", B: "0.2", C: "0.3" }) },
		(draft) => renamed(draft, "C", "X"),
		theirs,
	);

	// Assert
	expect(stored).toMatchObject({ ...theirs, stamp: "another tab" });
});

test("series of a component named __proto__ survive the removal of an unrelated create", async () => {
	// Arrange
	const cells = JSON.parse(
		'{"__proto__": {"0": "0.5"}, "New wind": {"0": "0.4"}}',
	);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_WIND],
		series: { generators: { p_max_pu: cells } },
		values: {
			generators: {
				p_set: Object.fromEntries([
					["__proto__", new Float64Array([1, 2])],
					["New wind", new Float64Array([3])],
				]),
			},
		},
	});
	await loadDraft("p", "n");

	// Act
	removeNewWind();
	await draftsSettled();

	// Assert
	for (const record of [
		readDraftRecord("p", "n"),
		storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as ReturnType<
			typeof readDraftRecord
		>,
	]) {
		expect(Object.entries(record?.series.generators?.p_max_pu ?? {})).toEqual([
			["__proto__", { "0": "0.5" }],
		]);
		expect(
			Object.entries(record?.values?.generators?.p_set ?? {}).map(
				([name, values]) => [name, Array.from(values)],
			),
		).toEqual([["__proto__", [1, 2]]]);
	}
});

test("a create made through updateDraft and renamed before either is stored keeps one create, its id and its series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: WIND_SERIES,
	});
	await loadDraft("p", "n");
	const stop = abortIndexedDbCommits();
	updateDraft("p", "n", "v7", (draft) => ({
		...draft,
		entries: [
			...draft.entries,
			createEntry({ type: "generators", name: "New wind" }, { bus: "b1" }),
		],
	}));
	const made = readDraft("p", "n")?.entries[0];
	if (made?.op !== "create") throw new Error("no create");
	renameWind("Wind 2");
	await draftsSettled();
	stop();

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: [
			{ op: "create", id: made.id, name: "Wind 2" },
			expect.objectContaining({ name: "g3" }),
		],
		series: windSeriesAt("Wind 2"),
	});
});

test("a rename over another tab's record is refused, and moves no create's series", async () => {
	// Arrange
	const a = createEntry({ type: "generators", name: "A" }, { bus: "b1" });
	const b = createEntry({ type: "generators", name: "B" }, { bus: "b2" });

	const theirs = {
		entries: [
			{ ...a, name: "X" },
			{ ...b, name: "A" },
		],
		series: seriesAt({ X: "0.1", A: "0.2" }),
	};

	// Act
	const stored = await replayOver(
		{ entries: [a, b], series: seriesAt({ A: "0.1", B: "0.2" }) },
		(draft) =>
			renamed(
				{ ...draft, entries: draft.entries.filter(({ name }) => name !== "B") },
				"A",
				"B",
			),
		theirs,
	);

	// Assert
	expect(stored).toMatchObject({ ...theirs, stamp: "another tab" });
});

test("an edit after a Re-apply that left nothing to save keeps its Undo step", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});
	await loadDraft("p", "n");
	const planned = readDraftRecord("p", "n");
	if (planned === undefined) throw new Error("No draft loaded");
	expect(await replaceDraft("p", "n", planned, undefined)).toBe("stored");

	// Act
	useDraftUndo
		.getState()
		.undoable("p", "n", () =>
			updateDraft("p", "n", "v8", (draft) =>
				editField(draft, G2, "p_nom", 6, undefined),
			),
		);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: editField(emptyDraft("v8"), G2, "p_nom", 6, undefined).entries,
	});
	expect(renderHook(() => useCanUndo("p", "n")).result.current).toBe(true);
});

test("a rename after an Undo the browser would not store leaves no undone edit under the old name", async () => {
	// Arrange
	vi.spyOn(toast, "add");
	await loadDraft("p", "n");
	const before = readDraftRecord("p", "n");
	const edit = updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G1, "p_nom", 20, undefined),
	);
	await draftsSettled();
	const stop = abortIndexedDbCommits();
	undoEdit("p", "n", edit, before);
	await draftsSettled();
	stop();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
	expect(readDraft("p", "n")).toBeUndefined();

	// Act
	const moved = await moveDraft("p", "n", "m");
	await draftsSettled();

	// Assert
	expect(moved).toBe("none");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toBeUndefined();
	forgetLoadedDrafts();
	await loadDraft("p", "n");
	expect(readDraft("p", "n")).toBeUndefined();
});

test("a rename from a network with no draft onto one that has a draft does not warn", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/m", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "elsewhere",
	});

	// Act
	const moved = await moveDraft("p", "n", "m");
	await draftsSettled();

	// Assert
	expect(moved).toBe("none");
	expect(add).not.toHaveBeenCalled();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toMatchObject({
		entries: edited.entries,
	});
});

test("an edit that changes nothing keeps the Undo of an edit that emptied the draft", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
	});
	await loadDraft("p", "n");
	useDraftUndo
		.getState()
		.undoable(
			"p",
			"n",
			() => updateDraft("p", "n", "v7", (draft) => ({ ...draft, entries: [] })),
			true,
		);
	await draftsSettled();
	expect(readDraftRecord("p", "n")).toBeUndefined();

	// Act
	useDraftUndo
		.getState()
		.undoable("p", "n", () => updateDraft("p", "n", "v7", (draft) => draft));
	await draftsSettled();

	// Assert
	expect(renderHook(() => useCanUndo("p", "n")).result.current).toBe(true);
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();
	expect(readDraftRecord("p", "n")?.entries).toEqual(edited.entries);
});

test("an Undo back to an emptied draft keeps the Undo of the edit that emptied it", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
	});
	await loadDraft("p", "n");
	useDraftUndo
		.getState()
		.undoable(
			"p",
			"n",
			() => updateDraft("p", "n", "v7", (draft) => ({ ...draft, entries: [] })),
			true,
		);
	await draftsSettled();
	useDraftUndo
		.getState()
		.undoable("p", "n", () =>
			updateDraft("p", "n", "v7", (draft) =>
				editField(draft, G1, "p_nom", 30, undefined),
			),
		);
	await draftsSettled();

	// Act
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();

	// Assert
	expect(readDraftRecord("p", "n")).toBeUndefined();
	expect(renderHook(() => useCanUndo("p", "n")).result.current).toBe(true);
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();
	expect(readDraftRecord("p", "n")?.entries).toEqual(edited.entries);
});

test("a save's cleanup takes nothing back from a draft another tab began after discarding the one it sent", async () => {
	// Arrange
	updateConstraints("p", "n", "v7", (part) =>
		editField(
			part,
			{ type: "custom_constraints", name: "gas_cap" },
			"description",
			"Cap",
			{ component_type: "", name: "gas_cap", description: "" },
		),
	);
	await draftsSettled();
	const saved = readDraftRecord("p", "n");
	const life = draftLife("p", "n");
	if (saved === undefined) throw new Error("No draft");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		life: "another",
	});

	// Act
	await clearSaved("p", "n", saved, life);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
	expect(
		(
			storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as {
				constraints?: unknown;
			}
		).constraints,
	).toBeUndefined();
});

const P_MAX_PU_OF_G1 = {
	type: "generators",
	attribute: "p_max_pu",
	component: "g1",
};
const P_MAX_PU_OF_G2 = { ...P_MAX_PU_OF_G1, component: "g2" };

const withCells =
	(cells: Record<string, string>) =>
	(part: SeriesDraft, at: SeriesAddress): SeriesDraft => ({
		...part,
		changes: {
			...part.changes,
			[at.type]: { [at.attribute]: { [at.component]: cells } },
		},
	});

// What the store adds to a record it writes.
const WRITTEN = { stamp: expect.any(String), life: expect.any(String) };

const removing = (part: SeriesDraft, at: SeriesAddress) =>
	removeSeries(part, at, true);

test("a series edit is stored, and read back after a reload", async () => {
	// Arrange
	await loadDraft("p", "n");

	// Act
	updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, withCells({ "0": "0.5" }));
	await draftsSettled();
	forgetLoadedDrafts();
	await loadDraft("p", "n");

	// Assert
	expect(readDraftRecord("p", "n")).toEqual({
		baseVersion: "v7",
		entries: [],
		series: SERIES,
		...WRITTEN,
	});
});

test("Undo takes a series edit back", async () => {
	// Arrange
	await loadDraft("p", "n");
	useDraftUndo
		.getState()
		.undoable("p", "n", () =>
			updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, withCells({ "0": "0.5" })),
		);
	await draftsSettled();
	expect(readDraftRecord("p", "n")?.series).toEqual(SERIES);

	// Act
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();

	// Assert
	expect(readDraftRecord("p", "n")).toBeUndefined();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a series removal is stored as a marker in place of its edits, and read back after a reload", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
	});
	await loadDraft("p", "n");

	// Act
	updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, removing);
	await draftsSettled();
	forgetLoadedDrafts();
	await loadDraft("p", "n");

	// Assert
	const removed = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { g1: true } } },
		...WRITTEN,
	};
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toEqual(removed);
	expect(readDraftRecord("p", "n")).toEqual(removed);
});

test("removing a series the base does not hold drops its edits and leaves no marker", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: SERIES,
	});
	await loadDraft("p", "n");

	// Act
	updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, (part, at) =>
		removeSeries(part, at, false),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toEqual({
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		...WRITTEN,
	});
});

test("Undo of a series removal brings back the edits it replaced", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
	});
	await loadDraft("p", "n");
	useDraftUndo
		.getState()
		.undoable("p", "n", () =>
			updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, removing),
		);
	await draftsSettled();
	expect(readDraftRecord("p", "n")?.series).toEqual({});

	// Act
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();

	// Assert
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n");
	expect(stored).toMatchObject({ series: SERIES });
	expect(stored).not.toHaveProperty("seriesRemoved");
	expect(readDraftRecord("p", "n")).not.toHaveProperty("seriesRemoved");
});

const NEW_SOLAR = {
	op: "create" as const,
	type: "generators",
	name: "New solar",
	id: "solar-1",
	body: { bus: "b1" },
};
const P_MAX_PU_OF_NEW_SOLAR = {
	type: "generators",
	attribute: "p_max_pu",
	component: "New solar",
};

// This tab's stored draft holds NEW_SOLAR; another tab then writes `theirs` unannounced,
// so this tab's next write replays its edit over it.
async function replayedOver(
	theirs: object,
	address: SeriesAddress,
	edit: (part: SeriesDraft, at: SeriesAddress) => SeriesDraft,
	mine: object = {},
) {
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: {},
		...mine,
		stamp: "this tab",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		series: {},
		...theirs,
		stamp: "another tab",
	});
	const outcomes: string[] = [];
	updateSeries("p", "n", "v7", address, edit, (outcome) =>
		outcomes.push(outcome),
	);
	await draftsSettled();
	return {
		stored: storedInIndexedDb("conductor", DRAFT_STORE, "p/n"),
		outcomes,
	};
}

test("a series edit over another tab's unannounced write is refused, and keeps that write", async () => {
	// Act
	const { stored, outcomes } = await replayedOver(
		{ entries: [NEW_SOLAR, ...edited.entries] },
		P_MAX_PU_OF_NEW_SOLAR,
		withCells({ "0": "0.5" }),
	);

	// Assert
	expect(stored).toMatchObject({
		stamp: "another tab",
		entries: [NEW_SOLAR, ...edited.entries],
		series: {},
	});
	expect(outcomes).toEqual(["changed"]);
});

test("a series edit over another tab's rename of its created component is refused, and keeps that rename", async () => {
	// Act
	const { stored, outcomes } = await replayedOver(
		{ entries: [{ ...NEW_SOLAR, name: "Solar 2" }] },
		P_MAX_PU_OF_NEW_SOLAR,
		withCells({ "0": "0.5" }),
	);

	// Assert
	expect(stored).toMatchObject({
		stamp: "another tab",
		entries: [{ ...NEW_SOLAR, name: "Solar 2" }],
		series: {},
	});
	expect(outcomes).toEqual(["changed"]);
});

test("a series edit replayed over another tab's delete of its created component is dropped as a conflict", async () => {
	// Act
	const { stored, outcomes } = await replayedOver(
		{ entries: edited.entries },
		P_MAX_PU_OF_NEW_SOLAR,
		withCells({ "0": "0.5" }),
	);

	// Assert
	expect(stored).toMatchObject({ entries: edited.entries, series: {} });
	expect(outcomes).toEqual(["changed"]);
});

test("a series edit replayed over another tab's new create under its component's name is dropped as a conflict", async () => {
	// Act
	const { stored, outcomes } = await replayedOver(
		{ entries: [{ ...NEW_SOLAR, id: "solar-2", body: { bus: "b2" } }] },
		P_MAX_PU_OF_NEW_SOLAR,
		withCells({ "0": "0.5" }),
	);

	// Assert
	expect(stored).toMatchObject({ series: {} });
	expect(outcomes).toEqual(["changed"]);
});

test("a series edit replayed over another tab's Re-apply onto another version is dropped as a conflict", async () => {
	// Act
	const { stored, outcomes } = await replayedOver(
		{ baseVersion: "v8", entries: [NEW_SOLAR] },
		P_MAX_PU_OF_NEW_SOLAR,
		withCells({ "0": "0.5" }),
	);

	// Assert
	expect(stored).toMatchObject({ baseVersion: "v8", series: {} });
	expect(outcomes).toEqual(["changed"]);
});

test("a series edit replayed over another tab's Re-apply onto another time axis is dropped as a conflict", async () => {
	// Act
	const { stored, outcomes } = await replayedOver(
		{
			entries: [NEW_SOLAR],
			series: { generators: { p_max_pu: { g1: { "0": "0.2" } } } },
			seriesBaseAxis: { count: 2, first: "a", last: "b", digest: "x" },
		},
		P_MAX_PU_OF_NEW_SOLAR,
		withCells({ "0": "0.5" }),
		{
			series: { generators: { p_max_pu: { g1: { "0": "0.1" } } } },
			seriesBaseAxis: { count: 3, first: "a", last: "c", digest: "y" },
		},
	);

	// Assert
	expect(stored).toMatchObject({
		series: { generators: { p_max_pu: { g1: { "0": "0.2" } } } },
	});
	expect(outcomes).toEqual(["changed"]);
});

test("a created component's removal marker follows its rename and leaves with its create", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR, ...edited.entries],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "New solar": true } } },
	});
	await loadDraft("p", "n");
	const held = readDraft("p", "n");
	if (held === undefined) throw new Error("no draft");

	// Act
	writeDraft("p", "n", {
		...held,
		entries: [{ ...NEW_SOLAR, name: "Solar 2" }, ...edited.entries],
	});
	const renamed = readDraftRecord("p", "n")?.seriesRemoved;
	writeDraft("p", "n", { ...held, entries: edited.entries });
	await draftsSettled();

	// Assert
	expect(renamed).toEqual({ generators: { p_max_pu: { "Solar 2": true } } });
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toEqual({
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		...WRITTEN,
	});
});

test("a series edit prepared on another version than the draft's series rest on applies nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v8",
		entries: edited.entries,
		series: {},
	});
	await loadDraft("p", "n");
	const outcomes: string[] = [];

	// Act
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();

	// Assert
	expect(outcomes).toEqual(["changed"]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		baseVersion: "v8",
		series: {},
	});
	expect(readDraftRecord("p", "n")?.series).toEqual({});
});

test("a series write over a removal takes the removal's place", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { g1: true } } },
	});
	await loadDraft("p", "n");

	// Act
	updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, withCells({ "0": "0.5" }));
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toEqual({
		baseVersion: "v7",
		entries: [],
		series: SERIES,
		...WRITTEN,
	});
});

// Another tab writes `record` and says so; resolves once this tab has read it.
async function announced(record: object, stamp: string) {
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", { ...record, stamp });
	const witness = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => witness.close());
	const heard = new Promise((resolve) => {
		witness.onmessage = resolve;
	});
	tellThisTab();
	await heard;
	await draftsSettled();
}

test("a series edit the browser refused, then superseded by another tab's write, settles as a conflict", async () => {
	// Arrange
	const atV7 = { baseVersion: "v7", entries: edited.entries, series: {} };
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", { ...atV7, stamp: "a" });
	await loadDraft("p", "n");
	const allow = refuseIndexedDbWrites();
	const outcomes: string[] = [];
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();
	await announced({ ...atV7, baseVersion: "v8" }, "b");
	await announced(atV7, "c");

	// Act
	allow();
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G2, "p_nom", 6, undefined),
	);
	await draftsSettled();

	// Assert
	expect(outcomes).toEqual(["refused", "changed"]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		series: {},
	});
});

test("a series write that leaves no cell keeps the removal", async () => {
	// Arrange
	const removed = {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { g1: true } } },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", removed);
	await loadDraft("p", "n");

	// Act
	updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, withCells({}));
	await draftsSettled();

	// Assert
	expect(readDraftRecord("p", "n")).toMatchObject({
		seriesRemoved: removed.seriesRemoved,
	});
});

test("a series edit over another tab's unannounced write on another version settles as a conflict", async () => {
	// Arrange
	const atV7 = { baseVersion: "v7", entries: edited.entries, series: {} };
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", { ...atV7, stamp: "a" });
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...atV7,
		baseVersion: "v8",
		stamp: "b",
	});
	const outcomes: unknown[] = [];

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome, reason) => outcomes.push([outcome, reason]),
	);
	await draftsSettled();

	// Assert
	expect(outcomes).toEqual([["changed", undefined]]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		baseVersion: "v8",
		series: {},
	});
});

test("a scalar write over another tab's unannounced draft-only series is refused, and leaves that series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "a",
	});
	await loadDraft("p", "n");
	const theirs = { generators: { p_max_pu: { g1: new Float64Array([1, 2]) } } };
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: theirs,
		stamp: "b",
	});

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(
			editField(draft, G1, "p_max_pu", 0.5, undefined),
			G1,
			"p_nom",
			20,
			undefined,
		),
	);
	await draftsSettled();

	// Assert
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as {
		entries: { patch: object }[];
		values: { generators: { p_max_pu: { g1: Float64Array } } };
	};
	expect(stored.entries).toEqual([]);
	expect(Array.from(stored.values.generators.p_max_pu.g1)).toEqual([1, 2]);
});

test("a whole write replayed over another tab's draft-only series at one of its cells writes nothing, and settles changed", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "a",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: { generators: { p_max_pu: { g1: new Float64Array([1, 2]) } } },
		stamp: "b",
	});
	const outcomes: string[] = [];

	// Act
	updateDraft(
		"p",
		"n",
		"v7",
		(draft) =>
			editField(
				editField(draft, G1, "p_max_pu", 0.5, undefined),
				G1,
				"p_nom",
				20,
				undefined,
			),
		(outcome) => outcomes.push(outcome),
		{ whole: true },
	);
	await draftsSettled();

	// Assert
	expect(outcomes).toEqual(["changed"]);
	expect(
		(
			storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as {
				entries: unknown[];
			}
		).entries,
	).toEqual([]);
});

test("a series edit over another tab's unannounced draft that dropped its series' axis is refused", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: { generators: { p_max_pu: { g2: { "0": "0.1" } } } },
		seriesBaseAxis: { count: 2, first: "a", last: "b", digest: "x" },
		stamp: "a",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "b",
	});
	const outcomes: string[] = [];

	// Act
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();

	// Assert
	expect(outcomes).toEqual(["changed"]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "b",
		series: {},
	});
});

test("a field written on a created component over another tab's unannounced series there is refused, and leaves that series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: {},
		stamp: "a",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: { generators: { p_max_pu: { "New solar": { "0": "0.3" } } } },
		stamp: "b",
	});
	const created = { type: "generators", name: "New solar" };

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(
			editField(draft, created, "p_max_pu", 0.5, undefined),
			created,
			"p_nom",
			20,
			undefined,
		),
	);
	await draftsSettled();

	// Assert
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as {
		entries: { body: object }[];
		series: object;
	};
	expect(stored.entries.map((entry) => entry.body)).toEqual([{ bus: "b1" }]);
	expect(stored.series).toEqual({
		generators: { p_max_pu: { "New solar": { "0": "0.3" } } },
	});
});

test("a scalar write the replay leaves nothing of settles as a conflict", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "a",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: { generators: { p_max_pu: { g2: { "0": "0.3" } } } },
		stamp: "b",
	});
	const outcomes: string[] = [];

	// Act
	updateDraft(
		"p",
		"n",
		"v7",
		(draft) => editField(draft, G2, "p_max_pu", 0.5, undefined),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();

	// Assert
	expect(outcomes).toEqual(["changed"]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("a move over another tab's draft written since this tab's read refuses this tab's unstored series edit, and moves that draft as stored", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	const atV7 = { baseVersion: "v7", entries: edited.entries, series: {} };
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", { ...atV7, stamp: "a" });
	await loadDraft("p", "n");
	const allow = refuseIndexedDbWrites();
	const outcomes: string[] = [];
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();
	allow();
	const theirs = editField(edited, G2, "p_nom", 6, undefined);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...atV7,
		entries: theirs.entries,
		stamp: "b",
	});

	// Act
	const moved = await moveDraft("p", "n", "n2");

	// Assert
	expect(moved).toBe("moved");
	expect(outcomes).toEqual(["refused", "changed"]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n2")).toMatchObject({
		baseVersion: "v7",
		entries: theirs.entries,
		series: {},
	});
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed this draft, so your change was not stored.",
		}),
	);
});

test("a move whose own read is the first to succeed refuses this tab's unstored edit over another tab's draft", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	const outcomes: string[] = [];
	updateDraft(
		"p",
		"n",
		"v7",
		(draft) => editField(draft, G3, "p_nom", 9, undefined),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...edited,
		series: {},
		stamp: "another tab",
	});
	const before = indexedDbReads();

	// Act
	const moving = moveDraft("p", "n", "n2");
	// A timer at a time: the loads read one after the other, and the move's own read
	// follows the second one's failure.
	for (let turns = 0; indexedDbReads() < before + 2; turns += 1) {
		if (turns === 100) throw new Error("The move's loads did not read");
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	stopReads();
	const moved = await moving;

	// Assert
	expect(moved).toBe("moved");
	expect(outcomes).toEqual(["refused", "changed"]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n2")).toMatchObject({
		entries: edited.entries,
	});
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed this draft, so your change was not stored.",
		}),
	);
});

test("a series edit with no axis, made after one on axis A while no read succeeds, applies nothing over the draft a later load finds on axis B", async () => {
	// Arrange
	const axisA = { count: 2, first: "a", last: "b", digest: "x" };
	const axisB = { count: 3, first: "a", last: "c", digest: "y" };
	const theirs = { generators: { p_max_pu: { g1: { "0": "0.2" } } } };
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: theirs,
		seriesBaseAxis: axisB,
		stamp: "stored",
	});
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G2,
		(part, at) => ({
			...withCells({ "0": "0.5" })(part, at),
			baseAxis: part.baseAxis ?? axisA,
		}),
		undefined,
		{ axis: axisA },
	);
	updateSeries("p", "n", "v7", P_MAX_PU_OF_G1, withCells({ "1": "0.9" }));
	await draftsSettled();
	stopReads();
	await loadDraft("p", "n");

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G3, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		series: theirs,
		seriesBaseAxis: axisB,
	});
});

test("a field reverted with the whole of its update, replayed over another tab's series there, keeps its prior value", async () => {
	// Arrange
	const update = {
		op: "update" as const,
		type: "generators",
		name: "g1",
		patch: { p_max_pu: 0.5 },
		before: { p_max_pu: 0.2 },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [update],
		series: {},
		stamp: "a",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [update],
		series: {},
		values: { generators: { p_max_pu: { g1: new Float64Array([1, 2]) } } },
		stamp: "b",
	});

	// Act
	updateDraft("p", "n", "v7", (draft) => revertField(draft, G1, "p_max_pu"));
	await draftsSettled();

	// Assert
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as {
		entries: object[];
	};
	expect(stored.entries).toEqual([update]);
});

test("a field cleared on a created component over another tab's unannounced series there is refused, and keeps its prior value", async () => {
	// Arrange
	const solar = { ...NEW_SOLAR, body: { bus: "b1", p_max_pu: 0.7 } };
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [solar],
		series: {},
		stamp: "a",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [solar],
		series: { generators: { p_max_pu: { "New solar": { "0": "0.3" } } } },
		stamp: "b",
	});
	const created = { type: "generators", name: "New solar" };

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(
			editField(draft, created, "p_max_pu", null, undefined),
			created,
			"p_nom",
			20,
			undefined,
		),
	);
	await draftsSettled();

	// Assert
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as {
		entries: { body: object }[];
	};
	expect(stored.entries.map((entry) => entry.body)).toEqual([
		{ bus: "b1", p_max_pu: 0.7 },
	]);
});

test("a move whose replay empties the draft settles a skipped series edit as a conflict", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: {},
		stamp: "a",
	});
	await loadDraft("p", "n");
	const allow = refuseIndexedDbWrites();
	const outcomes: string[] = [];
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_NEW_SOLAR,
		withCells({ "0": "0.5" }),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();
	allow();
	deleteInIndexedDb("conductor", DRAFT_STORE, "p/n");

	// Act
	const moved = await moveDraft("p", "n", "n2");

	// Assert
	expect(moved).toBe("none");
	expect(outcomes).toEqual(["refused", "changed"]);
});

// Writes `cells` into each address, merging with what the series holds.
const cellsAt =
	(cells: Record<string, string>) =>
	(part: SeriesDraft, ats: readonly SeriesAddress[]): SeriesDraft => {
		const changes = structuredClone(part.changes);
		for (const { type, attribute, component } of ats) {
			const attributes = changes[type] ?? {};
			changes[type] = attributes;
			const components = attributes[attribute] ?? {};
			attributes[attribute] = components;
			components[component] = { ...components[component], ...cells };
		}
		return { ...part, changes };
	};

async function replayedOverAt(
	theirs: object,
	addresses: readonly SeriesAddress[],
) {
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: {},
		stamp: "this tab",
	});
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		series: {},
		...theirs,
		stamp: "another tab",
	});
	const outcomes: string[] = [];
	updateSeriesAt(
		"p",
		"n",
		"v7",
		addresses,
		cellsAt({ "0": "0.5" }),
		(outcome) => outcomes.push(outcome),
	);
	await draftsSettled();
	return {
		stored: storedInIndexedDb("conductor", DRAFT_STORE, "p/n"),
		outcomes,
	};
}

test("a write to two series over another tab's unannounced rename of one's created component is refused, whichever comes first", async () => {
	for (const addresses of [
		[P_MAX_PU_OF_G1, P_MAX_PU_OF_NEW_SOLAR],
		[P_MAX_PU_OF_NEW_SOLAR, P_MAX_PU_OF_G1],
	]) {
		// Act
		const { stored, outcomes } = await replayedOverAt(
			{ entries: [{ ...NEW_SOLAR, name: "Solar 2" }] },
			addresses,
		);

		// Assert
		expect(stored).toMatchObject({ stamp: "another tab", series: {} });
		expect(outcomes).toEqual(["changed"]);
		forgetLoadedDrafts();
	}
});

test("a write to two series replayed over the delete of one's created component writes neither", async () => {
	// Act
	const { stored, outcomes } = await replayedOverAt(
		{ entries: edited.entries },
		[P_MAX_PU_OF_G1, P_MAX_PU_OF_NEW_SOLAR],
	);

	// Assert
	expect(stored).toMatchObject({ entries: edited.entries });
	expect((stored as { series: unknown }).series).toEqual({});
	expect(outcomes).toEqual(["changed"]);
});

const withoutCell =
	(index: string) =>
	(part: SeriesDraft, ats: readonly SeriesAddress[]): SeriesDraft => {
		if (
			ats.every(
				({ type, attribute, component }) =>
					part.changes[type]?.[attribute]?.[component]?.[index] === undefined,
			)
		)
			return part;
		const changes = structuredClone(part.changes);
		for (const { type, attribute, component } of ats)
			delete changes[type]?.[attribute]?.[component]?.[index];
		return { ...part, changes };
	};

test("a write bound to a create finds its series under the create's new name, before deciding it changes nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [{ ...NEW_SOLAR, name: "Solar 2" }],
		series: {
			generators: { p_max_pu: { "Solar 2": { "0": "0.5", "1": "0.6" } } },
		},
	});
	await loadDraft("p", "n");
	const outcomes: string[] = [];

	// Act
	updateSeriesAt(
		"p",
		"n",
		"v7",
		[P_MAX_PU_OF_NEW_SOLAR],
		withoutCell("0"),
		(outcome) => outcomes.push(outcome),
		{ createIds: ["solar-1"] },
	);
	await draftsSettled();

	// Assert
	expect(
		(storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as { series: unknown })
			.series,
	).toEqual({ generators: { p_max_pu: { "Solar 2": { "1": "0.6" } } } });
	expect(outcomes).toEqual(["stored"]);
});

test("a write bound to a create the draft no longer holds settles as changed", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: {},
	});
	await loadDraft("p", "n");
	const outcomes: string[] = [];

	// Act
	updateSeriesAt(
		"p",
		"n",
		"v7",
		[P_MAX_PU_OF_NEW_SOLAR],
		withoutCell("0"),
		(outcome) => outcomes.push(outcome),
		{ createIds: ["gone"] },
	);
	await draftsSettled();

	// Assert
	expect(outcomes).toEqual(["changed"]);
});

test.each([
	["version", { baseVersion: "v6", entries: [NEW_SOLAR] }],
	["gone", { entries: [] }],
])("a refused write to series says why: %s", async (reason, theirs) => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [NEW_SOLAR],
		series: {},
		stamp: "this tab",
	});
	await loadDraft("p", "n");
	await announced({ baseVersion: "v7", series: {}, ...theirs }, "another tab");
	const reasons: unknown[] = [];

	// Act
	updateSeriesAt(
		"p",
		"n",
		"v7",
		[P_MAX_PU_OF_NEW_SOLAR],
		cellsAt({ "0": "0.5" }),
		(outcome, why) => reasons.push([outcome, why]),
		{ createIds: [NEW_SOLAR.id] },
	);
	await draftsSettled();

	// Assert
	expect(reasons).toEqual([["changed", reason]]);
});

test("a write bound to no create refuses a draft that has since made one under its name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "this tab",
	});
	await loadDraft("p", "n");
	await announced(
		{
			baseVersion: "v7",
			entries: [NEW_SOLAR],
			series: {},
		},
		"another tab",
	);
	const reasons: unknown[] = [];

	// Act
	updateSeriesAt(
		"p",
		"n",
		"v7",
		[P_MAX_PU_OF_NEW_SOLAR],
		cellsAt({ "0": "0.5" }),
		(outcome, why) => reasons.push([outcome, why]),
		{ createIds: [null] },
	);
	await draftsSettled();

	// Assert
	expect(reasons).toEqual([["changed", "gone"]]);
	expect(
		(storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as { series: unknown })
			.series,
	).toEqual({});
});

test("a series edit that reports its own refusal raises no generic warning", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	await loadDraft("p", "n");
	refuseIndexedDbWrites();

	// Act
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		undefined,
		{ reports: true },
	);
	await draftsSettled();

	// Assert
	expect(warnings(add)).toEqual([]);
});

test("a series edit made on one axis, replayed over a draft recorded on another, applies nothing and settles changed for that axis", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
		seriesBaseVersion: "v7",
		seriesBaseAxis: { count: 2, first: "a", last: "b" },
	});
	await loadDraft("p", "n");
	const settled: [string, string | undefined][] = [];

	// Act
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "1": "0.7" }),
		(outcome, reason) => settled.push([outcome, reason]),
		{ axis: { count: 3, first: "x", last: "z", digest: "d" } },
	);
	await draftsSettled();

	// Assert
	expect(settled).toEqual([["changed", "axis"]]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		series: SERIES,
	});
});

test("a series edit bound to no create applies nothing once the draft creates a component of that name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "generators", name: "g1", id: "r", body: {} },
		],
		series: {},
	});
	await loadDraft("p", "n");
	const settled: [string, string | undefined][] = [];

	// Act
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome, reason) => settled.push([outcome, reason]),
		{ createId: null },
	);
	await draftsSettled();

	// Assert
	expect(settled).toEqual([["changed", "gone"]]);
});

test("a series edit bound to no create applies to a saved component the draft does not create", async () => {
	// Arrange
	await loadDraft("p", "n");
	const settled: string[] = [];

	// Act
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome) => settled.push(outcome),
		{ createId: null },
	);
	await draftsSettled();

	// Assert
	expect(settled).toEqual(["stored"]);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		series: SERIES,
	});
});

test("a series edit begun where the draft creates no such component applies nothing once another tab creates one of that name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "this tab",
	});
	await loadDraft("p", "n");
	await announced(
		{
			baseVersion: "v7",
			entries: [
				{ op: "create", type: "generators", name: "g1", id: "r", body: {} },
			],
			series: {},
		},
		"another tab",
	);
	const settled: [string, string | undefined][] = [];

	// Act
	updateSeries(
		"p",
		"n",
		"v7",
		P_MAX_PU_OF_G1,
		withCells({ "0": "0.5" }),
		(outcome, reason) => settled.push([outcome, reason]),
		{ createId: null },
	);
	await draftsSettled();

	// Assert
	expect(settled).toEqual([["changed", "gone"]]);
	expect(
		(storedInIndexedDb("conductor", DRAFT_STORE, "p/n") as { series: unknown })
			.series,
	).toEqual({});
});

test("an edit the browser refused leaves the draft once another tab's announced write replaces what it was made on, and says so", async () => {
	// Arrange
	await loadDraft("p", "n");
	const allow = refuseIndexedDbWrites();
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, G1, "p_nom", 20, undefined),
	);
	await draftsSettled();
	allow();
	const add = vi.spyOn(toast, "add");
	const theirs = editField(emptyDraft("v7"), G2, "p_nom", 6, undefined);

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...theirs,
		series: {},
		stamp: "another tab",
	});
	tellThisTab();

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(theirs));
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed this draft, so your change was not stored.",
		}),
	);
});

test("a Discard still waiting for the lock to answer is refused when the store resets", async () => {
	// Arrange
	setDraftAccess("p", "n", "pending");
	const discarding = discardDraft("p", "n", draftRevision("p", "n"));

	// Act
	forgetLoadedDrafts();

	// Assert
	expect(await discarding).toBe("refused");
	await draftsSettled();
});

test("a read begun as this tab takes a draft's lock is not kept once the store resets", async () => {
	// Arrange
	await loadDraft("p", "n");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...edited,
		series: {},
		stamp: "another tab",
	});
	const reads = indexedDbReads();
	const releaseRead = holdIndexedDbReads();
	onTestFinished(releaseRead);
	const taking = takeDraftWrites("p", "n", () => true, Date.now());
	await waitFor(() => expect(indexedDbReads()).toBeGreaterThan(reads));

	// Act
	forgetLoadedDrafts();
	releaseRead();
	await taking;
	await draftsSettled();

	// Assert
	expect(readDraftRecord("p", "n")).toBeUndefined();
});

test("updateConstraints tells `committed` straight after the run its write stores, over a record another tab stored", async () => {
	// Arrange
	const theirs = [
		{
			op: "update",
			type: "custom_constraints",
			name: "wind_share",
			patch: { description: "Theirs" },
			before: { description: "" },
		},
	];
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		constraints: theirs,
		series: {},
		stamp: "another-tab",
	});
	await loadDraft("p", "n");
	const runs: unknown[] = [];
	let committed: unknown;

	// Act
	updateConstraints(
		"p",
		"n",
		"v7",
		(part) => {
			runs.push(part.entries);
			return editField(
				part,
				{ type: "custom_constraints", name: "gas_cap" },
				"description",
				"Cap",
				{ component_type: "", name: "gas_cap", description: "" },
			);
		},
		undefined,
		() => {
			committed = runs.at(-1);
		},
	);
	await draftsSettled();

	// Assert
	expect(committed).toEqual(theirs);
});
