import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { editField, emptyDraft } from "@/features/drafts/draft";
import {
	announceRenamed,
	announceSaved,
	claimDraft,
	handoverRefusal,
	holdHandover,
	holdNetwork,
	holdProject,
	reserveDraft,
	subscribeSaved,
	takeOverDraft,
	writeRefusal,
} from "@/features/drafts/draft-lock";
import {
	moveDraftOnRename,
	moveProjectDraftsOnRename,
} from "@/features/drafts/move-on-rename";
import type { DraftRecord } from "@/features/drafts/record";
import {
	DRAFT_STORE,
	discardDraft,
	draftAccess,
	draftRevision,
	draftsSettled,
	forgetLoadedDrafts,
	holdUnload,
	loadDraft,
	moveDraft,
	readDraft,
	readDraftRecord,
	replaceDraft,
	subscribeDrafts,
	updateDraft,
	type WriteOutcome,
	writeDraft,
} from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useCanUndo, useDraftUndo } from "@/features/drafts/use-draft-undo";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import "@/i18n";
import {
	abortIndexedDbCommits,
	failIndexedDbReads,
	heldIndexedDbRequests,
	holdIndexedDbReads,
	holdIndexedDbWrites,
	indexedDbKeys,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	anotherTab,
	holdLockRequests,
	holdStolenNotices,
	withoutWebLocks,
} from "@/test/web-locks";
import { toast } from "@/ui/toast";

const LOCK = "conductor.draft/p/n";
const FENCE = "writer/p/n/";
const fenceAs = (token: string) =>
	storeInIndexedDb("conductor", "meta", `${FENCE}${token}`, true);
const fences = () =>
	indexedDbKeys("conductor", "meta")
		.filter((key): key is string => String(key).startsWith(FENCE))
		.map((key) => key.slice(FENCE.length));
const latestFence = () =>
	fences()
		.sort((a, b) => Number(a.split(":")[0]) - Number(b.split(":")[0]))
		.at(-1);
// A token another tab wrote after this one's.
const LATER = `${Date.now() + 3_600_000}:another tab`;
const G1 = { type: "generators", name: "g1" };
const G2 = { type: "generators", name: "g2" };
const edited = editField(emptyDraft("v7"), G1, "p_nom", 20, undefined);

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const edit = (name: string, value: number, network = "n") =>
	new Promise<WriteOutcome>((resolve) => {
		updateDraft(
			"p",
			network,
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

// Another tab that waits for the lock, as a taker does once it has asked.
function takerWaiting() {
	void anotherTab().locks.request(LOCK, () => new Promise<void>(() => {}));
}

async function reserved(to = "m") {
	const reservation = await reserveDraft("p", "n", to);
	if (typeof reservation === "string") throw new Error(reservation);
	return reservation;
}

const NEW_LOCK = "conductor.draft/p/m";

const heldNow = async (name: string) =>
	((await navigator.locks.query()).held ?? []).some(
		(each) => each.name === name,
	);

function showTab(state: DocumentVisibilityState) {
	vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
	document.dispatchEvent(new Event("visibilitychange"));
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
	const oldToken = "1:the old writer";
	fenceAs(oldToken);
	const writer = writerElsewhere();
	await claimed("reader");

	// Act
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(6_000);
	vi.useRealTimers();
	await taking;

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	await expect(writer.held).resolves.toMatchObject({ name: "AbortError" });
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
		stamp: "theirs",
	});
	expect(latestFence()).not.toBe(oldToken);
	expect(await edit("g2", 6)).toBe("stored");
});

test("taking over asks the writer to let go, and takes the lock once it has let go", async () => {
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
		(message): message is { id: string } =>
			(message as { kind?: string }).kind === "release",
	);
	other.post({ kind: "releasing", key: "p/n", id: asked?.id });
	other.post({ kind: "released", key: "p/n", id: asked?.id });
	writer.release();
	await taking;

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	await expect(writer.held).resolves.toBeUndefined();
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
	await vi.advanceTimersByTimeAsync(6_000);
	vi.useRealTimers();
	await taking;

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	await expect(writer.held).resolves.toMatchObject({ name: "AbortError" });
});

test("the writer lets go once its edits settle, then becomes a reader", async () => {
	// Arrange
	await claimed("writer");
	takerWaiting();
	const other = channelElsewhere();
	const releaseWrites = holdIndexedDbWrites();
	const writing = edit("g1", 20);
	useDiscardDraft.getState().open({ project: "p", name: "n" });
	useSaveVersion.getState().open({ project: "p", name: "n" }, false);

	// Act
	other.post({ kind: "release", key: "p/n", id: "thief" });
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/n",
			id: "thief",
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
			id: "thief",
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
	takerWaiting();
	const other = channelElsewhere();
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);

	// Act
	other.post({ kind: "release", key: "p/n", id: "thief" });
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

test("a reader hidden once the writer's tab reloads leaves the lock to the reloaded tab", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	showTab("hidden");
	writer.tab.close();

	// Act
	const reloaded = anotherTab();
	void reloaded.locks.request(LOCK, () => new Promise<void>(() => {}));

	// Assert
	await waitFor(async () =>
		expect((await lockHolders()).map(({ clientId }) => clientId)).toEqual([
			reloaded.id,
		]),
	);
	expect(draftAccess("p", "n")).toBe("reader");
});

test("a reader hidden when the writer's tab closes takes the lock once it is shown", async () => {
	// Arrange
	const writer = writerElsewhere();
	showTab("hidden");
	await claimed("reader");
	writer.tab.close();
	await new Promise((resolve) => setTimeout(resolve, 20));
	const hidden = draftAccess("p", "n");
	const holders = await lockHolders();

	// Act
	showTab("visible");

	// Assert
	expect(hidden).toBe("reader");
	expect(holders).toHaveLength(0);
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

test("the lock module loads, and every tab writes, where neither Web Locks nor randomUUID exists", async () => {
	// Arrange
	const restoreLocks = withoutWebLocks();
	Object.defineProperty(crypto, "randomUUID", {
		value: undefined,
		configurable: true,
	});
	onTestFinished(() => {
		delete (crypto as { randomUUID?: unknown }).randomUUID;
		restoreLocks();
	});
	vi.resetModules();

	// Act
	const lock = await import("@/features/drafts/draft-lock");
	const store = await import("@/features/drafts/store");
	onTestFinished(() => {
		lock.forgetDraftLocks();
		store.forgetLoadedDrafts();
	});
	lock.claimDraft("p", "n");

	// Assert
	await waitFor(() => expect(store.draftAccess("p", "n")).toBe("writer"));
});

test("an old writer's late first write over an empty draft is refused once another tab has taken over", async () => {
	// Arrange
	await claimed("writer");
	const release = holdStolenNotices();
	onTestFinished(release);
	await anotherTab().locks.request(LOCK, { steal: true }, () => {
		fenceAs(LATER);
	});

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a Take over whose fence the browser refuses leaves this tab a reader, with a notice, until it hears a release", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const add = vi.spyOn(toast, "add");
	const stop = abortIndexedDbCommits();
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(6_000);
	vi.useRealTimers();
	await taking;
	stop();
	await new Promise((resolve) => setTimeout(resolve, 20));
	const afterRefusal = {
		access: draftAccess("p", "n"),
		holders: await lockHolders(),
	};
	other.post({ kind: "released", key: "p/n", id: "elsewhere" });

	// Assert
	await expect(writer.held).resolves.toMatchObject({ name: "AbortError" });
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Could not take over editing. Try again.",
		}),
	);
	expect(afterRefusal).toEqual({ access: "reader", holders: [] });
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
});

test("a second Take over waits for the first to finish, then asks the new writer", async () => {
	// Arrange
	writerElsewhere();
	const taker = anotherTab();
	let finishTaking = () => {};
	void taker.locks.request(
		"conductor.draft-take/p/n",
		() =>
			new Promise<void>((resolve) => {
				finishTaking = resolve;
			}),
	);
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	void takeOverDraft("p", "n");
	await new Promise((resolve) => setTimeout(resolve, 50));
	const early = other.heard.some(
		(message) => (message as { kind?: string }).kind === "release",
	);
	finishTaking();

	// Assert
	expect(early).toBe(false);
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "release", key: "p/n" }),
		),
	);
});

test("a writer mid-save answers one Take over, and lets go to it once the save settles", async () => {
	// Arrange
	await claimed("writer");
	const other = channelElsewhere();
	onTestFinished(other.close);
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);

	// Act
	other.post({ kind: "release", key: "p/n", id: "first" });
	other.post({ kind: "release", key: "p/n", id: "second" });
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/n",
			id: "first",
		}),
	);
	finish();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "first",
		}),
	);
	expect(other.heard).not.toContainEqual(
		expect.objectContaining({ id: "second" }),
	);
});

test("no save starts while the writer is letting go", async () => {
	// Arrange
	await claimed("writer");
	takerWaiting();
	const other = channelElsewhere();
	onTestFinished(other.close);
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	other.post({ kind: "release", key: "p/n", id: "thief" });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing" }),
		),
	);
	const second = vi.fn(async () => "saved");

	// Act
	const started = await holdHandover("p", "n", second);
	finish();

	// Assert
	expect(second).not.toHaveBeenCalled();
	expect(started).toBeUndefined();
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
});

test("a writer leaving the network mid-save keeps the lock until the save settles", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);

	// Act
	unclaim();
	await new Promise((resolve) => setTimeout(resolve, 20));
	const whileSaving = await lockHolders();
	finish();

	// Assert
	expect(whileSaving).toHaveLength(1);
	await waitFor(async () => expect(await lockHolders()).toHaveLength(0));
});

test("without Web Locks, an edit made before this tab reads another tab's announced write is refused", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	await claimed("writer");
	await edit("g1", 20);
	const theirs = {
		...editField(edited, G2, "p_nom", 9, undefined),
		series: {},
		stamp: "another tab",
	};
	const releaseReads = holdIndexedDbReads();
	onTestFinished(releaseReads);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", theirs);
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post("p/n");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	const editing = edit("g1", 30);
	releaseReads();
	const outcome = await editing;

	// Assert
	expect(outcome).toBe("changed");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
	});
});

test("a rename takes the new name's lock before it moves the draft, and the claim that follows adopts it", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	await moveDraftOnRename("p", "n", "m", await reserved());
	const free = await anotherTab().locks.request(
		"conductor.draft/p/m",
		{ ifAvailable: true },
		(lock) => lock !== null,
	);
	claimDraft("p", "m");

	// Assert
	expect(free).toBe(false);
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "renamed",
			key: "p/n",
			to: "m",
		}),
	);
	expect(draftAccess("p", "m")).toBe("writer");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toMatchObject({
		entries: edited.entries,
	});
});

test("writes while the lock is asked for wait for the answer", async () => {
	// Arrange
	await loadDraft("p", "n");
	const release = holdLockRequests();
	onTestFinished(release);
	claimDraft("p", "n");
	let outcome: WriteOutcome | undefined;
	void edit("g1", 20).then((settled) => {
		outcome = settled;
	});
	await new Promise((resolve) => setTimeout(resolve, 20));
	const before = outcome;

	// Act
	release();

	// Assert
	expect(before).toBeUndefined();
	await waitFor(() => expect(outcome).toBe("stored"));
});

test("a tab back on the network while its lock is asked for leaves no second request queued", async () => {
	// Arrange
	await loadDraft("p", "n");
	const release = holdLockRequests();
	onTestFinished(release);
	const unclaim = claimDraft("p", "n");
	unclaim();
	onTestFinished(claimDraft("p", "n"));

	// Act
	release();

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
	const { pending = [] } = await navigator.locks.query();
	expect(pending.filter(({ name }) => name === LOCK)).toEqual([]);
});

test("a writer that turns reader drops the edits it had not stored, and says so", async () => {
	// Arrange
	await claimed("writer");
	const stop = abortIndexedDbCommits();
	await edit("g1", 20);
	stop();
	expect(readDraft("p", "n")).toEqual(edited);
	const add = vi.spyOn(toast, "add");

	// Act
	void anotherTab().locks.request(
		LOCK,
		{ steal: true },
		() => new Promise(() => {}),
	);

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	expect(readDraft("p", "n")).toBeUndefined();
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Editing moved to another tab.",
			description: "Edits this browser had not stored were not handed over.",
		}),
	);
});

test("leaving the network ends a Take over still waiting for an answer", async () => {
	// Arrange
	writerElsewhere();
	const unclaim = await claimed("reader");
	void takeOverDraft("p", "n");
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	unclaim();
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(
		await anotherTab().locks.request(
			"conductor.draft-take/p/n",
			{ ifAvailable: true },
			(lock) => lock !== null,
		),
	).toBe(true);
});

test("a reader of a renamed network asks no more for the old name's lock", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	writer.release();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(draftAccess("p", "n")).toBe("reader");
	expect(await lockHolders()).toEqual([]);
});

test("an edit waiting for the lock when the network is renamed is refused, and leaving the network settles", async () => {
	// Arrange
	await loadDraft("p", "n");
	const release = holdLockRequests();
	onTestFinished(release);
	const unclaim = claimDraft("p", "n");
	let outcome: WriteOutcome | undefined;
	void edit("g1", 20).then((settled) => {
		outcome = settled;
	});
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	release();
	unclaim();

	// Assert
	await waitFor(() => expect(outcome).toBe("refused"));
	await waitFor(() => expect(draftAccess("p", "n")).toBeUndefined());
});

test("a Re-apply queued behind held writes stores nothing once another tab steals the lock", async () => {
	// Arrange
	await claimed("writer");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const writing = edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	const replacing = replaceDraft(
		"p",
		"n",
		readDraftRecord("p", "n") as DraftRecord,
		undefined,
	);
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	void anotherTab().locks.request(LOCK, { steal: true }, () => {
		fenceAs(LATER);
		return new Promise(() => {});
	});
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	releaseWrites();

	// Assert
	expect(await writing).toBe("stored");
	expect(await replacing).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("a move queued behind held writes stores nothing once another tab steals the lock", async () => {
	// Arrange
	await claimed("writer");
	await loadDraft("p", "m");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const writing = edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	const moving = moveDraft("p", "n", "m");
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	void anotherTab().locks.request(LOCK, { steal: true }, () => {
		fenceAs(LATER);
		return new Promise(() => {});
	});
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	releaseWrites();

	// Assert
	expect(await writing).toBe("stored");
	expect(await moving).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toBeUndefined();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("an edit made while a granted lock's fence is stored waits for it, and is stored", async () => {
	// Arrange
	await loadDraft("p", "n");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	claimDraft("p", "n");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	const whileFencing = draftAccess("p", "n");

	// Act
	const editing = edit("g1", 20);
	releaseWrites();

	// Assert
	expect(whileFencing).toBe("pending");
	expect(await editing).toBe("stored");
});

// This tab is granted the lock at `now`, and its fence waits behind a held read while
// another tab steals the lock and stores `theirs`. It hears of the steal only later.
async function fenceAfterSteal(now: number, theirs: string) {
	await loadDraft("p", "n");
	const releaseNotices = holdStolenNotices();
	onTestFinished(releaseNotices);
	const releaseReads = holdIndexedDbReads();
	onTestFinished(releaseReads);
	void loadDraft("p", "m");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	claimDraft("p", "n");
	await new Promise((resolve) => setTimeout(resolve));
	await new Promise<void>((stolen) => {
		void anotherTab().locks.request(LOCK, { steal: true }, () => {
			fenceAs(theirs);
			stolen();
			return new Promise<void>(() => {});
		});
	});
	vi.spyOn(Date, "now").mockReturnValue(now + 10);
	releaseReads();
	await draftsSettled();
}

test("a grant whose fence starts after another tab has stolen and fenced leaves the new writer's token", async () => {
	// Arrange
	const now = Date.now();
	vi.spyOn(Date, "now").mockReturnValue(now);

	// Act
	await fenceAfterSteal(now, `${now + 5}:another tab`);

	// Assert
	expect(fences()).toEqual([`${now + 5}:another tab`]);
	await waitFor(() => expect(draftAccess("p", "n")).not.toBe("pending"));
	expect(draftAccess("p", "n")).not.toBe("writer");
});

test("a grant whose late fence finds a steal's token of the same time, ordered after its own, leaves that token", async () => {
	// Arrange
	const now = Date.now();
	vi.spyOn(Date, "now").mockReturnValue(now);

	// Act
	await fenceAfterSteal(now, `${now}:~another tab`);

	// Assert
	expect(fences()).toEqual([`${now}:~another tab`]);
	await waitFor(() => expect(draftAccess("p", "n")).not.toBe("pending"));
	expect(draftAccess("p", "n")).not.toBe("writer");
});

test("a reader starts no save, Re-apply or rename, and says why", async () => {
	// Arrange
	writerElsewhere();
	await claimed("reader");
	const add = vi.spyOn(toast, "add");
	const work = vi.fn(async () => "saved");

	// Act
	const started = await holdHandover("p", "n", work);

	// Assert
	expect(started).toBeUndefined();
	expect(work).not.toHaveBeenCalled();
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({ title: "Another tab is editing this draft." }),
	);
});

test("a rename while another tab holds the new name's lock takes no hold, and the draft stays at its old key", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	void anotherTab().locks.request(
		"conductor.draft/p/m",
		() => new Promise(() => {}),
	);

	// Act
	const reservation = await reserveDraft("p", "n", "m");

	// Assert
	expect(reservation).toBe("taken");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toBeUndefined();
});

test("a Take over whose writer changes asks the new writer instead of stealing", async () => {
	// Arrange
	const first = writerElsewhere();
	const next = anotherTab();
	const nextHeld = next.locks
		.request(LOCK, () => new Promise<void>(() => {}))
		.catch((error: unknown) => error);
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	void takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(100);

	// Act
	first.tab.close();
	await vi.advanceTimersByTimeAsync(6_000);
	vi.useRealTimers();

	// Assert
	await waitFor(() =>
		expect(
			other.heard.filter(
				(message) => (message as { kind?: string }).kind === "release",
			),
		).toHaveLength(2),
	);
	expect((await lockHolders()).map((each) => each.clientId)).toEqual([next.id]);
	void nextHeld;
});

test("a Take over ends once this tab is granted the lock", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(100);

	// Act
	writer.tab.close();

	// Assert
	await taking;
	vi.useRealTimers();
	expect(draftAccess("p", "n")).toBe("writer");
});

test("a taker takes the Take over lock from a tab that holds it too long", async () => {
	// Arrange
	writerElsewhere();
	void anotherTab()
		.locks.request(
			"conductor.draft-take/p/n",
			() => new Promise<void>(() => {}),
		)
		.catch(() => undefined);
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	void takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(206_000);
	vi.useRealTimers();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "release", key: "p/n" }),
		),
	);
});

test("a taker still waiting for the Take over lock drops its Take over once another tab's completes", async () => {
	// Arrange
	writerElsewhere();
	void anotherTab().locks.request(
		"conductor.draft-take/p/n",
		() => new Promise<void>(() => {}),
	);
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	const taking = takeOverDraft("p", "n");
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	other.post({ kind: "taken", key: "p/n" });

	// Assert
	await taking;
	expect(draftAccess("p", "n")).toBe("reader");
	expect(other.heard).not.toContainEqual(
		expect.objectContaining({ kind: "release" }),
	);
});

test("a write in flight when the lock is stolen, which the browser then refuses, leaves the draft", async () => {
	// Arrange
	await claimed("writer");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);
	void edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	void anotherTab().locks.request(
		LOCK,
		{ steal: true },
		() => new Promise(() => {}),
	);
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	releaseWrites();
	await draftsSettled();

	// Assert
	expect(readDraft("p", "n")).toBeUndefined();
});

const editOn = (network: string, value: number) =>
	new Promise<WriteOutcome>((resolve) => {
		updateDraft(
			"p",
			network,
			"v7",
			(draft) => editField(draft, G1, "p_nom", value, undefined),
			resolve,
		);
	});

test("networks whose names differ only after an @ keep each other's fences", async () => {
	// Arrange
	await loadDraft("p", "n@x");
	claimDraft("p", "n@x");
	await waitFor(() => expect(draftAccess("p", "n@x")).toBe("writer"));
	await claimed("writer");

	// Act
	const outcome = await editOn("n@x", 20);

	// Assert
	expect(outcome).toBe("stored");
});

test("a grant fences over a key a clock that went back left in the future", async () => {
	// Arrange
	fenceAs(LATER);

	// Act
	await claimed("writer");

	// Assert
	expect(await edit("g1", 20)).toBe("stored");
	expect(latestFence()).not.toBe(LATER);
});

test("the tab that holds the lock fences again over a late fence of the tab it took the lock from", async () => {
	// Arrange
	await claimed("writer");
	const ours = latestFence() as string;
	fenceAs(`${Number(ours.split(":")[0]) + 1}:the tab before`);
	await new Promise((resolve) => setTimeout(resolve, 5));

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
	expect(latestFence()).not.toMatch(/the tab before$/);
});

test("a fence of the same time as this tab's does not leave the writer refused", async () => {
	// Arrange
	const now = Date.now();
	vi.spyOn(Date, "now").mockReturnValue(now);
	await claimed("writer");
	fenceAs(`${now}:zzzzzzzzzzzz`);

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
});

test("a grant in the same millisecond as a released grant whose token sorts later becomes the writer", async () => {
	// Arrange
	const now = Date.now();
	vi.spyOn(Date, "now").mockReturnValue(now);
	fenceAs(`${now}:zzzzzzzzzzzz`);

	// Act
	await claimed("writer");

	// Assert
	expect(await edit("g1", 20)).toBe("stored");
	expect(latestFence()).not.toBe(`${now}:zzzzzzzzzzzz`);
});

test("a write after this tab leaves the network is refused, and its dialogs close", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	await edit("g1", 20);
	const from = readDraftRecord("p", "n") as DraftRecord;
	useReapplyDraft.getState().open({ project: "p", name: "n" });

	// Act
	unclaim();
	await waitFor(() => expect(draftAccess("p", "n")).toBeUndefined());
	const outcome = await replaceDraft("p", "n", from, undefined);

	// Assert
	expect(outcome).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
	expect(useReapplyDraft.getState().network).toBeNull();
});

test("leaving the network gives up a queued request at once", async () => {
	// Arrange
	writerElsewhere();
	const unclaim = await claimed("reader");

	// Act
	unclaim();

	// Assert
	const { pending = [] } = await navigator.locks.query();
	expect(pending.filter(({ name }) => name === LOCK)).toEqual([]);
});

test("a Take over ends without asking once another tab has become the writer while it waited", async () => {
	// Arrange
	const first = writerElsewhere();
	const taker = anotherTab();
	let finishTaking = () => {};
	void taker.locks.request(
		"conductor.draft-take/p/n",
		() =>
			new Promise<void>((resolve) => {
				finishTaking = resolve;
			}),
	);
	void taker.locks.request(LOCK, () => new Promise<void>(() => {}));
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	const taking = takeOverDraft("p", "n");
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	first.tab.close();
	await waitFor(async () =>
		expect((await lockHolders()).map((each) => each.clientId)).toEqual([
			taker.id,
		]),
	);
	finishTaking();
	await taking;

	// Assert
	expect(other.heard).not.toContainEqual(
		expect.objectContaining({ kind: "release" }),
	);
	expect(draftAccess("p", "n")).toBe("reader");
});

test("a reader passes a grant on only to the tab that asked for the lock", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	const asker = anotherTab();
	other.post({ kind: "release", key: "p/n", id: "asked", from: asker.id });
	await new Promise((resolve) => setTimeout(resolve, 20));
	void anotherTab().locks.request(LOCK, () => new Promise<void>(() => {}));

	// Act
	writer.release();

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
});

test("a reader that a refused fence parked takes the lock once the writer's tab is gone", async () => {
	// Arrange
	writerElsewhere();
	await claimed("reader");
	const stop = abortIndexedDbCommits();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(6_000);
	await taking;
	stop();
	const next = anotherTab();
	void next.locks.request(LOCK, () => new Promise<void>(() => {}));
	await vi.advanceTimersByTimeAsync(6_000);
	const parked = draftAccess("p", "n");

	// Act
	next.close();
	await vi.advanceTimersByTimeAsync(10_000);
	vi.useRealTimers();

	// Assert
	expect(parked).toBe("reader");
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
});

test("a writer that leaves the network says it let the lock go", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	unclaim();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "released", key: "p/n" }),
		),
	);
});

test("a save started while the lock is still asked for waits for the answer, then runs", async () => {
	// Arrange
	await loadDraft("p", "n");
	const release = holdLockRequests();
	onTestFinished(release);
	claimDraft("p", "n");
	const add = vi.spyOn(toast, "add");
	const work = vi.fn(async () => "saved");

	// Act
	const started = holdHandover("p", "n", work);
	await new Promise((resolve) => setTimeout(resolve, 20));
	const before = work.mock.calls.length;
	release();

	// Assert
	expect(await started).toBe("saved");
	expect(before).toBe(0);
	expect(add).not.toHaveBeenCalledWith(
		expect.objectContaining({ title: "Another tab is editing this draft." }),
	);
});

test("a reader that asks to take over while another tab takes over still passes the lock to that tab", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const taker = anotherTab();
	void taker.locks.request(LOCK, () => new Promise<void>(() => {}));
	void taker.locks.request(
		"conductor.draft-take/p/n",
		() => new Promise<void>(() => {}),
	);
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "theirs", from: taker.id });
	await new Promise((resolve) => setTimeout(resolve, 20));
	void takeOverDraft("p", "n");
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	writer.release();

	// Assert
	await waitFor(async () =>
		expect((await lockHolders()).map((each) => each.clientId)).toEqual([
			taker.id,
		]),
	);
	expect(draftAccess("p", "n")).toBe("reader");
});

test("without Web Locks, a write over another tab's write is refused with no claim of the draft", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	await loadDraft("p", "n");
	await edit("g1", 20);
	const theirs = {
		...editField(edited, G2, "p_nom", 9, undefined),
		series: {},
		stamp: "another tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", theirs);

	// Act
	const outcome = await edit("g1", 30);

	// Assert
	expect(outcome).toBe("changed");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
	});
});

test("a writer that comes back while it was leaving mid-save starts saves again, and still hands over", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	unclaim();

	// Act
	claimDraft("p", "n");
	const second = await holdHandover("p", "n", async () => "saved");
	finish();
	await draftsSettled();
	takerWaiting();
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "thief" });

	// Assert
	expect(second).toBe("saved");
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "thief",
		}),
	);
});

test("a claim that comes back as a reader drops the edits it had not stored, and says so", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	const stop = abortIndexedDbCommits();
	await edit("g1", 20);
	stop();
	unclaim();
	await waitFor(() => expect(draftAccess("p", "n")).toBeUndefined());
	writerElsewhere();
	const add = vi.spyOn(toast, "add");

	// Act
	claimDraft("p", "n");

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	expect(readDraft("p", "n")).toBeUndefined();
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			description: "Edits this browser had not stored were not handed over.",
		}),
	);
});

test("writes that find the same later token fence again once between them, and are stored", async () => {
	// Arrange
	await claimed("writer");
	const ours = latestFence() as string;
	fenceAs(`${Number(ours.split(":")[0]) + 1}:the tab before`);
	await new Promise((resolve) => setTimeout(resolve, 5));

	// Act
	const first = edit("g1", 20);
	await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve));
	const second = edit("g2", 6);

	// Assert
	expect(await first).toBe("stored");
	expect(await second).toBe("stored");
});

test("a tab whose fence the browser keeps refusing stops asking for a lock no other tab holds, and says it could not start editing", async () => {
	// Arrange
	writerElsewhere();
	await claimed("reader");
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);
	const add = vi.spyOn(toast, "add");
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(6_000);
	await taking;
	const request = vi.spyOn(navigator.locks, "request");

	// Act
	await vi.advanceTimersByTimeAsync(60_000);
	vi.useRealTimers();
	const outcome = await edit("g1", 20);

	// Assert
	expect(request.mock.calls.filter(([name]) => name === LOCK)).toHaveLength(0);
	expect(outcome).toBe("refused");
	expect(add).not.toHaveBeenCalledWith(
		expect.objectContaining({ title: "Another tab is editing this draft." }),
	);
});

test("a writer leaving mid-save answers a Take over with its request, and says it let go with it", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	unclaim();
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	other.post({ kind: "release", key: "p/n", id: "thief" });
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/n",
			id: "thief",
		}),
	);
	finish();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "thief",
		}),
	);
});

test("an edit made while a Re-apply is stored is stored after it", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const replacing = replaceDraft(
		"p",
		"n",
		readDraftRecord("p", "n") as DraftRecord,
		{ ...(readDraftRecord("p", "n") as DraftRecord) },
	);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	const editing = edit("g2", 6);
	releaseWrites();

	// Assert
	expect(await replacing).toBe("stored");
	expect(await editing).toBe("stored");
});

test("a reader that asked to take over first still passes the lock to the tab that holds the Take over lock", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const taker = anotherTab();
	void taker.locks.request(LOCK, () => new Promise<void>(() => {}));
	void taker.locks.request(
		"conductor.draft-take/p/n",
		() => new Promise<void>(() => {}),
	);
	void takeOverDraft("p", "n");
	await new Promise((resolve) => setTimeout(resolve, 20));
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "theirs", from: taker.id });
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	writer.release();

	// Assert
	await waitFor(async () =>
		expect((await lockHolders()).map((each) => each.clientId)).toEqual([
			taker.id,
		]),
	);
	expect(draftAccess("p", "n")).toBe("reader");
});

test("a writer that comes back after promising a Take over still lets go once its save settles", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	unclaim();
	takerWaiting();
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "a" });
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/n",
			id: "a",
		}),
	);

	// Act
	claimDraft("p", "n");
	finish();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "a",
		}),
	);
	expect(draftAccess("p", "n")).toBe("reader");
});

test("without Web Locks, an edit after a failed first read is refused over a draft another tab stored meanwhile", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	stopReads();
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...edited,
		series: {},
		stamp: "another tab",
	});

	// Act
	const outcome = await edit("g1", 30);

	// Assert
	expect(outcome).toBe("changed");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		stamp: "another tab",
		entries: edited.entries,
	});
	expect(readDraft("p", "n")).toEqual(edited);
});

test("without Web Locks, an edit after a failed first read and a failed write is not replayed over a draft another tab announced", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	stopReads();
	const stopCommits = abortIndexedDbCommits();
	const first = await edit("g1", 30);
	stopCommits();
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...edited,
		series: {},
		stamp: "another tab",
	});
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post("p/n");
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));

	// Act
	const outcome = await edit("g2", 5);

	// Assert
	expect(first).toBe("refused");
	expect(outcome).toBe("stored");
	expect(readDraft("p", "n")).toEqual(
		editField(edited, G2, "p_nom", 5, undefined),
	);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: editField(edited, G2, "p_nom", 5, undefined).entries,
	});
});

test("without Web Locks, an edit made while this tab's first write after a failed read is in flight is stored after it", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const stopReads = failIndexedDbReads();
	await loadDraft("p", "n");
	stopReads();
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const first = edit("g1", 30);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	const second = edit("g2", 5);

	// Act
	releaseWrites();

	// Assert
	expect(await first).toBe("stored");
	expect(await second).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: editField(
			editField(emptyDraft("v7"), G1, "p_nom", 30, undefined),
			G2,
			"p_nom",
			5,
			undefined,
		).entries,
	});
});

test("a Take over abandoned before the writer lets go leaves the writer as it was", async () => {
	// Arrange
	await claimed("writer");
	const other = channelElsewhere();
	onTestFinished(other.close);
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	const taker = takerElsewhere();
	other.post({ kind: "release", key: "p/n", id: "a", from: taker.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing", id: "a" }),
		),
	);
	const add = vi.spyOn(toast, "add");

	// Act
	other.post({ kind: "abandoned", key: "p/n", from: taker.id, ids: ["a"] });
	await new Promise((resolve) => setTimeout(resolve, 20));
	finish();
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	expect(other.heard).not.toContainEqual(
		expect.objectContaining({ kind: "released" }),
	);
	expect(add).not.toHaveBeenCalled();
});

test("a tab asked to let go while it still fences answers once it writes", async () => {
	// Arrange
	await loadDraft("p", "n");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	claimDraft("p", "n");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	takerWaiting();
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	other.post({ kind: "release", key: "p/n", id: "a" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	releaseWrites();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "a",
		}),
	);
	expect(draftAccess("p", "n")).toBe("reader");
});

test("a returning tab whose fence the browser refuses drops the edits it had not stored, and says so", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);
	await edit("g1", 20);
	unclaim();
	await waitFor(() => expect(draftAccess("p", "n")).toBeUndefined());
	const add = vi.spyOn(toast, "add");

	// Act
	claimDraft("p", "n");

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	expect(readDraft("p", "n")).toBeUndefined();
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "This tab could not start editing the draft.",
			description: "Edits this browser had not stored were not handed over.",
		}),
	);
});

test("a Re-apply that finds a later token fences again once, and is stored", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	const ours = latestFence() as string;
	fenceAs(`${Number(ours.split(":")[0]) + 1}:the tab before`);
	await new Promise((resolve) => setTimeout(resolve, 5));
	const from = readDraftRecord("p", "n") as DraftRecord;

	// Act
	const outcome = await replaceDraft("p", "n", from, undefined);

	// Assert
	expect(outcome).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a steal heard late shows one notice, though a write was refused before it", async () => {
	// Arrange
	await claimed("writer");
	const release = holdStolenNotices();
	onTestFinished(release);
	await new Promise<void>((stolen) => {
		void anotherTab().locks.request(LOCK, { steal: true }, () => {
			fenceAs(LATER);
			stolen();
			return new Promise<void>(() => {});
		});
	});
	const add = vi.spyOn(toast, "add");
	await edit("g1", 20);

	// Act
	release();
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));

	// Assert
	expect(add.mock.calls.map(([options]) => options?.title)).toEqual([
		"Editing moved to another tab.",
	]);
});

// A tab taking over: it holds the Take over lock, and waits for the draft's lock.
function takerElsewhere() {
	const tab = anotherTab();
	void tab.locks.request(
		"conductor.draft-take/p/n",
		() => new Promise<void>(() => {}),
	);
	void tab.locks.request(LOCK, () => new Promise<void>(() => {}));
	return tab;
}

function saving() {
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	return () => finish();
}

test("a Take over whose taker closed before the writer lets go leaves the writer as it was", async () => {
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
	const finish = saving();
	const taker = takerElsewhere();
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "b", from: taker.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing", id: "b" }),
		),
	);
	const add = vi.spyOn(toast, "add");

	// Act
	taker.close();
	finish();
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	expect(other.heard).not.toContainEqual(
		expect.objectContaining({ kind: "released" }),
	);
	expect(add).not.toHaveBeenCalled();
	expect(canUndo.result.current).toBe(true);
});

test("a Take over asked again after its taker gave up, before the save settles, is answered with an orderly release", async () => {
	// Arrange
	await claimed("writer");
	const finish = saving();
	const taker = takerElsewhere();
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "a", from: taker.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing", id: "a" }),
		),
	);
	other.post({ kind: "abandoned", key: "p/n", from: taker.id, ids: ["a"] });

	// Act
	other.post({ kind: "release", key: "p/n", id: "b", from: taker.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing", id: "b" }),
		),
	);
	finish();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "b",
		}),
	);
	await waitFor(async () =>
		expect((await lockHolders()).map((each) => each.clientId)).toEqual([
			taker.id,
		]),
	);
});

test("a Take over abandoned while the writer still fences is not answered once it writes", async () => {
	// Arrange
	await loadDraft("p", "n");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	claimDraft("p", "n");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	takerWaiting();
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "a" });
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	other.post({ kind: "abandoned", key: "p/n", ids: ["a"] });
	await new Promise((resolve) => setTimeout(resolve, 20));
	releaseWrites();
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(other.heard).toEqual([]);
	expect(draftAccess("p", "n")).toBe("writer");
});

test("a tab that fences again keeps the time it was granted the lock at", async () => {
	// Arrange
	await claimed("writer");
	const ours = latestFence() as string;
	const grantedAt = ours.split(":")[0];
	fenceAs(`${Number(grantedAt) + 1}:the tab before`);
	await new Promise((resolve) => setTimeout(resolve, 5));

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
	expect(latestFence()?.split(":")[0]).toBe(grantedAt);
});

test("an edit in a tab whose fence the browser refused adds no second notice", async () => {
	// Arrange
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);
	await loadDraft("p", "n");
	const add = vi.spyOn(toast, "add");
	claimDraft("p", "n");
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("refused");
	expect(add.mock.calls.map(([options]) => options?.title)).toEqual([
		"This tab could not start editing the draft.",
	]);
});

test("a save started while the writer hands over says another tab is taking over", async () => {
	// Arrange
	await claimed("writer");
	const finish = saving();
	onTestFinished(finish);
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "a" });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing" }),
		),
	);
	const add = vi.spyOn(toast, "add");

	// Act
	const started = await holdHandover("p", "n", async () => "saved");

	// Assert
	expect(started).toBeUndefined();
	expect(add.mock.calls.map(([options]) => options?.title)).toEqual([
		"Another tab is taking over editing.",
	]);
});

test("a lock request the browser rejects leaves the tab a reader that says it could not start editing, and asks again only on Take over", async () => {
	// Arrange
	await loadDraft("p", "n");
	const add = vi.spyOn(toast, "add");
	const request = vi
		.spyOn(navigator.locks, "request")
		.mockImplementation(
			() =>
				new Promise((_, reject) =>
					setTimeout(() => reject(new DOMException("Denied", "SecurityError"))),
				),
		);

	// Act
	claimDraft("p", "n");
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(request).toHaveBeenCalledTimes(1);
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "This tab could not start editing the draft.",
		}),
	);
});

test("a Take over the browser rejects every lock request of ends, and can be asked again", async () => {
	// Arrange
	await loadDraft("p", "n");
	const request = vi
		.spyOn(navigator.locks, "request")
		.mockImplementation(() =>
			Promise.reject(new DOMException("Denied", "SecurityError")),
		);
	claimDraft("p", "n");
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	await takeOverDraft("p", "n");
	const asked = request.mock.calls.length;

	// Act
	await takeOverDraft("p", "n");

	// Assert
	expect(request.mock.calls.length).toBeGreaterThan(asked);
});

test("a Take over whose tab leaves while it looks up the writer asks the writer nothing", async () => {
	// Arrange
	writerElsewhere();
	const unclaim = await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	const query = navigator.locks.query.bind(navigator.locks);
	// The first lookup under the Take over lock checks that the writer is the same.
	let lookups = 0;
	vi.spyOn(navigator.locks, "query").mockImplementation(async () => {
		const found = await query();
		if (found.held?.some(({ name }) => name === "conductor.draft-take/p/n")) {
			lookups += 1;
			if (lookups === 2) unclaim();
		}
		return found;
	});

	// Act
	await takeOverDraft("p", "n");

	// Assert
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(lookups).toBe(2);
	expect(other.heard).not.toContainEqual(
		expect.objectContaining({ kind: "release" }),
	);
});

test("a rename held with no claim whose lock is stolen while it reserves the new name is refused", async () => {
	// Arrange
	await loadDraft("p", "n");
	const held = holdNetwork(
		"p",
		"n",
		async () => {
			const releaseWrites = holdIndexedDbWrites();
			onTestFinished(releaseWrites);
			const reserving = reserveDraft("p", "n", "m");
			await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
			await new Promise<void>((granted) => {
				void anotherTab().locks.request(LOCK, { steal: true }, () => {
					granted();
					return new Promise<void>(() => {});
				});
			});
			await new Promise((resolve) => setTimeout(resolve, 20));
			releaseWrites();
			return reserving;
		},
		"moves",
	);

	// Act
	const outcome = await held;

	// Assert
	expect(outcome).toEqual({ ran: true, value: "refused" });
});

test("a rename whose lock another tab stole is refused before the notice of the steal arrives", async () => {
	// Arrange
	await claimed("writer");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const reserving = reserveDraft("p", "n", "m");
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	onTestFinished(holdStolenNotices());
	await new Promise<void>((granted) => {
		void anotherTab().locks.request(LOCK, { steal: true }, () => {
			granted();
			return new Promise<void>(() => {});
		});
	});

	// Act
	releaseWrites();

	// Assert
	expect(await reserving).toBe("refused");
});

test("a tab that opens a rename's new name while its hold fences becomes its writer, and the rename is refused", async () => {
	// Arrange
	await claimed("writer");
	await loadDraft("p", "m");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const reserving = reserveDraft("p", "n", "m");
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	onTestFinished(claimDraft("p", "m"));

	// Act
	releaseWrites();

	// Assert
	expect(await reserving).toBe("refused");
	await waitFor(() => expect(draftAccess("p", "m")).toBe("writer"));
	expect(await edit("g1", 20, "m")).toBe("stored");
});

test("a network made under a name renamed to and away from within its hold's ten seconds takes edits", async () => {
	// Arrange
	for (const [from, to] of [
		["n", "m"],
		["m", "k"],
	] as const) {
		await loadDraft("p", from);
		await holdNetwork(
			"p",
			from,
			async () => {
				const reservation = await reserveDraft("p", from, to);
				if (typeof reservation === "string") throw new Error(reservation);
				await moveDraftOnRename("p", from, to, reservation);
			},
			"moves",
		);
	}

	// Act
	onTestFinished(claimDraft("p", "m"));

	// Assert
	expect(draftAccess("p", "m")).toBe("writer");
	expect(await edit("g1", 20, "m")).toBe("stored");
});

test("a project rename moves nothing, and warns of nothing, for a network loaded with no draft", async () => {
	// Arrange
	await loadDraft("p", "n");
	const add = vi.spyOn(toast, "add");

	// Act
	const outcome = await holdProject("p", async (held) => {
		await loadDraft("p", "late");
		await moveProjectDraftsOnRename("p", "q", held);
		return [...held];
	});

	// Assert
	expect(outcome).toEqual({ ran: true, value: [] });
	expect(add).not.toHaveBeenCalled();
});

test("a Take over that cannot look up this tab's id keeps no lock for it", async () => {
	// Arrange
	writerElsewhere();
	await claimed("reader");
	const query = vi
		.spyOn(navigator.locks, "query")
		.mockRejectedValue(new DOMException("Denied", "SecurityError"));

	// Act
	await takeOverDraft("p", "n");

	// Assert
	query.mockRestore();
	const { held = [] } = await navigator.locks.query();
	expect(held.filter(({ name }) => name?.startsWith("conductor.tab/"))).toEqual(
		[],
	);
});

test("work begun on a return to the network keeps its lock once the tab leaves again", async () => {
	// Arrange
	const first = await claimed("writer");
	let finishWrite = () => {};
	void holdUnload(
		new Promise<void>((resolve) => {
			finishWrite = resolve;
		}),
	);
	first();
	await new Promise((resolve) => setTimeout(resolve, 20));
	const second = claimDraft("p", "n");
	let finishWork = () => {};
	const work = holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finishWork = resolve;
			}),
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	second();

	// Act
	finishWrite();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(await heldNow(LOCK)).toBe(true);
	finishWork();
	await work;
	await waitFor(async () => expect(await heldNow(LOCK)).toBe(false));
});

test("a claim this tab renames away while its lock is asked for settles its waiting edits", async () => {
	// Arrange
	await loadDraft("p", "n");
	const release = holdLockRequests();
	onTestFinished(release);
	onTestFinished(claimDraft("p", "n"));
	const editing = edit("g1", 20);

	// Act
	announceRenamed("p", "n", "m");

	// Assert
	expect(await editing).toBe("refused");
});

test("a write held with no claim answers no Take over once its lock is stolen", async () => {
	// Arrange
	let finish = () => {};
	const held = holdNetwork(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	await waitFor(async () => expect(await heldNow(LOCK)).toBe(true));
	await new Promise<void>((granted) => {
		void anotherTab().locks.request(LOCK, { steal: true }, () => {
			granted();
			return new Promise<void>(() => {});
		});
	});
	const other = channelElsewhere();
	onTestFinished(other.close);
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	other.post({ kind: "release", key: "p/n", id: "a" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	finish();
	await held;
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(other.heard).toEqual([]);
});

test("a claim that adopts a rename's hold while a write runs under it hands over itself", async () => {
	// Arrange
	await claimed("writer");
	const reservation = await reserved();
	await moveDraftOnRename("p", "n", "m", reservation);
	let finish = () => {};
	const held = holdNetwork(
		"p",
		"m",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	onTestFinished(claimDraft("p", "m"));
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/m", id: "a" });
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/m",
			id: "a",
		}),
	);
	void anotherTab().locks.request(NEW_LOCK, () => new Promise<void>(() => {}));

	// Act
	finish();
	await held;

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/m",
			id: "a",
		}),
	);
	expect(draftAccess("p", "m")).toBe("reader");
});

test("an edit made while the writer checks that its taker still asks is stored before it lets go", async () => {
	// Arrange
	await claimed("writer");
	const taker = takerElsewhere();
	const other = channelElsewhere();
	onTestFinished(other.close);
	const query = navigator.locks.query.bind(navigator.locks);
	let editing: Promise<WriteOutcome> | undefined;
	vi.spyOn(navigator.locks, "query").mockImplementation(async () => {
		editing ??= edit("g1", 20);
		return query();
	});

	// Act
	other.post({ kind: "release", key: "p/n", id: "a", from: taker.id });

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "a",
		}),
	);
	expect(await editing).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("a fence again that finds another grant's token stored since its holder check keeps that token", async () => {
	// Arrange
	await claimed("writer");
	const ours = Number((latestFence() as string).split(":")[0]);
	fenceAs(`${ours + 1}:the tab before`);
	const theirs = `${ours + 2}:the new writer`;
	await new Promise((resolve) => setTimeout(resolve, 5));
	const query = navigator.locks.query.bind(navigator.locks);
	vi.spyOn(navigator.locks, "query").mockImplementation(async () => {
		const found = await query();
		fenceAs(theirs);
		return found;
	});

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).not.toBe("stored");
	expect(latestFence()).toBe(theirs);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("leaving the network while a Take over starts asks for no Take over lock", async () => {
	// Arrange
	writerElsewhere();
	void anotherTab().locks.request(
		"conductor.draft-take/p/n",
		() => new Promise<void>(() => {}),
	);
	const unclaim = await claimed("reader");

	// Act
	const taking = takeOverDraft("p", "n");
	unclaim();
	await taking;

	// Assert
	expect(
		((await navigator.locks.query()).pending ?? []).filter(
			(each) => each.name === "conductor.draft-take/p/n",
		),
	).toEqual([]);
});

test("a writer that comes back after promising a Take over whose taker has since closed stays the writer", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	const finish = saving();
	unclaim();
	const taker = takerElsewhere();
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "release", key: "p/n", id: "a", from: taker.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/n",
			id: "a",
		}),
	);
	taker.close();

	// Act
	claimDraft("p", "n");
	finish();
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	expect(other.heard).not.toContainEqual(
		expect.objectContaining({ kind: "released" }),
	);
});

test("an edit made as a granted lock makes this tab the writer, over a write it had not read, is stored", async () => {
	// Arrange
	const first = writerElsewhere();
	await claimed("reader");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...emptyDraft("v7"),
		series: {},
		stamp: "theirs",
	});
	let editing: Promise<WriteOutcome> | undefined;
	const unsubscribe = subscribeDrafts(() => {
		if (draftAccess("p", "n") === "writer") editing ??= edit("g1", 20);
	});
	onTestFinished(unsubscribe);

	// Act
	first.release();

	// Assert
	await waitFor(() => expect(editing).toBeDefined());
	expect(await editing).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

const unanswered = (ms: number) =>
	new Promise<"unanswered">((resolve) =>
		setTimeout(() => resolve("unanswered"), ms),
	);

test("a grant stolen while it checks for the tab it passes grants to leaves this tab a reader", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	const asker = anotherTab();
	other.post({ kind: "release", key: "p/n", id: "asked", from: asker.id });
	await new Promise((resolve) => setTimeout(resolve, 20));
	const query = navigator.locks.query.bind(navigator.locks);
	let answer = () => {};
	const answering = new Promise<void>((resolve) => {
		answer = resolve;
	});
	const checking = vi
		.spyOn(navigator.locks, "query")
		.mockImplementation(async () => {
			await answering;
			return query();
		});
	writer.release();
	await waitFor(() => expect(checking).toHaveBeenCalled());

	// Act
	const thief = anotherTab();
	void thief.locks.request(LOCK, { steal: true }, () => new Promise(() => {}));
	await new Promise((resolve) => setTimeout(resolve));
	answer();
	await new Promise((resolve) => setTimeout(resolve, 20));
	await draftsSettled();

	// Assert
	expect(draftAccess("p", "n")).toBe("reader");
	expect(fences()).toEqual([]);
	expect((await lockHolders()).map(({ clientId }) => clientId)).toEqual([
		thief.id,
	]);
});

test("a writer that cannot check whether its taker still asks keeps the lock, and starts saves again", async () => {
	// Arrange
	await claimed("writer");
	const taker = takerElsewhere();
	const other = channelElsewhere();
	onTestFinished(other.close);
	vi.spyOn(navigator.locks, "query").mockRejectedValue(
		new DOMException("The lock manager is gone.", "InvalidStateError"),
	);

	// Act
	other.post({ kind: "release", key: "p/n", id: "b", from: taker.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing", id: "b" }),
		),
	);
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(handoverRefusal("p", "n")).toBeUndefined();
	expect(draftAccess("p", "n")).toBe("writer");
});

test("an edit that finds a later token while the lock manager cannot answer is refused", async () => {
	// Arrange
	await claimed("writer");
	const ours = latestFence() as string;
	fenceAs(`${Number(ours.split(":")[0]) + 1}:the tab before`);
	vi.spyOn(navigator.locks, "query").mockRejectedValue(
		new DOMException("The lock manager is gone.", "InvalidStateError"),
	);

	// Act
	const outcome = await Promise.race([edit("g1", 20), unanswered(1_000)]);

	// Assert
	expect(outcome).toBe("refused");
});

test("a reset of the store refuses the edits, Re-applies and moves still waiting for the lock", async () => {
	// Arrange
	await loadDraft("p", "n");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	claimDraft("p", "n");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));
	const waiting = Promise.all([
		edit("g1", 20),
		replaceDraft("p", "n", { ...edited, series: {} }, undefined),
		moveDraft("p", "n", "m"),
	]);

	// Act
	forgetLoadedDrafts();

	// Assert
	expect(await Promise.race([waiting, unanswered(1_000)])).toEqual([
		"refused",
		"refused",
		"refused",
	]);
});

test("a Discard confirmed while the lock is asked for is stored once this tab is the writer", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		...edited,
		series: {},
		stamp: "theirs",
	});
	await loadDraft("p", "n");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	claimDraft("p", "n");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	const discarding = discardDraft("p", "n", draftRevision("p", "n"));
	releaseWrites();

	// Assert
	expect(await discarding).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a lock message whose ids are not a list is ignored", async () => {
	// Arrange
	await claimed("writer");
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	other.post({ kind: "abandoned", key: "p/n", ids: 1 });
	other.post({ kind: "abandoned", key: "p/n", from: 2 });
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(draftAccess("p", "n")).toBe("writer");
	expect(await edit("g1", 20)).toBe("stored");
});

test("a tab parked by a refused fence stays a reader when the lock manager cannot say who holds the lock", async () => {
	// Arrange
	writerElsewhere();
	await claimed("reader");
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const taking = takeOverDraft("p", "n");
	await vi.advanceTimersByTimeAsync(6_000);
	await taking;
	vi.spyOn(navigator.locks, "query").mockRejectedValue(
		new DOMException("The lock manager is gone.", "InvalidStateError"),
	);

	// Act
	await vi.advanceTimersByTimeAsync(6_000);
	vi.useRealTimers();

	// Assert
	expect(draftAccess("p", "n")).toBe("reader");
});

test("a writer whose taker closes while it is checked lets go to the Take over asked meanwhile", async () => {
	// Arrange
	await claimed("writer");
	const first = takerElsewhere();
	const second = takerElsewhere();
	const other = channelElsewhere();
	onTestFinished(other.close);
	const query = navigator.locks.query.bind(navigator.locks);
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	vi.spyOn(navigator.locks, "query").mockImplementationOnce(() =>
		answered.then(query),
	);
	other.post({ kind: "release", key: "p/n", id: "a", from: first.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing", id: "a" }),
		),
	);
	first.close();
	other.post({ kind: "release", key: "p/n", id: "b", from: second.id });
	await waitFor(() =>
		expect(other.heard).toContainEqual(
			expect.objectContaining({ kind: "releasing", id: "b" }),
		),
	);

	// Act
	answer();

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "b",
		}),
	);
	await waitFor(async () =>
		expect((await lockHolders()).map((each) => each.clientId)).toEqual([
			second.id,
		]),
	);
});

test("without Web Locks, a rename moves another tab's newer draft, without this tab's edit the browser refused", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	await claimed("writer");
	const stop = abortIndexedDbCommits();
	await edit("g1", 20);
	stop();
	const theirs = {
		...editField(emptyDraft("v7"), G2, "p_nom", 9, undefined),
		series: {},
		stamp: "another tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", theirs);

	// Act
	await moveDraftOnRename("p", "n", "m", await reserved());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toMatchObject({
		entries: theirs.entries,
	});
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a rename's hold of the new name outlasts a server slower than a claim has to adopt it", async () => {
	// Arrange
	await claimed("writer");
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const holding = reserved();
	await vi.advanceTimersByTimeAsync(100);
	await holding;

	// Act
	await vi.advanceTimersByTimeAsync(15_000);

	// Assert
	expect(await heldNow(NEW_LOCK)).toBe(true);
});

test("a rename's hold let go before the draft moves puts back the new name's retirement mark", async () => {
	// Arrange
	await claimed("writer");
	storeInIndexedDb("conductor", "meta", "retired/p/m", true);
	const reservation = await reserved();

	// Act
	reservation.cancel();

	// Assert
	await waitFor(async () => expect(await heldNow(NEW_LOCK)).toBe(false));
	await draftsSettled();
	expect(storedInIndexedDb("conductor", "meta", "retired/p/m")).toBe(true);
});

test("a rename's hold refused once the old name's lock is stolen while it fences puts back the new name's retirement mark", async () => {
	// Arrange
	await claimed("writer");
	storeInIndexedDb("conductor", "meta", "retired/p/m", true);
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const reserving = reserveDraft("p", "n", "m");
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	void anotherTab().locks.request(
		LOCK,
		{ steal: true },
		() => new Promise<void>(() => {}),
	);
	await waitFor(() => expect(draftAccess("p", "n")).not.toBe("writer"));

	// Act
	releaseWrites();

	// Assert
	expect(await reserving).toBe("refused");
	await waitFor(async () => expect(await heldNow(NEW_LOCK)).toBe(false));
	await draftsSettled();
	expect(storedInIndexedDb("conductor", "meta", "retired/p/m")).toBe(true);
});

test("a rename's hold let go after the draft moves leaves the new name unretired", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	storeInIndexedDb("conductor", "meta", "retired/p/m", true);
	const reservation = await reserved();
	await moveDraftOnRename("p", "n", "m", reservation);

	// Act
	reservation.cancel();

	// Assert
	await waitFor(async () => expect(await heldNow(NEW_LOCK)).toBe(false));
	await draftsSettled();
	expect(storedInIndexedDb("conductor", "meta", "retired/p/m")).toBeUndefined();
});

test("a rename's hold no claim adopts is let go ten seconds after the draft moves", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const holding = reserved();
	await vi.advanceTimersByTimeAsync(100);
	const reservation = await holding;
	await vi.advanceTimersByTimeAsync(15_000);
	const moving = moveDraftOnRename("p", "n", "m", reservation);
	await vi.advanceTimersByTimeAsync(100);
	await moving;

	// Act
	await vi.advanceTimersByTimeAsync(9_000);
	const before = await heldNow(NEW_LOCK);
	await vi.advanceTimersByTimeAsync(2_000);

	// Assert
	expect(before).toBe(true);
	expect(await heldNow(NEW_LOCK)).toBe(false);
});

test("a rename whose hold of the new name the browser will not fence holds nothing", async () => {
	// Arrange
	await claimed("writer");
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);

	// Act
	const reservation = await reserveDraft("p", "n", "m");

	// Assert
	expect(reservation).toBe("refused");
	expect(await heldNow(NEW_LOCK)).toBe(false);
});

test("once a rename moves the draft, an edit for the new name lands before its claim does, and one for the old name is refused", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	await moveDraftOnRename("p", "n", "m", await reserved());
	const add = vi.spyOn(toast, "add");

	// Act
	const onNew = await editOn("m", 30);
	const onOld = await edit("g2", 40);

	// Assert
	expect(onNew).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toMatchObject({
		entries: editField(edited, G1, "p_nom", 30, undefined).entries,
	});
	expect(onOld).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			title: "This network was renamed, so your change was not stored.",
		}),
	);
});

test("a rename over another tab's draft read since an edit this tab had not stored moves that draft without the edit, and says so", async () => {
	// Arrange
	await claimed("writer");
	const stop = abortIndexedDbCommits();
	await edit("g1", 20);
	stop();
	const theirs = {
		...editField(emptyDraft("v7"), G2, "p_nom", 9, undefined),
		series: {},
		stamp: "another tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", theirs);
	const add = vi.spyOn(toast, "add");
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post("p/n");
	await waitFor(() =>
		expect(readDraft("p", "n")?.entries).toEqual(
			expect.arrayContaining([...theirs.entries]),
		),
	);

	// Act
	await moveDraftOnRename("p", "n", "m", await reserved());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toMatchObject({
		entries: theirs.entries,
	});
	expect(
		add.mock.calls.filter(
			([options]) =>
				options?.title ===
				"Another tab changed this draft, so your change was not stored.",
		),
	).toHaveLength(1);
});

test("after a rename with no draft, an edit for the old name before the new name's claim is refused", async () => {
	// Arrange
	await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("without Web Locks, a tab that hears of a rename stores no edit it had queued for the old name", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	await claimed("writer");
	const other = channelElsewhere();
	onTestFinished(other.close);
	const release = holdIndexedDbReads();
	onTestFinished(release);
	const writing = edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));

	// Act
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	release();

	// Assert
	expect(await writing).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("an edit still being written when a rename moves the draft moves with it, with no notice", async () => {
	// Arrange
	await claimed("writer");
	const reservation = await reserved();
	const add = vi.spyOn(toast, "add");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const writing = edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	const moving = moveDraftOnRename("p", "n", "m", reservation);
	await new Promise((resolve) => setTimeout(resolve, 20));
	releaseWrites();
	await moving;

	// Assert
	expect(await writing).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/m")).toMatchObject({
		entries: edited.entries,
	});
	expect(add).not.toHaveBeenCalledWith(
		expect.objectContaining({
			title: "Another tab changed this draft, so your change was not stored.",
		}),
	);
});

const NEW_FENCE = "writer/p/m/";
const newFences = () =>
	indexedDbKeys("conductor", "meta")
		.map(String)
		.filter((key) => key.startsWith(NEW_FENCE))
		.map((key) => key.slice(NEW_FENCE.length));

test("the claim that adopts a rename's hold fences again at the time the hold was granted", async () => {
	// Arrange
	await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());
	claimDraft("p", "m");
	await waitFor(() => expect(draftAccess("p", "m")).toBe("writer"));
	const grantedAt = newFences()[0]?.split(":")[0];
	storeInIndexedDb(
		"conductor",
		"meta",
		`${NEW_FENCE}${Number(grantedAt) + 1}:the tab before`,
		true,
	);
	await new Promise((resolve) => setTimeout(resolve, 5));

	// Act
	const outcome = await editOn("m", 30);

	// Assert
	expect(outcome).toBe("stored");
	expect(newFences().map((token) => token.split(":")[0])).toEqual([grantedAt]);
});

test("a rename's hold another tab steals before a claim adopts it leaves this tab no write to the new name", async () => {
	// Arrange
	await claimed("writer");
	await reserved();

	// Act
	void anotherTab().locks.request(
		NEW_LOCK,
		{ steal: true },
		() => new Promise<void>(() => {}),
	);

	// Assert
	await waitFor(() => expect(draftAccess("p", "m")).toBeUndefined());
	expect(await editOn("m", 30)).toBe("refused");
});

test("a claim of a renamed network that comes back while its close settles asks for the lock again", async () => {
	// Arrange
	const writer = writerElsewhere();
	const unclaim = await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	unclaim();

	// Act
	claimDraft("p", "n");
	writer.release();

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
});

test("a writer that renamed its network away tells no one editing moved when a taker of the old name asks", async () => {
	// Arrange
	await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());
	const taker = takerElsewhere();
	const other = channelElsewhere();
	onTestFinished(other.close);
	const add = vi.spyOn(toast, "add");

	// Act
	other.post({ kind: "release", key: "p/n", id: "b", from: taker.id });
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(add).not.toHaveBeenCalledWith(
		expect.objectContaining({ title: "Editing moved to another tab." }),
	);
});

test("without Web Locks, a rename refuses the first edit of a tab that has not heard of it", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());
	forgetLoadedDrafts();

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a network made under a renamed one's old name takes edits once claimed afresh", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());
	unclaim();
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));
	claimDraft("p", "n");
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("without Web Locks, a network made under a renamed one's old name takes edits once claimed afresh", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const unclaim = await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());
	unclaim();
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));
	forgetLoadedDrafts();
	claimDraft("p", "n");

	// Act
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
});

test("a rename's hold the lock manager rejects other than by a steal is refused, not taken", async () => {
	// Arrange
	await claimed("writer");
	const request = navigator.locks.request.bind(navigator.locks) as (
		...args: unknown[]
	) => Promise<unknown>;
	vi.spyOn(navigator.locks, "request").mockImplementation(((
		...args: unknown[]
	) =>
		args[0] === NEW_LOCK
			? Promise.reject(new DOMException("Blocked", "SecurityError"))
			: request(...args)) as typeof navigator.locks.request);

	// Act
	const reservation = await reserveDraft("p", "n", "m");

	// Assert
	expect(reservation).toBe("refused");
});

test("a rename notice that names no new name is ignored", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	other.post({ kind: "renamed", key: "p/n" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	writer.release();

	// Assert
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
});

test("a rename's hold asked for while the lock decides, then cut short by a reset of the store, is refused", async () => {
	// Arrange
	await loadDraft("p", "n");
	const release = holdLockRequests();
	onTestFinished(release);
	claimDraft("p", "n");
	const reserving = reserveDraft("p", "n", "m");
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Act
	forgetLoadedDrafts();

	// Assert
	expect(await reserving).toBe("refused");
});

test("a reader granted the old name's lock as it hears of a rename lets the lock go, and does not become the writer", async () => {
	// Arrange
	const writer = writerElsewhere();
	await claimed("reader");
	const other = channelElsewhere();
	onTestFinished(other.close);
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	writer.release();
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));

	// Act
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	releaseWrites();
	await draftsSettled();
	await new Promise((resolve) => setTimeout(resolve, 20));

	// Assert
	expect(draftAccess("p", "n")).toBe("reader");
	expect(await lockHolders()).toEqual([]);
});

test("a renamed network's claim that comes back while its close settles, still holding the old name's lock, takes edits again", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());
	unclaim();

	// Act
	claimDraft("p", "n");
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("without Web Locks, a renamed network's claim that comes back while its close settles takes edits again", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const unclaim = await claimed("writer");
	await moveDraftOnRename("p", "n", "m", await reserved());
	unclaim();

	// Act
	claimDraft("p", "n");
	const outcome = await edit("g1", 20);

	// Assert
	expect(outcome).toBe("stored");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("a second rename onto a name this tab already holds for a rename is refused", async () => {
	// Arrange
	await claimed("writer");
	await reserved();

	// Act
	const again = await reserveDraft("p", "n", "m");

	// Assert
	expect(again).toBe("refused");
});

test("a rename's hold stolen while it reads the new name's draft again leaves this tab no write to the new name", async () => {
	// Arrange
	await claimed("writer");
	await loadDraft("p", "m");
	const releaseReads = holdIndexedDbReads();
	onTestFinished(releaseReads);
	const reserving = reserveDraft("p", "n", "m");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	void anotherTab().locks.request(
		NEW_LOCK,
		{ steal: true },
		() => new Promise<void>(() => {}),
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	releaseReads();

	// Assert
	expect(await reserving).toBe("taken");
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(draftAccess("p", "m")).toBeUndefined();
});

test("a rename whose old name's lock another tab steals while it reads the new name's draft again is refused, and lets the new name's lock go", async () => {
	// Arrange
	await claimed("writer");
	await loadDraft("p", "m");
	const releaseReads = holdIndexedDbReads();
	onTestFinished(releaseReads);
	const reserving = reserveDraft("p", "n", "m");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	void anotherTab().locks.request(
		LOCK,
		{ steal: true },
		() => new Promise<void>(() => {}),
	);
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	releaseReads();

	// Assert
	expect(await reserving).toBe("refused");
	expect(draftAccess("p", "m")).toBeUndefined();
	expect(await heldNow(NEW_LOCK)).toBe(false);
});

test("a rename onto a name that already holds a draft refuses an edit still made under the old name", async () => {
	// Arrange
	await claimed("writer");
	await edit("g1", 20);
	const theirs = {
		...editField(emptyDraft("v7"), G2, "p_nom", 9, undefined),
		series: {},
		stamp: "another tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, "p/m", theirs);
	await moveDraftOnRename("p", "n", "m", await reserved());

	// Act
	const outcome = await edit("g2", 40);

	// Assert
	expect(outcome).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("without Web Locks, an edit whose write found the old name retired stays refused when a claim of a network made under that name comes back", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const unclaim = await claimed("writer");
	await new Promise((resolve) => setTimeout(resolve, 20));
	storeInIndexedDb("conductor", "meta", "retired/p/n", true);
	const other = channelElsewhere();
	onTestFinished(other.close);
	const releaseReads = holdIndexedDbReads();
	onTestFinished(releaseReads);
	const writing = edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	unclaim();

	// Act
	claimDraft("p", "n");
	releaseReads();

	// Assert
	expect(await writing).toBe("refused");
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("without Web Locks, an edit made once a claim of a network under a renamed one's old name came back lands, while the write that found the old name retired is in flight", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const unclaim = await claimed("writer");
	await new Promise((resolve) => setTimeout(resolve, 20));
	storeInIndexedDb("conductor", "meta", "retired/p/n", true);
	const other = channelElsewhere();
	onTestFinished(other.close);
	const releaseReads = holdIndexedDbReads();
	onTestFinished(releaseReads);
	const writing = edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	unclaim();
	claimDraft("p", "n");

	// Act
	const fresh = edit("g2", 30);
	releaseReads();

	// Assert
	expect(await writing).toBe("refused");
	expect(await fresh).toBe("stored");
	await draftsSettled();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: [expect.objectContaining({ name: "g2" })],
	});
});

test("without Web Locks, a write queued before a claim of a network made under a renamed one's old name came back does not refuse the edits after it", async () => {
	// Arrange
	const restore = withoutWebLocks();
	onTestFinished(restore);
	const unclaim = await claimed("writer");
	await new Promise((resolve) => setTimeout(resolve, 20));
	const other = channelElsewhere();
	onTestFinished(other.close);
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	void edit("g1", 20);
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	const queued = edit("g2", 30);
	storeInIndexedDb("conductor", "meta", "retired/p/n", true);
	other.post({ kind: "renamed", key: "p/n", to: "m" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	unclaim();
	claimDraft("p", "n");
	releaseWrites();
	await queued;
	await draftsSettled();

	// Act
	const outcome = await edit("g1", 40);

	// Assert
	expect(outcome).toBe("stored");
});

test("a write refused once the tab has left the network says so, not that another tab edits it", async () => {
	// Arrange
	const unclaim = await claimed("writer");

	// Act
	unclaim();
	await waitFor(() => expect(draftAccess("p", "n")).toBeUndefined());

	// Assert
	expect(writeRefusal("p", "n")).toBe(
		"This network is no longer open in this tab, so nothing was changed.",
	);
});

test("a write refused in a reader says another tab edits it", async () => {
	// Arrange
	void anotherTab().locks.request(LOCK, () => new Promise<void>(() => {}));

	// Act
	await claimed("reader");

	// Assert
	expect(writeRefusal("p", "n")).toBe("Another tab is editing this draft.");
});

test("a write held with no claim waits for a claim its tab left to close, rather than being refused", async () => {
	// Arrange
	const unclaim = await claimed("writer");
	let finish = () => {};
	void holdHandover(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	unclaim();

	// Act
	const held = holdNetwork("p", "n", async () => "done");
	finish();

	// Assert
	expect(await held).toEqual({ ran: true, value: "done" });
});

test("a second write held with no claim while the first runs is refused as still saving", async () => {
	// Arrange
	let finish = () => {};
	const first = holdNetwork(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	await waitFor(async () =>
		expect(
			((await navigator.locks.query()).held ?? []).some(
				(each) => each.name === LOCK,
			),
		).toBe(true),
	);

	// Act
	const second = await holdNetwork("p", "n", async () => "done");

	// Assert
	expect(second).toEqual({
		ran: false,
		why: "Still saving n. Try again.",
		reason: "busy",
	});
	finish();
	expect(await first).toMatchObject({ ran: true });
});

test("a write held with no claim answers a Take over, though a claim this tab opened meanwhile waits for the lock", async () => {
	// Arrange
	let finish = () => {};
	const first = holdNetwork(
		"p",
		"n",
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	await waitFor(async () =>
		expect(
			((await navigator.locks.query()).held ?? []).some(
				(each) => each.name === LOCK,
			),
		).toBe(true),
	);
	await loadDraft("p", "n");
	const unclaim = claimDraft("p", "n");
	onTestFinished(unclaim);
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	const other = channelElsewhere();
	onTestFinished(other.close);

	// Act
	other.post({ kind: "release", key: "p/n", id: "t1" });

	// Assert
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "releasing",
			key: "p/n",
			id: "t1",
		}),
	);
	finish();
	await first;
	await waitFor(() =>
		expect(other.heard).toContainEqual({
			kind: "released",
			key: "p/n",
			id: "t1",
		}),
	);
});

test("a move held with no claim whose lock another tab steals while it fences is refused, and does not run", async () => {
	// Arrange
	await loadDraft("p", "n");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const work = vi.fn(async () => "moved");
	const held = holdNetwork("p", "n", work, "moves");
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));

	// Act
	void anotherTab().locks.request(
		LOCK,
		{ steal: true },
		() => new Promise<void>(() => {}),
	);
	await new Promise((resolve) => setTimeout(resolve, 20));
	releaseWrites();

	// Assert
	expect(await held).toEqual({
		ran: false,
		why: "Another tab has n open.",
		reason: "open",
	});
	expect(work).not.toHaveBeenCalled();
	expect(draftAccess("p", "n")).not.toBe("writer");
});

test("a move held with no claim whose lock another tab steals while it reads the draft again, and which hears of it only later, does not run", async () => {
	// Arrange
	await loadDraft("p", "n");
	const releaseNotices = holdStolenNotices();
	onTestFinished(releaseNotices);
	const releaseReads = holdIndexedDbReads();
	onTestFinished(releaseReads);
	const work = vi.fn(async () => "moved");
	const held = holdNetwork("p", "n", work, "moves");
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(1));

	// Act
	await new Promise<void>((granted) => {
		void anotherTab().locks.request(LOCK, { steal: true }, () => {
			granted();
			return new Promise<void>(() => {});
		});
	});
	releaseReads();
	await waitFor(() => expect(heldIndexedDbRequests()).toBe(0));
	await new Promise((resolve) => setTimeout(resolve, 20));
	const ranBeforeNotice = work.mock.calls.length;
	releaseNotices();

	// Assert
	expect(await held).toEqual({
		ran: false,
		why: "Another tab has n open.",
		reason: "open",
	});
	expect(ranBeforeNotice).toBe(0);
	expect(draftAccess("p", "n")).not.toBe("writer");
});

test("a claim this tab opens while a move held with no claim fences stays a reader after the move, until its own grant", async () => {
	// Arrange
	await loadDraft("p", "n");
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	const held = holdNetwork("p", "n", async () => "moved", "moves");
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	let releaseOther = () => {};
	void anotherTab().locks.request(
		LOCK,
		() =>
			new Promise<void>((resolve) => {
				releaseOther = resolve;
			}),
	);
	const unclaim = claimDraft("p", "n");
	onTestFinished(unclaim);
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));

	// Act
	releaseWrites();
	const outcome = await held;

	// Assert
	expect(outcome).toEqual({ ran: true, value: "moved" });
	expect(draftAccess("p", "n")).toBe("reader");
	releaseOther();
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
});

test("a claim granted while a move held with no claim still runs, after another tab stole and let go, stays the writer after the move", async () => {
	// Arrange
	await loadDraft("p", "n");
	let finish = () => {};
	const held = holdNetwork(
		"p",
		"n",
		() =>
			new Promise<string>((resolve) => {
				finish = () => resolve("moved");
			}),
		"moves",
	);
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));
	let releaseOther = () => {};
	await new Promise<void>((granted) => {
		void anotherTab().locks.request(LOCK, { steal: true }, () => {
			granted();
			return new Promise<void>((resolve) => {
				releaseOther = resolve;
			});
		});
	});
	const unclaim = claimDraft("p", "n");
	onTestFinished(unclaim);
	await waitFor(() => expect(draftAccess("p", "n")).toBe("reader"));
	releaseOther();
	await waitFor(() => expect(draftAccess("p", "n")).toBe("writer"));

	// Act
	finish();
	const outcome = await held;

	// Assert
	expect(outcome).toEqual({ ran: true, value: "moved" });
	expect(draftAccess("p", "n")).toBe("writer");
});
