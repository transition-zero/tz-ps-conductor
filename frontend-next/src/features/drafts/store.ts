import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { type Draft, emptyDraft, sameValue } from "@/features/drafts/draft";
import {
	componentPart,
	type DraftRecord,
	followCreates,
	isDraftRecord,
	recordOf,
	rememberComponentPart,
	seriesPart,
	valueCount,
	withoutSaved,
} from "@/features/drafts/record";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { toast } from "@/ui/toast";

// IndexedDB rather than localStorage: a draft can hold a year of edits per column,
// past localStorage's few megabytes. The database's name, version and stores must
// stay `frontend/`'s, so a draft carries over once the two apps share an origin:
// `frontend/` reads `series-drafts` and `meta` without creating them at this version.
const DATABASE = "conductor";
const VERSION = 4;
export const DRAFT_STORE = "drafts";
const STAMPS = "stamp";
const STORES = [DRAFT_STORE, "series-drafts", "meta"];
const CHANNEL = "conductor.drafts";
const BLOCKED = "conductor.drafts.blocked";

// About 50 MB of a tab's memory as text cells, 16 MB as whole series.
export const DRAFT_VALUE_CAP = 2_000_000;

export const draftKey = (project: string, network: string) =>
	`${project}/${network}`;

const loaded = new Map<string, { record: DraftRecord | undefined }>();
const loading = new Map<string, Promise<void>>();
// Drafts the browser refused to store; another tab's draft does not replace them.
const unstored = new Set<string>();
const writes = new Map<string, number>();
// The stamp of the stored record each draft rests on. A write that finds another stamp
// applies its change to the stored record, so another tab's edit is not overwritten.
const stamps = new Map<string, string>();
// The stored record each draft rests on when it holds no stamp, as `frontend/`'s does,
// so a record deleted since is not taken for it: neither has a stamp.
const unstamped = new Map<string, unknown>();
// Drafts whose stored record holds another tab's write that this tab has not shown.
const behind = new Set<string>();
// The life of the draft each key holds, stored in its record. A draft begun after a
// Discard, in any tab, has another, so a change begun on the old one can tell.
const lives = new Map<string, string>();
// The life of a record `frontend/` wrote, which holds none.
const UNMARKED = "unmarked";
const revisions = new Map<string, number>();
let stamped = 0;
const listeners = new Set<() => void>();
// Open from the first read until a page load, so a draft this tab holds stays current
// while no page shows it.
let channel: BroadcastChannel | undefined;
let opened: Promise<IDBDatabase> | undefined;
let warnedUnstored = false;
let warnedLarge = false;
// A read begun before `forgetLoadedDrafts` is not kept.
let generation = 0;
// Writes that wait for the stored draft to be read before they join the queue.
const waiting = new Set<Promise<unknown>>();
// Every change not yet stored or refused; leaving the page asks first while one is.
const unsettled = new Set<Promise<unknown>>();
// Reads queue behind writes, so a page loaded after an edit reads the edit.
let queue: Promise<unknown> = Promise.resolve();

function database(): Promise<IDBDatabase> {
	opened ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DATABASE, VERSION);
		request.onupgradeneeded = () => {
			for (const store of STORES) {
				if (!request.result.objectStoreNames.contains(store)) {
					request.result.createObjectStore(store);
				}
			}
			const drafts = request.transaction?.objectStore(DRAFT_STORE);
			if (drafts !== undefined && !drafts.indexNames.contains(STAMPS)) {
				drafts.createIndex(STAMPS, "stamp");
			}
		};
		// The open waits, rather than fails, so a draft is not read as absent; it goes
		// on once the older tab closes.
		request.onblocked = () => {
			toast.add({
				id: BLOCKED,
				title: t`Close Conductor's other tabs to load your drafts.`,
				description: t`A tab opened before an update holds them.`,
				type: "warning",
				timeout: 0,
			});
		};
		request.onsuccess = () => {
			toast.close(BLOCKED);
			const db = request.result;
			// Without this a later build's upgrade waits until this tab closes.
			db.onversionchange = () => {
				db.close();
				opened = undefined;
			};
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	});
	return opened;
}

function run<T>(
	store: string,
	mode: IDBTransactionMode,
	act: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	const next = queue.then(async () => {
		const db = await database();
		// A write is stored only once its transaction completes: a full disk
		// usually shows as an abort after the request has succeeded.
		return new Promise<T>((resolve, reject) => {
			const transaction = db.transaction(store, mode);
			const request = act(transaction.objectStore(store));
			transaction.oncomplete = () => resolve(request.result);
			transaction.onabort = () => reject(transaction.error ?? request.error);
			transaction.onerror = () => reject(transaction.error ?? request.error);
		});
	});
	queue = next.catch(() => undefined);
	return next;
}

// A draft gone, from this tab or another, takes the last save's refusals with it.
function show(key: string, record: DraftRecord | undefined) {
	loaded.set(key, { record });
	const { refused, refuse } = useSaveVersion.getState();
	if (record === undefined && (refused[key]?.length ?? 0) > 0) refuse(key, []);
}

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

const bump = (key: string) => revisions.set(key, (revisions.get(key) ?? 0) + 1);

function warnUnstored() {
	if (warnedUnstored) {
		return;
	}
	warnedUnstored = true;
	toast.add({
		title: t`This browser would not store your draft.`,
		description: t`It is kept in this tab only and will be lost if the page reloads. Save it soon.`,
		type: "warning",
	});
}

function warnIfLarge(record: DraftRecord | undefined) {
	if (warnedLarge || valueCount(record) <= DRAFT_VALUE_CAP) {
		return;
	}
	warnedLarge = true;
	const cap = i18n.number(DRAFT_VALUE_CAP);
	toast.add({
		title: t`This draft holds over ${cap} values.`,
		description: t`A larger draft can slow this tab. Save it soon.`,
		type: "warning",
	});
}

async function readStored(key: string): Promise<DraftRecord | undefined> {
	const value = await run<unknown>(DRAFT_STORE, "readonly", (store) =>
		store.get(key),
	).catch(() => undefined);
	return isDraftRecord(value) ? value : undefined;
}

function listen(): BroadcastChannel {
	if (channel === undefined) {
		channel = new BroadcastChannel(CHANNEL);
		channel.onmessage = onMessage;
	}
	return channel;
}

function load(key: string): Promise<void> {
	listen();
	if (loaded.has(key)) {
		return Promise.resolve();
	}
	const pending = loading.get(key);
	if (pending !== undefined) {
		return pending;
	}
	const begun = generation;
	const read = readStored(key).then((record) => {
		if (begun !== generation) {
			return;
		}
		loading.delete(key);
		if (!loaded.has(key)) {
			restOn(key, record);
			setLife(key, lifeOf(record));
			show(key, record);
			bump(key);
			notify();
		}
	});
	loading.set(key, read);
	return read;
}

// Undefined until the stored draft has been read.
function readLoaded(
	key: string,
): { record: DraftRecord | undefined } | undefined {
	const entry = loaded.get(key);
	if (entry === undefined) {
		void load(key);
	}
	return entry;
}

// `life` is the life of `record`, undefined when there is none.
type Change = (
	record: DraftRecord | undefined,
	life: string | undefined,
) => DraftRecord | undefined;

function stampOf(value: unknown): string | undefined {
	return typeof value === "object" &&
		value !== null &&
		"stamp" in value &&
		typeof value.stamp === "string"
		? value.stamp
		: undefined;
}

function setStamp(key: string, stamp: string | undefined) {
	unstamped.delete(key);
	if (stamp === undefined) {
		stamps.delete(key);
	} else {
		stamps.set(key, stamp);
	}
}

// Rests the draft on `stored`, the record just read.
function restOn(key: string, stored: unknown) {
	const stamp = stampOf(stored);
	setStamp(key, stamp);
	if (stamp === undefined && isDraftRecord(stored)) unstamped.set(key, stored);
}

function lifeOf(value: unknown): string | undefined {
	if (!isDraftRecord(value)) {
		return undefined;
	}
	return "life" in value && typeof value.life === "string"
		? value.life
		: UNMARKED;
}

function setLife(key: string, life: string | undefined) {
	if (life === undefined) {
		lives.delete(key);
	} else {
		lives.set(key, life);
	}
}

const freshToken = () => Math.random().toString(36).slice(2);

export type WriteOutcome = "stored" | "refused" | "changed";

interface WriteOptions {
	// Leaves the draft as it was on screen until the write settles, so nothing shows a
	// change a reload would undo.
	shownWhenStored?: boolean;
	// Lands only over this tab's own last write and, when given, at this revision.
	// Otherwise it writes nothing and resolves to "changed".
	onlyOverOwn?: boolean;
	revision?: number;
}

function store(
	key: string,
	record: DraftRecord | undefined,
	next: Change,
	{ shownWhenStored = false, onlyOverOwn = false, revision }: WriteOptions,
): Promise<WriteOutcome> {
	const held = loaded.get(key)?.record;
	const count = (writes.get(key) ?? 0) + 1;
	writes.set(key, count);
	if (!shownWhenStored) {
		show(key, record);
		notify();
	}
	warnIfLarge(record);
	stamped += 1;
	const stamp = `${freshToken()}.${stamped}`;
	let written = record;
	// What the stored record's stamp is once this settles: another tab's, when the
	// change leaves its record as it is and nothing is written.
	let storedStamp: string | undefined = stamp;
	const heldLife = lives.get(key);
	// Set at once, even for a write shown only once stored, so a change that lands
	// before a Discard is stored still sees it.
	let life = record === undefined ? undefined : (heldLife ?? freshToken());
	setLife(key, life);
	let found: { record: unknown } | undefined;
	const saved = run(DRAFT_STORE, "readwrite", (store) => {
		const refuse = (stored: unknown) => {
			found = { record: stored };
			if (!unstored.has(key)) behind.add(key);
		};
		const put = () => {
			// Checked here, after every read this write waits on, so a change made while
			// it waits is not lost.
			if (revision !== undefined && revisions.get(key) !== revision) {
				const read = store.get(key);
				read.onsuccess = () => refuse(read.result);
			} else if (written === undefined) {
				store.delete(key);
			} else {
				store.put({ ...written, stamp, life }, key);
			}
		};
		const merge = () => {
			const read = store.get(key);
			read.onsuccess = () => {
				const theirs = stampOf(read.result);
				// `frontend/`'s migration stores a record with no stamp.
				const moved =
					behind.has(key) ||
					theirs !== stamps.get(key) ||
					(theirs === undefined &&
						read.result !== undefined &&
						held === undefined);
				if (onlyOverOwn && moved) {
					refuse(read.result);
					return;
				}
				if (!unstored.has(key) && moved) {
					behind.add(key);
					const theirLife = lifeOf(read.result);
					written = next(
						isDraftRecord(read.result) ? read.result : undefined,
						theirLife,
					);
					life =
						written === undefined ? undefined : (theirLife ?? freshToken());
					if (written === read.result) {
						storedStamp = theirs;
						return;
					}
				}
				put();
			};
			return read;
		};
		const resting = stamps.get(key);
		if (resting === undefined || behind.has(key) || unstored.has(key)) {
			return merge();
		}
		// The index finds the record holding this tab's stamp without reading a record
		// that can hold millions of values.
		const holding = store.index(STAMPS).getKey(resting);
		holding.onsuccess = () => {
			if (holding.result === key) {
				put();
			} else {
				merge();
			}
		};
		return holding;
	});
	return saved.then(
		(): WriteOutcome => {
			if (found !== undefined) {
				if (writes.get(key) === count) {
					if (unstored.has(key)) {
						// Edits the browser refused live only here; the stored record stays
						// the other tab's.
						setLife(key, heldLife);
						show(key, held);
					} else {
						behind.delete(key);
						unstored.delete(key);
						restOn(key, found.record);
						setLife(key, lifeOf(found.record));
						show(key, isDraftRecord(found.record) ? found.record : undefined);
					}
					bump(key);
					notify();
				}
				return "changed";
			}
			unstored.delete(key);
			if (storedStamp === stamp)
				setStamp(key, written === undefined ? undefined : stamp);
			else restOn(key, written);
			if ((behind.has(key) || shownWhenStored) && writes.get(key) === count) {
				behind.delete(key);
				setLife(key, life);
				show(key, written);
				bump(key);
				notify();
			}
			if (storedStamp === stamp) listen().postMessage(key);
			return "stored";
		},
		(): WriteOutcome => {
			// The stored record is as it was, so the draft on screen stays; the caller
			// reports the failure, and the generic warning would say the opposite.
			if (shownWhenStored) {
				if (writes.get(key) === count) setLife(key, heldLife);
				return "refused";
			}
			unstored.add(key);
			warnUnstored();
			return "refused";
		},
	);
}

// A write before the stored draft has been read waits for it, so it cannot drop it.
// Resolves once the write has settled.
function change(
	key: string,
	next: Change,
	options: WriteOptions = {},
): Promise<WriteOutcome> {
	const apply = () => {
		if (!options.shownWhenStored) bump(key);
		return store(
			key,
			next(loaded.get(key)?.record, lives.get(key)),
			next,
			options,
		);
	};
	if (loaded.has(key)) {
		return holdUnload(apply());
	}
	const deferred = load(key).then(apply);
	waiting.add(deferred);
	void deferred.finally(() => waiting.delete(deferred));
	return holdUnload(deferred);
}

function askBeforeUnload(event: BeforeUnloadEvent) {
	event.preventDefault();
	// Browsers that ignore preventDefault here ask only when returnValue is set.
	event.returnValue = "";
}

// Also for a change that waits on something else before it writes, such as a read.
export function holdUnload<T>(write: Promise<T>): Promise<T> {
	if (unsettled.size === 0) {
		window.addEventListener("beforeunload", askBeforeUnload);
	}
	unsettled.add(write);
	const settle = () => {
		unsettled.delete(write);
		if (unsettled.size === 0) {
			window.removeEventListener("beforeunload", askBeforeUnload);
		}
	};
	void write.then(settle, settle);
	return write;
}

function onMessage(event: MessageEvent) {
	const key: unknown = event.data;
	if (typeof key !== "string" || !loaded.has(key) || unstored.has(key)) {
		return;
	}
	const before = writes.get(key);
	void run<unknown>(DRAFT_STORE, "readonly", (store) => store.get(key))
		.catch(() => undefined)
		.then((value) => {
			// A write pending when the message came may have been refused since.
			if (writes.get(key) !== before || unstored.has(key)) {
				return;
			}
			behind.delete(key);
			restOn(key, value);
			setLife(key, lifeOf(value));
			show(key, isDraftRecord(value) ? value : undefined);
			bump(key);
			notify();
		});
}

export function subscribeDrafts(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

// Resolves once the network's draft has been read, for a loader to wait on, so a page
// never draws without it and then moves.
export function loadDraft(project: string, network: string): Promise<void> {
	return load(draftKey(project, network));
}

export function readDraft(project: string, network: string): Draft | undefined {
	return componentPart(readLoaded(draftKey(project, network))?.record);
}

// The whole draft, both parts, or undefined while it is read and when it is empty.
export function readDraftRecord(
	project: string,
	network: string,
): DraftRecord | undefined {
	return readLoaded(draftKey(project, network))?.record;
}

// Only a Re-apply, which writes the whole record, moves the series onto another base.
function withComponents(
	current: DraftRecord | undefined,
	draft: Draft | undefined,
): DraftRecord | undefined {
	const next = followCreates(current, recordOf(draft, seriesPart(current)));
	rememberComponentPart(next, draft);
	return next;
}

export function writeDraft(
	project: string,
	network: string,
	draft: Draft | undefined,
): void {
	change(draftKey(project, network), (current) =>
		withComponents(current, draft),
	);
}

// The life of the network's draft as this tab holds it: undefined while there is none.
export function draftLife(
	project: string,
	network: string,
): string | undefined {
	return lives.get(draftKey(project, network));
}

// A draft started here holds `baseVersion`, unless the network's draft already holds
// series, whose base it then shares. `edit` may run again, on another tab's draft, before
// the write is stored; it is given the life of the draft it edits. Resolves once the
// write has settled.
export function updateDraft(
	project: string,
	network: string,
	baseVersion: string,
	edit: (draft: Draft, life: string | undefined) => Draft,
): Promise<WriteOutcome> {
	const key = draftKey(project, network);
	const held = loaded.get(key);
	if (held !== undefined) {
		const prev =
			componentPart(held.record) ??
			emptyDraft(held.record?.baseVersion ?? baseVersion);
		if (edit(prev, lives.get(key)) === prev) return Promise.resolve("stored");
	}
	return change(key, (current, life) => {
		const part =
			componentPart(current) ?? emptyDraft(current?.baseVersion ?? baseVersion);
		const edited = edit(part, life);
		return edited === part ? current : withComponents(current, edited);
	});
}

// Deletes the draft only as it stood at `revision`, the one its confirmation showed.
// Over a draft that has changed since, it deletes nothing and shows the stored draft.
export function discardDraft(
	project: string,
	network: string,
	revision: number,
): Promise<WriteOutcome> {
	return change(draftKey(project, network), () => undefined, {
		shownWhenStored: true,
		onlyOverOwn: true,
		revision,
	});
}

// Changes on every write, and on a draft another tab wrote, even one that leaves the
// draft as it was, so a caller can tell its own write from a later one.
export const draftRevision = (project: string, network: string): number =>
	revisions.get(draftKey(project, network)) ?? 0;

// Writes `draft` only while the stored record is this tab's last write. Over another
// tab's write it writes nothing and moves the revision on; it shows that write unless
// this tab holds edits the browser refused, which it keeps.
export function restoreDraft(
	project: string,
	network: string,
	draft: Draft | undefined,
): void {
	change(
		draftKey(project, network),
		(current) => withComponents(current, draft),
		{ onlyOverOwn: true },
	);
}

// Takes out of the draft what the save of `saved` sent, keeping what another tab
// added while it was in flight.
export function clearSaved(
	project: string,
	network: string,
	saved: DraftRecord,
): Promise<WriteOutcome> {
	return change(
		draftKey(project, network),
		(current) => withoutSaved(current, saved),
		{ shownWhenStored: true },
	);
}

// Whether the stored record is still the one this tab last read or wrote. A draft this
// tab holds unstored rests on that record too, so another tab's write since is found.
function storedIsShown(key: string, stored: unknown): boolean {
	if (behind.has(key)) return false;
	const resting = stamps.get(key);
	if (resting !== undefined) return stampOf(stored) === resting;
	if (!unstamped.has(key)) return stored === undefined;
	return stampOf(stored) === undefined && sameValue(stored, unstamped.get(key));
}

// Writes `to` only over `from`, the record a Re-apply was planned on, checked against
// the stored record in the same transaction. Another tab's edit since then is shown
// and kept instead ("changed"); when this tab holds edits the browser would not store,
// neither is written over the other and this tab keeps its own ("diverged"). A write
// the browser refuses changes nothing, here or stored, so the draft stays in step with
// other tabs.
export async function replaceDraft(
	project: string,
	network: string,
	from: DraftRecord,
	to: DraftRecord | undefined,
): Promise<"stored" | "changed" | "diverged" | "refused"> {
	const key = draftKey(project, network);
	await load(key);
	writes.set(key, (writes.get(key) ?? 0) + 1);
	stamped += 1;
	const stamp = `${freshToken()}.${stamped}`;
	const life = lives.get(key);
	let theirs: unknown;
	let current = false;
	let replaced = false;
	const write = run(DRAFT_STORE, "readwrite", (store) => {
		const read = store.get(key);
		read.onsuccess = () => {
			theirs = read.result;
			current = storedIsShown(key, read.result);
			replaced = current && loaded.get(key)?.record === from;
			if (!replaced) return;
			if (to === undefined) store.delete(key);
			else store.put({ ...to, stamp, life }, key);
		};
		return read;
	}).then(
		() => true,
		() => false,
	);
	const stored = await holdUnload(write);
	if (!stored) return "refused";
	if (!replaced && unstored.has(key)) return current ? "changed" : "diverged";
	if (!replaced) {
		behind.delete(key);
		restOn(key, theirs);
		setLife(key, lifeOf(theirs));
		show(key, isDraftRecord(theirs) ? theirs : undefined);
		bump(key);
		notify();
		return "changed";
	}
	unstored.delete(key);
	behind.delete(key);
	setStamp(key, to === undefined ? undefined : stamp);
	if (to === undefined) setLife(key, undefined);
	show(key, to);
	bump(key);
	notify();
	listen().postMessage(key);
	return "stored";
}

// Moves a network's draft, both parts on the versions they were drafted on, to its
// new name, in one transaction: the new name's check, the copy and the old name's
// removal land together or not at all. The stored draft is the one moved, so another
// tab's edit moves with it and a draft another tab discarded is not brought back; only
// a draft this tab holds unstored moves from memory. A draft the new name already
// holds is kept ("kept"), and the old name's then stays put; so does a move the browser
// refuses ("refused").
export async function moveDraft(
	project: string,
	from: string,
	to: string,
): Promise<"moved" | "kept" | "none" | "refused"> {
	const source = draftKey(project, from);
	const target = draftKey(project, to);
	await Promise.all([load(source), load(target)]);
	if (loaded.get(target)?.record !== undefined) return "kept";
	// Whether a stored draft is there is read in the transaction: another tab may have
	// stored one since this tab read none.
	const inMemory = unstored.has(source)
		? loaded.get(source)?.record
		: undefined;
	const life = lives.get(source);
	for (const key of [source, target]) {
		writes.set(key, (writes.get(key) ?? 0) + 1);
	}
	stamped += 1;
	const stamp = `${freshToken()}.${stamped}`;
	const found: { kept: boolean; moved?: DraftRecord } = { kept: false };
	const write = run(DRAFT_STORE, "readwrite", (store) => {
		const held = store.get(target);
		held.onsuccess = () => {
			if (held.result !== undefined) {
				found.kept = true;
				return;
			}
			const read = store.get(source);
			read.onsuccess = () => {
				const moving =
					inMemory === undefined
						? isDraftRecord(read.result)
							? read.result
							: undefined
						: { ...inMemory, life };
				if (moving === undefined) return;
				found.moved = moving;
				store.put({ ...moving, stamp }, target);
				store.delete(source);
			};
		};
		return held;
	}).then(
		() => true,
		() => false,
	);
	const stored = await holdUnload(write);
	if (!stored) return "refused";
	if (found.kept) return "kept";
	const { moved } = found;
	if (moved === undefined) {
		behind.delete(source);
		setStamp(source, undefined);
		setLife(source, undefined);
		show(source, undefined);
		bump(source);
		notify();
		return "none";
	}
	for (const key of [source, target]) {
		unstored.delete(key);
		behind.delete(key);
	}
	setStamp(source, undefined);
	setStamp(target, stamp);
	setLife(source, undefined);
	setLife(target, lifeOf(moved));
	show(source, undefined);
	show(target, moved);
	bump(source);
	bump(target);
	notify();
	listen().postMessage(source);
	listen().postMessage(target);
	return "moved";
}

// Resolves once every change begun so far, a rename still reading included, has been
// stored or refused.
export async function draftsSettled(): Promise<void> {
	let settled: Promise<unknown> | undefined;
	while (settled !== queue || waiting.size > 0 || unsettled.size > 0) {
		settled = queue;
		await Promise.all([queue, ...waiting, ...unsettled]);
	}
}

// A page load starts with nothing read; tests call this to read the store again.
export function forgetLoadedDrafts(): void {
	generation += 1;
	void opened?.then(
		(db) => db.close(),
		() => undefined,
	);
	opened = undefined;
	channel?.close();
	channel = undefined;
	loaded.clear();
	loading.clear();
	unstored.clear();
	stamps.clear();
	unstamped.clear();
	lives.clear();
	behind.clear();
	warnedUnstored = false;
	warnedLarge = false;
}
