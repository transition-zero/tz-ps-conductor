// jsdom has no IndexedDB. This answers the calls the app makes (open with an upgrade
// to a higher version, get, put and delete by key in one object store per transaction)
// asynchronously, as a browser does, and keeps values structured-cloned. Clearing
// empties every store, as a fresh profile would, while an open database stays usable.
type Stores = Map<string, Map<IDBValidKey, unknown>>;
const databases = new Map<string, { version: number; stores: Stores }>();
const writes = { refuse: false, abort: false, refused: 0 };
// A write begun before a clear lands in the profile the clear replaced.
let epoch = 0;

interface FakeTransaction {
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
	setTimeout(() => {
		pending.result = answer();
		pending.onsuccess?.();
		setTimeout(() => {
			if (abortAtCommit) {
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

export function installIndexedDb(): void {
	globalThis.indexedDB = {
		open: (name: string, version = 1) => {
			const held = databaseNamed(name);
			const upgrade = version > held.version;
			held.version = Math.max(version, held.version);
			const opening: FakeRequest<ReturnType<typeof database>> = {
				result: database(held.stores),
				error: null,
				onsuccess: null,
				onerror: null,
				onupgradeneeded: null,
			};
			setTimeout(() => {
				if (upgrade) {
					opening.onupgradeneeded?.();
				}
				opening.onsuccess?.();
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
	writes.refuse = false;
	writes.abort = false;
	writes.refused = 0;
	for (const { stores } of databases.values()) {
		for (const store of stores.values()) {
			store.clear();
		}
	}
}
