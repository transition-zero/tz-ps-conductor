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
	withoutSaved,
} from "@/features/drafts/record";
import { toast } from "@/ui/toast";

// IndexedDB rather than localStorage: a draft can hold a year of edits per column,
// past localStorage's few megabytes. The database, its version and its stores are
// `frontend/`'s, which opens the same database: at a lower version its open fails,
// and it reads `series-drafts` and `meta` without creating them at this version.
const DATABASE = "conductor";
const VERSION = 4;
export const DRAFT_STORE = "drafts";
const STAMPS = "stamp";
const STORES = [DRAFT_STORE, "series-drafts", "meta"];
const CHANNEL = "conductor.drafts";
const BLOCKED = "conductor.drafts.blocked";

// About 50 MB of a tab's memory as text cells, 16 MB as whole series.
const DRAFT_VALUE_CAP = 2_000_000;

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
const unsettled = new Set<Promise<boolean>>();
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

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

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

// A record that does not parse is dropped rather than half-read.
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
			setStamp(key, stampOf(record));
			loaded.set(key, { record });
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

function setStamp(key: string, stamp: string | undefined) {
	if (stamp === undefined) {
		stamps.delete(key);
	} else {
		stamps.set(key, stamp);
	}
}

// A write `shownWhenStored` leaves the draft as it was on screen until it settles, so
// nothing shows a change a reload would undo.
function store(
	key: string,
	record: DraftRecord | undefined,
	next: Change,
	shownWhenStored: boolean,
): Promise<boolean> {
	const held = loaded.get(key)?.record;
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
	const saved = run(DRAFT_STORE, "readwrite", (store) => {
		const put = () => {
			if (written === undefined) {
				store.delete(key);
			} else {
				store.put({ ...written, stamp }, key);
			}
		};
		const merge = () => {
			const read = store.get(key);
			read.onsuccess = () => {
				const theirs = stampOf(read.result);
				// `frontend/`'s migration stores a record with no stamp.
				if (
					!unstored.has(key) &&
					(behind.has(key) ||
						theirs !== stamps.get(key) ||
						(theirs === undefined &&
							read.result !== undefined &&
							held === undefined))
				) {
					behind.add(key);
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
		const found = store.index(STAMPS).getKey(resting);
		found.onsuccess = () => {
			if (found.result === key) {
				put();
			} else {
				merge();
			}
		};
		return found;
	});
	return saved.then(
		() => {
			unstored.delete(key);
			setStamp(key, written === undefined ? undefined : stamp);
			if ((behind.has(key) || shownWhenStored) && writes.get(key) === count) {
				behind.delete(key);
				loaded.set(key, { record: written });
				notify();
			}
			listen().postMessage(key);
			return true;
		},
		() => {
			unstored.add(key);
			warnUnstored();
			if (shownWhenStored && writes.get(key) === count) {
				loaded.set(key, { record });
				notify();
			}
			return false;
		},
	);
}

// A write before the stored draft has been read waits for it, so it cannot drop it.
// Resolves once the write has settled, to whether it was stored.
function change(
	key: string,
	next: Change,
	shownWhenStored = false,
): Promise<boolean> {
	const apply = () =>
		store(key, next(loaded.get(key)?.record), next, shownWhenStored);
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

function holdUnload(write: Promise<boolean>): Promise<boolean> {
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
			if (writes.get(key) !== before) {
				return;
			}
			behind.delete(key);
			setStamp(key, stampOf(value));
			loaded.set(key, { record: isDraftRecord(value) ? value : undefined });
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

// Undefined until the draft has been read.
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
	change(draftKey(project, network), (current) =>
		withComponents(
			current,
			edit(
				componentPart(current) ??
					emptyDraft(current?.baseVersion ?? baseVersion),
			),
		),
	);
}

// Resolves once the emptied draft is stored, or refused, to whether it was stored.
export function discardDraft(
	project: string,
	network: string,
): Promise<boolean> {
	return change(draftKey(project, network), () => undefined, true);
}

// Takes out of the draft what the save of `saved` sent, keeping what another tab
// added while it was in flight.
export function clearSaved(
	project: string,
	network: string,
	saved: DraftRecord,
): Promise<boolean> {
	return change(
		draftKey(project, network),
		(current) => withoutSaved(current, saved),
		true,
	);
}

// Writes `to` only over `from`, the record a Re-apply was planned on. Another tab's
// edit since then is kept instead ("changed"). A write the browser refuses leaves
// `from` in place, here as well as stored.
export async function replaceDraft(
	project: string,
	network: string,
	from: DraftRecord,
	to: DraftRecord | undefined,
): Promise<"stored" | "changed" | "refused"> {
	const key = draftKey(project, network);
	let replaced = false;
	const stored = await change(
		key,
		(current) => {
			replaced = current === from;
			return replaced ? to : current;
		},
		true,
	);
	if (!replaced) return "changed";
	if (stored) return "stored";
	if (loaded.get(key)?.record === to) {
		loaded.set(key, { record: from });
		notify();
	}
	return "refused";
}

// Moves a network's draft, both parts on the versions they were drafted on, to its
// new name. A draft the new name already holds is kept ("kept"), and the old name's
// then stays put.
export async function moveDraft(
	project: string,
	from: string,
	to: string,
): Promise<"moved" | "kept" | "none"> {
	const source = draftKey(project, from);
	const target = draftKey(project, to);
	await Promise.all([load(source), load(target)]);
	const moving = loaded.get(source)?.record;
	if (moving === undefined) return "none";
	if (loaded.get(target)?.record !== undefined) return "kept";
	// Another tab can store a draft under the new name before this write lands; the
	// change then runs again on it, so whether the draft moved is known only after.
	let moved = false;
	const stored = await change(
		target,
		(current) => {
			moved = current === undefined;
			return current ?? moving;
		},
		true,
	);
	if (!moved) return "kept";
	if (stored) {
		// A record other than the one moved is another tab's edit, and stays.
		await change(
			source,
			(current) => (current === moving ? undefined : current),
			true,
		);
	}
	return "moved";
}

function restsOnParent(record: DraftRecord | undefined, parent: string) {
	return (
		componentPart(record)?.baseVersion === parent ||
		seriesPart(record)?.baseVersion === parent
	);
}

function followed(
	record: DraftRecord | undefined,
	parent: string,
	to: string,
): DraftRecord | undefined {
	if (!restsOnParent(record, parent)) {
		return record;
	}
	const component = componentPart(record);
	const series = seriesPart(record);
	const follow = (base: string) => (base === parent ? to : base);
	return recordOf(
		component && { ...component, baseVersion: follow(component.baseVersion) },
		series && { ...series, baseVersion: follow(series.baseVersion) },
	);
}

async function holdsStored(key: string): Promise<boolean> {
	const resting = stamps.get(key);
	if (resting === undefined) {
		return false;
	}
	const found = await run<IDBValidKey | undefined>(
		DRAFT_STORE,
		"readonly",
		(store) => store.index(STAMPS).getKey(resting),
	).catch(() => undefined);
	return found === key;
}

// Moves each part of the draft that rests on the version's parent onto the version,
// for a write that cannot clash with the draft's entries. `replaced` is the version
// the write's If-Match named; it stands in for the parent on storage that keeps no
// history, whose versions have none. Awaits the write, so the move is stored before
// the caller refetches the network or reports the save.
export async function followVersion(
	project: string,
	network: string,
	replaced: string | null | undefined,
	version: { version_id: string; parent_version_id?: string | null },
): Promise<void> {
	const key = draftKey(project, network);
	await load(key);
	const to = version.version_id;
	const parent = version.parent_version_id ?? replaced;
	if (parent == null) {
		return;
	}
	const record = loaded.get(key)?.record;
	// Unless the stored record is the one this tab holds, the write still runs: it
	// reads the stored record, which may hold another tab's draft whose message has
	// not arrived.
	if (
		record !== undefined &&
		!restsOnParent(record, parent) &&
		(await holdsStored(key))
	) {
		return;
	}
	await change(key, (current) => followed(current, parent, to), true);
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
	warnedUnstored = false;
	warnedLarge = false;
}
