import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { type Draft, emptyDraft } from "@/features/drafts/draft";
import {
	componentPart,
	type DraftRecord,
	followCreates,
	isDraftRecord,
	recordOf,
	rememberComponentPart,
	seriesPart,
	valueCount,
} from "@/features/drafts/record";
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
// Drafts whose stored record holds another tab's write that this tab has not shown.
const behind = new Set<string>();
// Drafts resting on a stored record with no stamp, which `frontend/`'s migration writes.
const bare = new Set<string>();
// While this tab holds edits the browser refused, a Discard over another tab's write
// keeps them and asks again; a Discard confirmed at the revision it left drops them.
const asked = new Map<string, number>();
// The draft a refused write left after applying its change to the stored record, for a
// write queued behind it to apply its own change to instead.
const rebases = new Map<string, DraftRecord | undefined>();
// Drafts a stored Discard emptied under a queued write, for that write to start from
// should its own read fail.
const discarded = new Set<string>();
// Drafts whose stored record could not be read, and the edits made over them since, for
// the first read that succeeds to apply to the stored record.
const unread = new Set<string>();
const unreadEdits = new Map<string, Change[]>();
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
// Every write not yet stored or refused; leaving the page asks first while one is.
const unsettled = new Set<Promise<unknown>>();
// Reads queue behind writes, so a page loaded after an edit reads the edit.
let queue: Promise<unknown> = Promise.resolve();

function database(): Promise<IDBDatabase> {
	if (opened !== undefined) {
		return opened;
	}
	const attempt = new Promise<IDBDatabase>((resolve, reject) => {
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
	opened = attempt;
	attempt.catch(() => {
		if (opened === attempt) opened = undefined;
	});
	return attempt;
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

// Undefined when the stored record could not be read.
async function readStored(
	key: string,
): Promise<{ record: DraftRecord | undefined } | undefined> {
	try {
		const value = await run<unknown>(DRAFT_STORE, "readonly", (store) =>
			store.get(key),
		);
		return { record: isDraftRecord(value) ? value : undefined };
	} catch {
		return undefined;
	}
}

const replay = (edits: readonly Change[], record: DraftRecord | undefined) =>
	edits.reduce((current, edit) => edit(current), record);

function listen(): BroadcastChannel {
	if (channel === undefined) {
		channel = new BroadcastChannel(CHANNEL);
		channel.onmessage = onMessage;
	}
	return channel;
}

function load(key: string): Promise<void> {
	listen();
	if (loaded.has(key) && !unread.has(key)) {
		return Promise.resolve();
	}
	const pending = loading.get(key);
	if (pending !== undefined) {
		return pending;
	}
	const begun = generation;
	const before = writes.get(key);
	const read = readStored(key).then((stored) => {
		if (begun !== generation) {
			return;
		}
		loading.delete(key);
		if (stored === undefined) {
			if (!loaded.has(key)) {
				unread.add(key);
				loaded.set(key, { record: undefined });
				bump(key);
				notify();
			}
			return;
		}
		// A write begun since applies the edits itself.
		if (unread.has(key) && writes.get(key) !== before) {
			return;
		}
		if (!loaded.has(key) || unread.has(key)) {
			const record = replay(unreadEdits.get(key) ?? [], stored.record);
			unread.delete(key);
			unreadEdits.delete(key);
			rest(key, stored.record);
			loaded.set(key, { record });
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

type Change = (record: DraftRecord | undefined) => DraftRecord | undefined;

function stampOf(value: unknown): string | undefined {
	return typeof value === "object" &&
		value !== null &&
		"stamp" in value &&
		typeof value.stamp === "string"
		? value.stamp
		: undefined;
}

function rest(key: string, record: unknown) {
	const stamp = stampOf(record);
	if (stamp === undefined) {
		stamps.delete(key);
	} else {
		stamps.set(key, stamp);
	}
	if (record !== undefined && stamp === undefined) {
		bare.add(key);
	} else {
		bare.delete(key);
	}
}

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
	const edits = unreadEdits.get(key) ?? [];
	const preceding = edits.length;
	// Neither an Undo, which restores a draft that never held the stored record, nor a
	// Discard, which shows nothing until it is stored, is replayed over it.
	if (unread.has(key) && !onlyOverOwn && !shownWhenStored) {
		unreadEdits.set(key, [...edits, next]);
	}
	const count = (writes.get(key) ?? 0) + 1;
	writes.set(key, count);
	if (!shownWhenStored) {
		loaded.set(key, { record });
		notify();
	}
	warnIfLarge(record);
	stamped += 1;
	const stamp = `${Math.random().toString(36).slice(2)}.${stamped}`;
	let written = record;
	let rebased = false;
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
				store.put({ ...written, stamp }, key);
			}
		};
		const merge = () => {
			const read = store.get(key);
			read.onsuccess = () => {
				discarded.delete(key);
				if (unread.has(key)) {
					const stored = isDraftRecord(read.result) ? read.result : undefined;
					rebases.set(
						key,
						replay(unreadEdits.get(key)?.slice(0, preceding) ?? [], stored),
					);
					unread.delete(key);
					unreadEdits.delete(key);
					behind.add(key);
				}
				const theirs = stampOf(read.result);
				const moved =
					behind.has(key) ||
					theirs !== stamps.get(key) ||
					(theirs === undefined &&
						(read.result !== undefined) !== bare.has(key));
				if (onlyOverOwn && moved) {
					refuse(read.result);
					return;
				}
				if (rebases.has(key)) {
					rebased = true;
					written = next(rebases.get(key));
					rebases.delete(key);
				} else if (!unstored.has(key) && moved) {
					behind.add(key);
					rebased = true;
					written = next(isDraftRecord(read.result) ? read.result : undefined);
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
					// Edits the browser refused live only here; the stored record stays
					// the other tab's until a Discard confirmed a second time drops them.
					const keep =
						unstored.has(key) &&
						(revision === undefined || asked.get(key) !== revision);
					if (keep) {
						loaded.set(key, {
							record: rebases.has(key) ? rebases.get(key) : held,
						});
					} else {
						behind.delete(key);
						unstored.delete(key);
						rest(key, found.record);
						loaded.set(key, {
							record: isDraftRecord(found.record) ? found.record : undefined,
						});
					}
					rebases.delete(key);
					bump(key);
					if (keep && revision !== undefined) {
						asked.set(key, revisions.get(key) ?? 0);
					} else {
						asked.delete(key);
					}
					notify();
				}
				return "changed";
			}
			unstored.delete(key);
			rest(key, written === undefined ? undefined : { stamp });
			if (behind.has(key) || shownWhenStored) {
				if (writes.get(key) === count) {
					behind.delete(key);
					loaded.set(key, { record: written });
					bump(key);
					notify();
				} else {
					// A later write began from the draft as shown before this one.
					behind.add(key);
					if (shownWhenStored) discarded.add(key);
				}
			}
			listen().postMessage(key);
			return "stored";
		},
		(): WriteOutcome => {
			// The stored record is as it was, so the draft on screen stays; the caller
			// reports the failure, and the generic warning would say the opposite.
			if (shownWhenStored) return "refused";
			unstored.add(key);
			// A write whose read failed never applied its change to the draft a refused
			// write left. An Undo there would have been refused, so it applies nothing.
			if (
				!rebased &&
				!onlyOverOwn &&
				(rebases.has(key) || discarded.has(key))
			) {
				rebased = true;
				written = next(rebases.get(key));
				rebases.delete(key);
				discarded.delete(key);
			}
			if (rebased && writes.get(key) === count) {
				behind.delete(key);
				loaded.set(key, { record: written });
				bump(key);
				notify();
			} else if (rebased) {
				rebases.set(key, written);
			}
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
		return store(key, next(loaded.get(key)?.record), next, options);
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

function holdUnload<T>(write: Promise<T>): Promise<T> {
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
	void run<unknown>(DRAFT_STORE, "readonly", (store) => store.get(key)).then(
		(value) => {
			// A write pending when the message came may have been refused since.
			if (writes.get(key) !== before || unstored.has(key)) {
				return;
			}
			// A later notification can find the write an earlier one already showed.
			const stamp = stampOf(value);
			if (
				stamp !== undefined &&
				stamp === stamps.get(key) &&
				!behind.has(key)
			) {
				return;
			}
			behind.delete(key);
			unread.delete(key);
			unreadEdits.delete(key);
			rest(key, value);
			loaded.set(key, { record: isDraftRecord(value) ? value : undefined });
			bump(key);
			notify();
		},
		() => undefined,
	);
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

// A draft started here holds `baseVersion`, unless the network's draft already holds
// series, whose base it then shares.
export function updateDraft(
	project: string,
	network: string,
	baseVersion: string,
	edit: (draft: Draft) => Draft,
): void {
	const key = draftKey(project, network);
	const held = loaded.get(key);
	if (held !== undefined) {
		const prev =
			componentPart(held.record) ??
			emptyDraft(held.record?.baseVersion ?? baseVersion);
		if (edit(prev) === prev) return;
	}
	change(key, (current) =>
		withComponents(
			current,
			edit(
				componentPart(current) ??
					emptyDraft(current?.baseVersion ?? baseVersion),
			),
		),
	);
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

// Resolves once every write begun so far has been stored or refused.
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
	behind.clear();
	bare.clear();
	asked.clear();
	rebases.clear();
	discarded.clear();
	unread.clear();
	unreadEdits.clear();
	warnedUnstored = false;
	warnedLarge = false;
}
