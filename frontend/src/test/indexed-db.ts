// jsdom has no IndexedDB. This answers the calls the app makes (open with an upgrade
// to a higher version, blocked while another tab holds an older one open, get, put and
// delete by key in one object store per transaction)
// asynchronously, as a browser does, and keeps values structured-cloned. Clearing
// empties every store, as a fresh profile would, while an open database stays usable.
type Stores = Map<string, Map<IDBValidKey, unknown>>;
const databases = new Map<string, { version: number; stores: Stores }>();
const writes = { refuse: false, abort: false, refused: 0 };
// A write begun before a clear lands in the profile the clear replaced.
let epoch = 0;
// The upgrades waiting for another tab to close its connection.
let held: (() => void)[] | undefined;

// A transaction commits once its last request has answered, as a browser's does once
// no request is left to make another.
interface FakeTransaction {
	pending: number;
	abortAtCommit: boolean;
	ended: boolean;
	error: DOMException | null;
	oncomplete: (() => void) | null;
	onabort: (() => void) | null;
	onerror: (() => void) | null;
}

interface FakeRequest<T> {
	result: T;
	error: DOMException | null;
	onsuccess: (() => void) | null;
	onerror: (() => void) | null;
	onupgradeneeded?: (() => void) | null;
	onblocked?: (() => void) | null;
}

function request<T>(
	transaction: FakeTransaction,
	answer: () => T,
	abortAtCommit = false,
): FakeRequest<T> {
	const pending: FakeRequest<T> = {
		result: undefined as T,
		error: null,
		onsuccess: null,
		onerror: null,
	};
	transaction.pending += 1;
	transaction.abortAtCommit ||= abortAtCommit;
	setTimeout(() => {
		if (transaction.ended) {
			return;
		}
		pending.result = answer();
		pending.onsuccess?.();
		transaction.pending -= 1;
		if (transaction.pending > 0) {
			return;
		}
		setTimeout(() => {
			if (transaction.ended) {
				return;
			}
			transaction.ended = true;
			if (transaction.abortAtCommit) {
				writes.refused += 1;
				transaction.error = new DOMException(
					"Quota exceeded",
					"QuotaExceededError",
				);
				transaction.onabort?.();
			} else {
				transaction.oncomplete?.();
			}
		});
	});
	return pending;
}

// As a browser over its quota, or in a private window that keeps no storage, does.
function refusal<T>(transaction: FakeTransaction): FakeRequest<T> {
	const pending: FakeRequest<T> = {
		result: undefined as T,
		error: null,
		onsuccess: null,
		onerror: null,
	};
	transaction.ended = true;
	setTimeout(() => {
		writes.refused += 1;
		pending.error = new DOMException("Quota exceeded", "QuotaExceededError");
		pending.onerror?.();
		transaction.error = pending.error;
		transaction.onerror?.();
		transaction.onabort?.();
	});
	return pending;
}

function database(stores: Stores) {
	return {
		objectStoreNames: { contains: (name: string) => stores.has(name) },
		createObjectStore: (name: string) => {
			stores.set(name, new Map());
		},
		transaction: (name: string) => {
			const begun = epoch;
			const transaction: FakeTransaction & { objectStore: () => unknown } = {
				pending: 0,
				abortAtCommit: false,
				ended: false,
				error: null,
				oncomplete: null,
				onabort: null,
				onerror: null,
				objectStore: () => {
					const store = stores.get(name);
					if (store === undefined) {
						throw new DOMException(`No store ${name}`, "NotFoundError");
					}
					return {
						get: (key: IDBValidKey) =>
							request(transaction, () => structuredClone(store.get(key))),
						put: (value: unknown, key: IDBValidKey) =>
							writes.refuse
								? refusal(transaction)
								: request(
										transaction,
										() => {
											if (begun === epoch) {
												store.set(key, structuredClone(value));
											}
											return key;
										},
										writes.abort,
									),
						delete: (key: IDBValidKey) =>
							writes.refuse
								? refusal(transaction)
								: request(
										transaction,
										() => {
											if (begun === epoch) {
												store.delete(key);
											}
										},
										writes.abort,
									),
					};
				},
			};
			return transaction;
		},
		close: () => {},
	};
}

function databaseNamed(name: string) {
	const held = databases.get(name) ?? { version: 0, stores: new Map() };
	databases.set(name, held);
	return held;
}

// As a page that was open before would have left it.
export function storeInIndexedDb(
	name: string,
	store: string,
	key: IDBValidKey,
	value: unknown,
): void {
	const { stores } = databaseNamed(name);
	const held = stores.get(store) ?? new Map();
	stores.set(store, held);
	held.set(key, structuredClone(value));
}

export function storedInIndexedDb(
	name: string,
	store: string,
	key: IDBValidKey,
): unknown {
	return structuredClone(databases.get(name)?.stores.get(store)?.get(key));
}

// As a tab from an earlier build does, which never closes its connection for an
// upgrade. Returns that tab's close.
export function openInAnotherTab(name: string, version: number): () => void {
	databaseNamed(name).version = version;
	const waiting: (() => void)[] = [];
	held = waiting;
	return () => {
		held = undefined;
		for (const upgrade of waiting) {
			upgrade();
		}
	};
}

export function installIndexedDb(): void {
	globalThis.indexedDB = {
		open: (name: string, version = 1) => {
			const named = databaseNamed(name);
			const upgrade = version > named.version;
			named.version = Math.max(version, named.version);
			const opening: FakeRequest<ReturnType<typeof database>> = {
				result: database(named.stores),
				error: null,
				onsuccess: null,
				onerror: null,
				onupgradeneeded: null,
				onblocked: null,
			};
			const finish = () => {
				if (upgrade) {
					opening.onupgradeneeded?.();
				}
				opening.onsuccess?.();
			};
			const blocking = upgrade ? held : undefined;
			setTimeout(() => {
				if (blocking === undefined) {
					finish();
					return;
				}
				opening.onblocked?.();
				blocking.push(() => setTimeout(finish));
			});
			return opening;
		},
	} as unknown as IDBFactory;
}

export function refuseIndexedDbWrites(): void {
	writes.refuse = true;
}

// As a browser over its quota usually does: the request succeeds and the
// transaction aborts at commit.
export function abortIndexedDbCommits(): void {
	writes.abort = true;
}

export function refusedIndexedDbWrites(): number {
	return writes.refused;
}

export function clearIndexedDb(): void {
	epoch += 1;
	held = undefined;
	writes.refuse = false;
	writes.abort = false;
	writes.refused = 0;
	for (const { stores } of databases.values()) {
		for (const store of stores.values()) {
			store.clear();
		}
	}
}
