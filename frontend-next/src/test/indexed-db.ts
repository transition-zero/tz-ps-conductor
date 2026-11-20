// jsdom has no IndexedDB. This answers the calls the draft store makes (open with an
// upgrade; get, getKey, put and delete in a transaction over one store; an index's
// getKey) asynchronously, as a browser does, and keeps values structured-cloned.
// Clearing empties every store, as a fresh profile would, while an open database stays
// usable.
type Store = Map<IDBValidKey, unknown>;
interface Named {
	version: number;
	stores: Map<string, Store>;
	// Each store's indexes, by name, to the key path each reads.
	indexes: Map<string, Map<string, string>>;
}
// A test may switch to fake timers; a request queued under them would never answer once
// real timers are back, and draftsSettled would wait for ever.
const realTimeout = globalThis.setTimeout.bind(globalThis);

const databases = new Map<string, Named>();
// A write begun before a clear lands in the profile the clear replaced.
let epoch = 0;
// While set, a transaction that writes aborts, as on a full disk.
let refusing = false;

export function refuseIndexedDbWrites(refuse: boolean): void {
	refusing = refuse;
}

interface FakeRequest<T> {
	result: T;
	error: DOMException | null;
	onsuccess: (() => void) | null;
	onerror: (() => void) | null;
}

// A transaction commits once its last request has answered.
interface FakeTransaction {
	pending: number;
	oncomplete: (() => void) | null;
	onabort: (() => void) | null;
	onerror: (() => void) | null;
	error: DOMException | null;
}

function request<T>(
	transaction: FakeTransaction,
	answer: () => T,
): FakeRequest<T> {
	const pending: FakeRequest<T> = {
		result: undefined as T,
		error: null,
		onsuccess: null,
		onerror: null,
	};
	transaction.pending += 1;
	realTimeout(() => {
		pending.result = answer();
		pending.onsuccess?.();
		transaction.pending -= 1;
		if (transaction.pending === 0) {
			realTimeout(() =>
				transaction.error === null
					? transaction.oncomplete?.()
					: transaction.onabort?.(),
			);
		}
	});
	return pending;
}

function indexing(named: Named, name: string) {
	const held = named.indexes.get(name) ?? new Map<string, string>();
	named.indexes.set(name, held);
	return {
		indexNames: { contains: (index: string) => held.has(index) },
		createIndex: (index: string, keyPath: string) => {
			held.set(index, keyPath);
		},
	};
}

function objectStore(named: Named, transaction: FakeTransaction, name: string) {
	const store = named.stores.get(name);
	if (store === undefined) {
		throw new DOMException(`No store ${name}`, "NotFoundError");
	}
	const begun = epoch;
	const write = (act: () => void) => {
		if (refusing) {
			transaction.error = new DOMException("Full", "QuotaExceededError");
		}
		return () => {
			if (begun === epoch && transaction.error === null) act();
		};
	};
	return {
		...indexing(named, name),
		get: (key: IDBValidKey) =>
			request(transaction, () => structuredClone(store.get(key))),
		getKey: (key: IDBValidKey) =>
			request(transaction, () => (store.has(key) ? key : undefined)),
		put: (value: unknown, key: IDBValidKey) =>
			request(
				transaction,
				write(() => store.set(key, structuredClone(value))),
			),
		delete: (key: IDBValidKey) =>
			request(
				transaction,
				write(() => store.delete(key)),
			),
		index: (index: string) => {
			const keyPath = named.indexes.get(name)?.get(index);
			if (keyPath === undefined) {
				throw new DOMException(`No index ${index}`, "NotFoundError");
			}
			return {
				getKey: (query: unknown) =>
					request(transaction, () => {
						for (const [key, value] of store) {
							if (
								typeof value === "object" &&
								value !== null &&
								(value as Record<string, unknown>)[keyPath] === query
							) {
								return key;
							}
						}
						return undefined;
					}),
			};
		},
	};
}

function connect(named: Named) {
	return {
		onversionchange: null as (() => void) | null,
		objectStoreNames: {
			contains: (name: string) => named.stores.has(name),
		},
		createObjectStore: (name: string) => {
			named.stores.set(name, new Map());
		},
		transaction: () => {
			const transaction: FakeTransaction & {
				objectStore: (name: string) => unknown;
			} = {
				pending: 0,
				oncomplete: null,
				onabort: null,
				onerror: null,
				error: null,
				objectStore: (name: string) => objectStore(named, transaction, name),
			};
			return transaction;
		},
		close: () => {},
	};
}

function databaseNamed(name: string): Named {
	const held = databases.get(name) ?? {
		version: 0,
		stores: new Map(),
		indexes: new Map(),
	};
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
			const named = databaseNamed(name);
			const upgrade = version > named.version;
			named.version = Math.max(version, named.version);
			const opening = {
				result: connect(named),
				error: null,
				onsuccess: null as (() => void) | null,
				onerror: null,
				onupgradeneeded: null as (() => void) | null,
				onblocked: null,
				transaction: {
					objectStore: (store: string) => indexing(named, store),
				},
			};
			realTimeout(() => {
				if (upgrade) opening.onupgradeneeded?.();
				opening.onsuccess?.();
			});
			return opening;
		},
	} as unknown as IDBFactory;
}

export function clearIndexedDb(): void {
	epoch += 1;
	refusing = false;
	for (const { stores } of databases.values()) {
		for (const store of stores.values()) {
			store.clear();
		}
	}
}
