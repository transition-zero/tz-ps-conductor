import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { editField, emptyDraft } from "@/features/drafts/draft";
import {
	announceSaved,
	claimDraft,
	holdHandover,
	subscribeSaved,
	takeOverDraft,
} from "@/features/drafts/draft-lock";
import {
	DRAFT_STORE,
	discardDraft,
	draftAccess,
	draftRevision,
	draftsSettled,
	loadDraft,
	readDraft,
	updateDraft,
	type WriteOutcome,
	writeDraft,
} from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useCanUndo, useDraftUndo } from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import "@/i18n";
import {
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	anotherTab,
	holdStolenNotices,
	withoutWebLocks,
} from "@/test/web-locks";
import { toast } from "@/ui/toast";

const LOCK = "conductor.draft/p/n";
const G1 = { type: "generators", name: "g1" };
const G2 = { type: "generators", name: "g2" };
const edited = editField(emptyDraft("v7"), G1, "p_nom", 20, undefined);

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const edit = (name: string, value: number) =>
	new Promise<WriteOutcome>((resolve) => {
		updateDraft(
			"p",
			"n",
			"v7",
			(draft) =>
				editField(
					draft,
					{ type: "generators", name },
					"p_nom",
					value,
					undefined,
				),
			resolve,
		);
	});

// Another tab that holds the network's lock until its returned release.
function writerElsewhere() {
	const tab = anotherTab();
	let release = () => {};
	const held = tab.locks
		.request(
			LOCK,
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		)
		.catch((error: unknown) => error);
	return { tab, held, release: () => release() };
}

// The other side of the handover channel, as another tab's build posts and hears it.
function channelElsewhere() {
	const heard: unknown[] = [];
	const channel = new BroadcastChannel("conductor.drafts");
	channel.onmessage = (event) => heard.push(event.data);
	return {
		heard,
		post: (message: unknown) => channel.postMessage(message),
		close: () => channel.close(),
	};
}

async function claimed(role: "writer" | "reader") {
	await loadDraft("p", "n");
	const unclaim = claimDraft("p", "n");
	await waitFor(() => expect(draftAccess("p", "n")).toBe(role));
	return unclaim;
}

const lockHolders = async () =>
	((await navigator.locks.query()).held ?? []).filter(
		(each) => each.name === LOCK,
	);

test("the first tab on a network is its writer", async () => {
	// Arrange
	await claimed("writer");

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("a write without the lock is refused and stores nothing", async () => {
	// Arrange
	writerElsewhere();
	await claimed("reader");

	// Act
	const outcome = await edit("g1", 20);
	const discarded = await discardDraft("p", "n", draftRevision("p", "n"));
	await draftsSettled();

	// Assert
	expect(outcome).toBe("refused");
	expect(discarded).toBe("refused");
	expect(readDraft("p", "n")).toBeUndefined();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a reader shows the writer's edits", async () => {
	// Arrange
	writerElsewhere();
	await claimed("reader");
	const other = channelElsewhere();

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...edited,
		series: {},
		stamp: "theirs",
	});
	other.post("p/n");

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));
	other.close();
});

test("the old writer's late write after a steal is refused by the stamp", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	const release = holdStolenNotices();
	const thief = anotherTab();
	await thief.locks.request(LOCK, { steal: true }, () => {
		storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
			...edited,
			series: {},
			stamp: "taken",
		});
	});

	// Act
	const outcome = await edit("g2", 6);

	// Assert
	expect(outcome).toBe("changed");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "taken",
		entries: edited.entries,
	});
	expect(readDraft("p", "n")).toEqual(edited);
	release();
});

test("a stolen writer becomes a reader with a notice", async () => {
	// Arrange
	await claimed("writer");
	const add = vi.spyOn(toast, "add");

	// Act
	void anotherTab().locks.request(
		LOCK,
		{ steal: true },
		() => new Promise(() => {}),
	);

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({ title: "Editing moved to another tab." }),
	);
	expect(await edit("g1", 20)).toBe("refused");
});

test("the new writer starts with an empty Undo", async () => {
	// Arrange
	await claimed("writer");
	useDraftUndo
		.getState()
		.undoable("p", "n", () =>
			writeDraft(
				"p",
				"n",
				editField(emptyDraft("v7"), G2, "p_nom", 6, undefined),
			),
		);
	await draftsSettled();
	const canUndo = renderHook(() => useCanUndo("p", "n"));
	expect(canUndo.result.current).toBe(true);
	const thief = anotherTab();
	let handBack = () => {};
	void thief.locks.request(
		LOCK,
		{ steal: true },
		() =>
			new Promise<void>((resolve) => {
				handBack = resolve;
			}),
	);
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));

	// Act
	handBack();
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));

	// Assert
	expect(canUndo.result.current).toBe(false);
});

test("taking over fences the stored draft against the old writer", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...edited,
		series: {},
		stamp: "theirs",
	});
	const writer = writerElsewhere();
	await claimed("reader");

	// Act
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(60_000);
	vi.useRealTimers();
	await taking;

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	await expect(writer.held).resolves.toMatchObject({ name: "AbortError" });
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n");
	expect(stored).toMatchObject({ entries: edited.entries });
	expect(stored).not.toMatchObject({ stamp: "theirs" });
	expect(await edit("g2", 6)).toBe("stored");
});

test("taking over asks the writer to let go, and takes the lock once it has", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const other = channelElsewhere();

	// Act
	const taking = takeOverDraft("p", "n");
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "release", key: "p/n" }),
		),
	);
	const asked = other.heard.find(
		(message): message is { from: string } =>
			(message as { kind?: string }).kind === "release",
	);
	other.post({ kind: "releasing", key: "p/n", to: asked?.from });
	other.post({ kind: "released", key: "p/n", to: asked?.from });
	await taking;

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	await expect(writer.held).resolves.toMatchObject({ name: "AbortError" });
	expect((await lockHolders()).map((each) => each.clientId)).not.toContain(
		writer.tab.id,
	);
	other.close();
});

test("taking over steals from a writer that does not answer", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");

	// Act
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(5_000);
	vi.useRealTimers();
	await taking;

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	await expect(writer.held).resolves.toMatchObject({ name: "AbortError" });
});

test("the writer lets go once its edits settle, then becomes a reader", async () => {
	// Arrange
	await claimed("writer");
	const other = channelElsewhere();
	const releaseWrites = holdIndexedDbWrites();
	const writing = edit("g1", 20);
	useDiscardDraft.getState().open({ project: "p", name: "n" });
	useSaveVersion.getState().open({ project: "p", name: "n" }, false);

	// Act
	other.post({ kind: "release", key: "p/n", from: "thief" });
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/n",
			to: "thief",
		}),
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	const early = other.heard.some(
		(message) => (message as { kind?: string }).kind === "released",
	);
	releaseWrites();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			to: "thief",
		}),
	);
	expect(early).toBe(false);
	expect(await writing).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
	expect(draftAccess("p", "n")).toBe("reader");
	expect(useDiscardDraft.getState().network).toBeNull();
	expect(useSaveVersion.getState().network).toBeNull();
	other.close();
});

test("the writer lets go only once a held operation, such as a save, settles", async () => {
	// Arrange
	await claimed("writer");
	const other = channelElsewhere();
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		new Promise<void>((resolve) => {
			finish = resolve;
		}),
	);

	// Act
	other.post({ kind: "release", key: "p/n", from: "thief" });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing" }),
		),
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	const early = draftAccess("p", "n");
	finish();

	// Assert
	expect(early).toBe("writer");
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	other.close();
});

test("a writer leaving the network frees the lock once its edits settle", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	const releaseWrites = holdIndexedDbWrites();
	const writing = edit("g1", 20);

	// Act
	unclaim();
	await new Promise((resolve) => setTimeout(resolve, 20));
	const whileWriting = await lockHolders();
	releaseWrites();
	await writing;

	// Assert
	expect(whileWriting).toHaveLength(1);
	await waitFor(async () => expect(await lockHolders()).toHaveLength(0));
	expect(draftAccess("p", "n")).toBeUndefined();
});

test("a reader becomes the writer once the writer's tab closes", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");

	// Act
	writer.tab.close();

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
});

test("without Web Locks every tab writes, and a write over another tab's is refused", async () => {
	// Arrange
	const restore = withoutWebLocks();
	await claimed("writer");
	await edit("g1", 20);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...editField(edited, G2, "p_nom", 9, undefined),
		series: {},
		stamp: "another tab",
	});
	const add = vi.spyOn(toast, "add");

	// Act
	const outcome = await edit("g1", 30);
	restore();

	// Assert
	expect(outcome).toBe("changed");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
	});
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed this draft, so your change was not stored.",
		}),
	);
	await waitFor(() =>
		expect(readDraft("p", "n")?.entries).toContainEqual(
			expect.objectContaining({ name: "g2" }),
		),
	);
});

test("a save is announced to the network's other tabs", async () => {
	// Arrange
	const other = channelElsewhere();
	const heard = vi.fn();
	const unsubscribe = subscribeSaved("p", "n", heard);

	// Act
	announceSaved("p", "n");
	other.post({ kind: "saved", key: "p/n" });

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({ kind: "saved", key: "p/n" }),
	);
	await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
	unsubscribe();
	other.close();
});
