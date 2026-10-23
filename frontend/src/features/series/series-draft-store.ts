import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { changedSeries, isSeriesDraft, type SeriesDraft } from "./series-draft";

// IndexedDB rather than localStorage: a draft can hold a year of edits per column,
// past localStorage's few megabytes.
const DATABASE = "composer";
const STORE = "series-drafts";

export interface LoadedDraft {
	draft: SeriesDraft | undefined;
}

const loaded = new Map<string, LoadedDraft>();
const loading = new Set<string>();
const listeners = new Set<() => void>();
const revisions = new Map<string, number>();
let opened: Promise<IDBDatabase> | undefined;
let warned = false;
// Reads queue behind writes, so a page loaded after an edit reads the edit.
let queue: Promise<unknown> = Promise.resolve();

const keyOf = (project: string, network: string) => `${project}/${network}`;

function database(): Promise<IDBDatabase> {
	opened ??= new Promise((resolve, reject) => {
		const request = indexedDB.open(DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	return opened;
}

function run<T>(
	mode: IDBTransactionMode,
	act: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	const next = queue.then(async () => {
		const db = await database();
		// A write is stored only once its transaction completes: a full disk
		// usually shows as an abort after the request has succeeded.
		return new Promise<T>((resolve, reject) => {
			const transaction = db.transaction(STORE, mode);
			const request = act(transaction.objectStore(STORE));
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

function load(key: string) {
	if (loading.has(key)) {
		return;
	}
	loading.add(key);
	// A draft that does not parse is dropped rather than half-read.
	run<unknown>("readonly", (store) => store.get(key))
		.then((value) => (isSeriesDraft(value) ? value : undefined))
		.catch(() => undefined)
		.then((draft) => {
			loading.delete(key);
			if (!loaded.has(key)) {
				loaded.set(key, { draft });
				notify();
			}
		});
}

// Undefined until the stored draft has been read.
function readLoaded(key: string): LoadedDraft | undefined {
	const entry = loaded.get(key);
	if (entry === undefined) {
		load(key);
	}
	return entry;
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useSeriesDraft(
	project: string,
	network: string,
): LoadedDraft | undefined {
	const key = keyOf(project, network);
	return useSyncExternalStore(subscribe, () => readLoaded(key));
}

export function readSeriesDraft(
	project: string,
	network: string,
): LoadedDraft | undefined {
	return readLoaded(keyOf(project, network));
}

export function loadSeriesDraft(
	project: string,
	network: string,
): Promise<SeriesDraft | undefined> {
	const key = keyOf(project, network);
	return new Promise((resolve) => {
		const settle = () => {
			const entry = loaded.get(key);
			if (entry !== undefined) {
				listeners.delete(settle);
				resolve(entry.draft);
			}
		};
		listeners.add(settle);
		readLoaded(key);
		settle();
	});
}

function warnUnstored() {
	if (warned) {
		return;
	}
	warned = true;
	toast.warning("This browser would not store your edits.", {
		description:
			"They are kept in this tab only and will be lost if the page reloads. Save them soon.",
	});
}

// A write the browser refuses leaves the draft in memory, lost on reload, and warns
// once per page load.
export function writeSeriesDraft(
	project: string,
	network: string,
	draft: SeriesDraft | undefined,
): void {
	const key = keyOf(project, network);
	const kept = changedSeries(draft).length === 0 ? undefined : draft;
	loaded.set(key, { draft: kept });
	revisions.set(key, (revisions.get(key) ?? 0) + 1);
	notify();
	const saved =
		kept === undefined
			? run("readwrite", (store) => store.delete(key))
			: run("readwrite", (store) => store.put(kept, key));
	saved.catch(warnUnstored);
}

// Changes on every write, even one that leaves the draft as it was, so a caller can
// tell its own write from a later one.
export const seriesDraftRevision = (project: string, network: string): number =>
	revisions.get(keyOf(project, network)) ?? 0;

export function editSeriesDraft(
	project: string,
	network: string,
	edit: (draft: SeriesDraft | undefined) => SeriesDraft | undefined,
): void {
	writeSeriesDraft(
		project,
		network,
		edit(loaded.get(keyOf(project, network))?.draft),
	);
}

// A page load starts with nothing read; tests call this to read the store again.
export function forgetLoadedSeriesDrafts(): void {
	loaded.clear();
	warned = false;
}
