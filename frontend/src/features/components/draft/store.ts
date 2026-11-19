import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
	isSeriesDraft,
	type SeriesDraft,
} from "#/features/series/series-draft";
import { formatCount } from "#/lib/format-number";
import { type Draft, emptyDraft } from "./draft";
import {
	componentPart,
	type DraftRecord,
	followCreates,
	isDraft,
	isDraftRecord,
	recordOf,
	rememberParts,
	seriesPart,
	valueCount,
	withoutSaved,
} from "./record";

// IndexedDB rather than localStorage: a draft can hold a year of edits per column,
// past localStorage's few megabytes.
const DATABASE = "conductor";
const VERSION = 4;
// Earlier builds kept the drafts here at version 3. Opening it at 4 closes their
// connections and fails their later opens, so they cannot write after the copy.
const OLD_DATABASE = "composer";
const OLD_VERSION = 4;
export const DRAFT_STORE = "drafts";
const STAMPS = "stamp";
const OLD_SERIES_STORE = "series-drafts";
const STORES = [DRAFT_STORE, OLD_SERIES_STORE];
// Holds MOVED once the old drafts are copied, so a copy left in the old database by a
// failed clear is not copied again over a draft since saved or discarded.
const META_STORE = "meta";
const MOVED = "moved";
const CHANNEL = "conductor.drafts";
const BLOCKED = "conductor.drafts.blocked";

// About 50 MB of a tab's memory as text cells, 16 MB as whole series.
export const DRAFT_VALUE_CAP = 2_000_000;

export const draftKey = (project: string, network: string) =>
	`${project}/${network}`;
const oldComponentKey = (key: string) => `composer.draft.${key}`;

const loaded = new Map<string, { record: DraftRecord | undefined }>();
const loading = new Map<string, Promise<void>>();
// Drafts the browser refused to store; another tab's draft does not replace them.
const unstored = new Set<string>();
// Drafts whose old entries outlived their migration. A later load would migrate them
// again over a saved or discarded draft, so the next stored write removes them.
const unmigrated = new Set<string>();
const revisions = new Map<string, number>();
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

function open(
	name: string,
	version: number,
	upgrade: (request: IDBOpenDBRequest) => void,
): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(name, version);
		request.onupgradeneeded = () => upgrade(request);
		// The open waits, rather than fails, so a draft is not read as absent; it goes
		// on once the older tab closes.
		request.onblocked = () => {
			toast.warning("Close Conductor's other tabs to load your drafts.", {
				id: BLOCKED,
				description: "A tab opened before an update holds them.",
				duration: Number.POSITIVE_INFINITY,
				dismissible: false,
			});
		};
		request.onsuccess = () => {
			toast.dismiss(BLOCKED);
			resolve(request.result);
		};
		request.onerror = () => reject(request.error);
	});
}

function createStores(request: IDBOpenDBRequest, stores = STORES) {
	for (const store of stores) {
		if (!request.result.objectStoreNames.contains(store)) {
			request.result.createObjectStore(store);
		}
	}
}

function transact(
	db: IDBDatabase,
	stores: string[],
	mode: IDBTransactionMode,
	act: (transaction: IDBTransaction) => void,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const transaction = db.transaction(stores, mode);
		act(transaction);
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error);
		transaction.onerror = () => reject(transaction.error);
	});
}

// Empties the old database rather than deleting it: once deleted, an old tab creates
// it afresh at version 3 and writes drafts this build never reads. A failed copy leaves
// it as it was, and the next load copies it again. A failed clear after the copy is not
// an error: MOVED stops the next load copying again, and that load clears it.
async function moveOldDrafts(db: IDBDatabase): Promise<void> {
	const old = await open(OLD_DATABASE, OLD_VERSION, (request) =>
		createStores(request),
	);
	try {
		const held: { store: string; keys: IDBValidKey[]; values: unknown[] }[] =
			[];
		await transact(old, STORES, "readonly", (transaction) => {
			for (const name of STORES) {
				const store = transaction.objectStore(name);
				const keys = store.getAllKeys();
				const values = store.getAll();
				values.onsuccess = () =>
					held.push({ store: name, keys: keys.result, values: values.result });
			}
		});
		if (held.every(({ keys }) => keys.length === 0)) {
			return;
		}
		// A record already here is newer than the old one, and is kept.
		await transact(db, [...STORES, META_STORE], "readwrite", (transaction) => {
			const meta = transaction.objectStore(META_STORE);
			const moved = meta.getKey(MOVED);
			moved.onsuccess = () => {
				if (moved.result !== undefined) {
					return;
				}
				meta.put(true, MOVED);
				for (const { store: name, keys, values } of held) {
					const store = transaction.objectStore(name);
					keys.forEach((key, index) => {
						const found = store.getKey(key);
						found.onsuccess = () => {
							if (found.result === undefined) {
								store.put(values[index], key);
							}
						};
					});
				}
			};
		});
		await transact(old, STORES, "readwrite", (transaction) => {
			for (const name of STORES) {
				transaction.objectStore(name).clear();
			}
		}).catch(() => undefined);
	} finally {
		old.close();
	}
}

function database(): Promise<IDBDatabase> {
	opened ??= open(DATABASE, VERSION, (request) => {
		createStores(request, [...STORES, META_STORE]);
		const drafts = request.transaction?.objectStore(DRAFT_STORE);
		if (drafts !== undefined && !drafts.indexNames.contains(STAMPS)) {
			drafts.createIndex(STAMPS, "stamp");
		}
	}).then(async (db) => {
		// Without this a later build's upgrade waits until this tab closes.
		db.onversionchange = () => {
			db.close();
			opened = undefined;
		};
		// A failed copy refuses every write until a later load copies it, so no draft
		// is stored over one not yet copied, which the copy would then keep.
		try {
			await moveOldDrafts(db);
		} catch (error) {
			db.close();
			throw error;
		}
		return db;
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

const bump = (key: string) => revisions.set(key, (revisions.get(key) ?? 0) + 1);

function warnUnstored() {
	if (warnedUnstored) {
		return;
	}
	warnedUnstored = true;
	toast.warning("This browser would not store your draft.", {
		description:
			"It is kept in this tab only and will be lost if the page reloads. Save it soon.",
	});
}

function warnIfLarge(record: DraftRecord | undefined) {
	if (warnedLarge || valueCount(record) <= DRAFT_VALUE_CAP) {
		return;
	}
	warnedLarge = true;
	toast.warning(
		`This draft holds over ${formatCount(DRAFT_VALUE_CAP)} values.`,
		{ description: "A larger draft can slow this tab. Save it soon." },
	);
}

function readOldComponentDraft(key: string): Draft | undefined {
	try {
		const raw = localStorage.getItem(oldComponentKey(key));
		const value: unknown = raw === null ? undefined : JSON.parse(raw);
		return isDraft(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

// The drafts kept before one record held both: the components in localStorage and the
// series in IndexedDB. Each is removed once the record holding it is stored.
async function migrate(key: string): Promise<DraftRecord | undefined> {
	const component = readOldComponentDraft(key);
	const series = await run<unknown>(OLD_SERIES_STORE, "readonly", (store) =>
		store.get(key),
	)
		.then((value) => (isSeriesDraft(value) ? value : undefined))
		.catch(() => undefined);
	const record = recordOf(component, series);
	if (record === undefined) {
		return undefined;
	}
	try {
		await run(DRAFT_STORE, "readwrite", (store) => store.put(record, key));
	} catch {
		unstored.add(key);
		unmigrated.add(key);
		warnUnstored();
		return record;
	}
	await removeOldDrafts(key);
	return record;
}

async function removeOldDrafts(key: string): Promise<void> {
	try {
		localStorage.removeItem(oldComponentKey(key));
		await run(OLD_SERIES_STORE, "readwrite", (store) => store.delete(key));
		unmigrated.delete(key);
	} catch {
		unmigrated.add(key);
	}
}

// A record that does not parse is dropped rather than half-read.
async function readStored(key: string): Promise<DraftRecord | undefined> {
	const value = await run<unknown>(DRAFT_STORE, "readonly", (store) =>
		store.get(key),
	).catch(() => undefined);
	if (value !== undefined) {
		return isDraftRecord(value) ? value : undefined;
	}
	return migrate(key);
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
				// A migration stores a record with no stamp, maybe in another tab.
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
				bump(key);
				notify();
			}
			listen().postMessage(key);
			return unmigrated.has(key) ? removeOldDrafts(key).then(() => true) : true;
		},
		() => {
			unstored.add(key);
			warnUnstored();
			if (shownWhenStored && writes.get(key) === count) {
				loaded.set(key, { record });
				bump(key);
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
	isComponentWrite: boolean,
	shownWhenStored = false,
): Promise<boolean> {
	const apply = () => {
		if (isComponentWrite) {
			bump(key);
		}
		return store(key, next(loaded.get(key)?.record), next, shownWhenStored);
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

// Resolves once the network's draft has been read, for a loader to wait on.
export async function loadDraft(
	project: string,
	network: string,
): Promise<Draft | undefined> {
	const key = draftKey(project, network);
	await load(key);
	return componentPart(loaded.get(key)?.record);
}

// Undefined until the draft has been read; a page's loader waits on `loadDraft`.
export function readDraft(project: string, network: string): Draft | undefined {
	return componentPart(readLoaded(draftKey(project, network))?.record);
}

// Changes on every component write, and on a draft another tab wrote, even one that
// leaves the draft as it was, so a caller can tell its own write from a later one.
export const draftRevision = (project: string, network: string): number =>
	revisions.get(draftKey(project, network)) ?? 0;

// Only a Re-apply, which writes the whole record, moves the series onto another base.
function withComponents(
	current: DraftRecord | undefined,
	draft: Draft | undefined,
): DraftRecord | undefined {
	const next = followCreates(current, recordOf(draft, seriesPart(current)));
	rememberParts(next, draft, undefined);
	return next;
}

export function writeDraft(
	project: string,
	network: string,
	draft: Draft | undefined,
): void {
	change(
		draftKey(project, network),
		(current) => withComponents(current, draft),
		true,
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
	change(
		draftKey(project, network),
		(current) =>
			withComponents(
				current,
				edit(
					componentPart(current) ??
						emptyDraft(current?.baseVersion ?? baseVersion),
				),
			),
		true,
	);
}

// Moves a network's draft to its new name, unless that name already holds one.
// `rebase` maps each part's base onto the version it now rests on.
export async function moveDraft(
	project: string,
	from: string,
	to: string,
	rebase: (version: string) => string,
): Promise<void> {
	const source = draftKey(project, from);
	const target = draftKey(project, to);
	await Promise.all([load(source), load(target)]);
	const moving = loaded.get(source)?.record;
	if (moving === undefined || loaded.get(target)?.record !== undefined) {
		return;
	}
	const component = componentPart(moving);
	const series = seriesPart(moving);
	// Another tab can store a draft under the new name before this write lands; the
	// change then runs again on it, so whether the draft moved is known only after.
	let moved = false;
	const stored = await change(
		target,
		(current) => {
			moved = current === undefined;
			return (
				current ??
				recordOf(
					component && {
						...component,
						baseVersion: rebase(component.baseVersion),
					},
					series && { ...series, baseVersion: rebase(series.baseVersion) },
				)
			);
		},
		true,
	);
	if (moved && stored) {
		// A record other than the one moved is another tab's edit, and stays.
		change(
			source,
			(current) => (current === moving ? undefined : current),
			true,
		);
	}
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

// The whole draft, both parts, or undefined while it is read and when it is empty.
export function readDraftRecord(
	project: string,
	network: string,
): DraftRecord | undefined {
	return readLoaded(draftKey(project, network))?.record;
}

export function useDraftRecord(
	project: string,
	network: string,
): DraftRecord | undefined {
	return useSyncExternalStore(subscribeDrafts, () =>
		readDraftRecord(project, network),
	);
}

export function writeDraftRecord(
	project: string,
	network: string,
	record: DraftRecord | undefined,
): void {
	change(draftKey(project, network), () => record, true);
}

// Resolves once the emptied draft is stored, or refused, to whether it was stored.
export function discardDraft(
	project: string,
	network: string,
): Promise<boolean> {
	return change(draftKey(project, network), () => undefined, true, true);
}

export function clearSaved(
	project: string,
	network: string,
	saved: DraftRecord,
): void {
	change(
		draftKey(project, network),
		(current) => withoutSaved(current, saved),
		true,
	);
}

export interface LoadedDraft {
	draft: SeriesDraft | undefined;
}

const NO_SERIES: LoadedDraft = { draft: undefined };
const seriesLoaded = new WeakMap<SeriesDraft, LoadedDraft>();

function loadedSeries(key: string): LoadedDraft | undefined {
	const entry = readLoaded(key);
	if (entry === undefined) {
		return undefined;
	}
	const draft = seriesPart(entry.record);
	if (draft === undefined) {
		return NO_SERIES;
	}
	const known = seriesLoaded.get(draft);
	if (known !== undefined) {
		return known;
	}
	const fresh = { draft };
	seriesLoaded.set(draft, fresh);
	return fresh;
}

// Undefined while the draft is read, which a page shows as loading.
export function useSeriesDraft(
	project: string,
	network: string,
): LoadedDraft | undefined {
	const key = draftKey(project, network);
	return useSyncExternalStore(subscribeDrafts, () => loadedSeries(key));
}

export function readSeriesDraft(
	project: string,
	network: string,
): LoadedDraft | undefined {
	return loadedSeries(draftKey(project, network));
}

export async function loadSeriesDraft(
	project: string,
	network: string,
): Promise<SeriesDraft | undefined> {
	const key = draftKey(project, network);
	await load(key);
	return seriesPart(loaded.get(key)?.record);
}

export function writeSeriesDraft(
	project: string,
	network: string,
	draft: SeriesDraft | undefined,
): void {
	editSeriesDraft(project, network, () => draft);
}

// A write the browser refuses leaves the draft in memory, lost on reload, and warns
// once per page load.
export function editSeriesDraft(
	project: string,
	network: string,
	edit: (draft: SeriesDraft | undefined) => SeriesDraft | undefined,
): void {
	change(
		draftKey(project, network),
		(current) => {
			const draft = edit(seriesPart(current));
			const next = recordOf(componentPart(current), draft);
			rememberParts(next, componentPart(current), draft);
			return next;
		},
		false,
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
	unmigrated.clear();
	stamps.clear();
	behind.clear();
	warnedUnstored = false;
	warnedLarge = false;
}
