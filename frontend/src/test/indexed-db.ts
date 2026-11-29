// jsdom has no IndexedDB. This answers the calls the app makes (open with an upgrade
// to a higher version, which asks every open connection to close and is blocked while one
// stays open, and fails with a VersionError below the stored version; get, getKey, put,
// delete, getAll, getAllKeys and clear in a transaction over one or more stores; and an
// index's getKey)
// asynchronously, as a browser does, and keeps values structured-cloned. Clearing
// empties every store, as a fresh profile would, while an open database stays usable.
type Stores = Map<string, Map<IDBValidKey, unknown>>;
// Each store's indexes, by name, to the key path each reads.
type Indexes = Map<string, Map<string, string>>;
interface Connection {
	onversionchange: (() => void) | null;
	onclose: (() => void) | null;
	closed: boolean;
	close: () => void;
}
interface Named {
	version: number;
	stores: Stores;
	indexes: Indexes;
	connections: Set<Connection>;
	// Upgrades waiting for an open connection to close; each checks again on every close.
	closing: (() => void)[];
	// The upgrades waiting for another tab to close its connection.
	held: (() => void)[] | undefined;
	// Settles when the latest open has finished, so a later open waits behind it.
	turn: Promise<void>;
}
// A test may switch to fake timers; a request queued under them would never answer once
// real timers are back, and draftsSettled would wait for ever.
const realTimeout = globalThis.setTimeout.bind(globalThis);

const databases = new Map<string, Named>();
// `abort` names the database whose commits abort, or `true` for every database.
const writes: {
	refuse: boolean;
	abort: boolean | string;
	failOpens: boolean;
	failReads: boolean;
	refused: number;
	reads: number;
} = {
	refuse: false,
	abort: false,
	failOpens: false,
	failReads: false,
	refused: 0,
	reads: 0,
};
// A write begun before a clear lands in the profile the clear replaced.
let epoch = 0;
// While set, a read answers only after it resolves.
let readGate: Promise<void> | undefined;
// While set, a put or delete answers only after it resolves.
let writeGate: Promise<void> | undefined;
// While set, a key listing answers only after it resolves.
let keyGate: Promise<void> | undefined;
// Requests waiting on a gate.
const gated = new Set<object>();

// A transaction commits once its last request has answered, as a browser's does once
// no request is left to make another. An abort puts back each store it wrote to.
interface FakeTransaction {
	pending: number;
	abortAtCommit: boolean;
	ended: boolean;
	before: Map<Map<IDBValidKey, unknown>, Map<IDBValidKey, unknown>>;
	epoch: number;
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
	gate?: Promise<void>,
): FakeRequest<T> {
	const pending: FakeRequest<T> = {
		result: undefined as T,
		error: null,
		onsuccess: null,
		onerror: null,
	};
	transaction.pending += 1;
	transaction.abortAtCommit ||= abortAtCommit;
	const begin = (run: () => void) => {
		if (gate === undefined) {
			realTimeout(run);
			return;
		}
		gated.add(pending);
		void gate.then(() => {
			gated.delete(pending);
			realTimeout(run);
		});
	};
	begin(() => {
		if (transaction.ended) {
			return;
		}
		pending.result = answer();
		pending.onsuccess?.();
		transaction.pending -= 1;
		if (transaction.pending > 0) {
			return;
		}
		realTimeout(() => {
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
				rollBack(transaction);
				transaction.onabort?.();
			} else {
				transaction.oncomplete?.();
			}
		});
	});
	return pending;
}

// As a browser over its quota, or in a private window that keeps no storage, does.
function refusal<T>(
	transaction: FakeTransaction,
	error = new DOMException("Quota exceeded", "QuotaExceededError"),
): FakeRequest<T> {
	const pending: FakeRequest<T> = {
		result: undefined as T,
		error: null,
		onsuccess: null,
		onerror: null,
	};
	transaction.ended = true;
	realTimeout(() => {
		if (error.name === "QuotaExceededError") writes.refused += 1;
		pending.error = error;
		pending.onerror?.();
		transaction.error = pending.error;
		transaction.onerror?.();
		rollBack(transaction);
		transaction.onabort?.();
	});
	return pending;
}

function rollBack(transaction: FakeTransaction) {
	if (transaction.epoch !== epoch) {
		return;
	}
	for (const [store, before] of transaction.before) {
		store.clear();
		for (const [key, value] of before) {
			store.set(key, value);
		}
	}
}

function touch(transaction: FakeTransaction, store: Map<IDBValidKey, unknown>) {
	if (!transaction.before.has(store)) {
		transaction.before.set(store, new Map(store));
	}
}

function indexing(indexes: Indexes, name: string) {
	const held = indexes.get(name) ?? new Map<string, string>();
	indexes.set(name, held);
	return {
		indexNames: { contains: (index: string) => held.has(index) },
		createIndex: (index: string, keyPath: string) => {
			held.set(index, keyPath);
		},
	};
}

function connect(name: string, named: Named) {
	const { stores, indexes } = named;
	const aborts = () => writes.abort === true || writes.abort === name;
	const connection = {
		onversionchange: null as (() => void) | null,
		onclose: null as (() => void) | null,
		closed: false,
		objectStoreNames: { contains: (name: string) => stores.has(name) },
		createObjectStore: (name: string) => {
			stores.set(name, new Map());
		},
		transaction: (names: string | string[]) => {
			if (connection.closed) {
				throw new DOMException("The connection is closed", "InvalidStateError");
			}
			const begun = epoch;
			const scope = typeof names === "string" ? [names] : names;
			const transaction: FakeTransaction & {
				objectStore: (name: string) => unknown;
			} = {
				pending: 0,
				abortAtCommit: false,
				before: new Map(),
				epoch: begun,
				ended: false,
				error: null,
				oncomplete: null,
				onabort: null,
				onerror: null,
				objectStore: (name: string) => {
					const store = scope.includes(name) ? stores.get(name) : undefined;
					if (store === undefined) {
						throw new DOMException(`No store ${name}`, "NotFoundError");
					}
					return {
						...indexing(indexes, name),
						get: (key: IDBValidKey) => {
							writes.reads += 1;
							return writes.failReads
								? refusal(
										transaction,
										new DOMException("Read failed", "UnknownError"),
									)
								: request(
										transaction,
										() => structuredClone(store.get(key)),
										false,
										readGate,
									);
						},
						getKey: (key: IDBValidKey) =>
							request(transaction, () => (store.has(key) ? key : undefined)),
						getAll: () =>
							request(transaction, () => structuredClone([...store.values()])),
						getAllKeys: (range?: FakeKeyRange) =>
							request(
								transaction,
								() =>
									[...store.keys()].filter(
										(key) => range === undefined || range.includes(key),
									),
								false,
								keyGate,
							),
						clear: () =>
							writes.refuse
								? refusal(transaction)
								: request(
										transaction,
										() => {
											if (begun === epoch) {
												touch(transaction, store);
												store.clear();
											}
										},
										aborts(),
										writeGate,
									),
						index: (index: string) => {
							const keyPath = indexes.get(name)?.get(index);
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
						put: (value: unknown, key: IDBValidKey) => {
							const stored = structuredClone(value);
							return writes.refuse
								? refusal(transaction)
								: request(
										transaction,
										() => {
											if (begun === epoch) {
												touch(transaction, store);
												store.set(key, stored);
											}
											return key;
										},
										aborts(),
										writeGate,
									);
						},
						delete: (key: IDBValidKey) =>
							writes.refuse
								? refusal(transaction)
								: request(
										transaction,
										() => {
											if (begun === epoch) {
												touch(transaction, store);
												store.delete(key);
											}
										},
										aborts(),
										writeGate,
									),
					};
				},
			};
			return transaction;
		},
		close: () => {
			connection.closed = true;
			named.connections.delete(connection);
			for (const upgrade of named.closing.splice(0)) {
				upgrade();
			}
		},
	};
	named.connections.add(connection);
	return connection;
}

function databaseNamed(name: string): Named {
	const held = databases.get(name) ?? {
		version: 0,
		stores: new Map(),
		indexes: new Map(),
		connections: new Set(),
		closing: [],
		held: undefined,
		turn: Promise.resolve(),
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

export function deleteInIndexedDb(
	name: string,
	store: string,
	key: IDBValidKey,
): void {
	databases.get(name)?.stores.get(store)?.delete(key);
}

export function storedInIndexedDb(
	name: string,
	store: string,
	key: IDBValidKey,
): unknown {
	return structuredClone(databases.get(name)?.stores.get(store)?.get(key));
}

export function indexedDbKeys(name: string, store: string): IDBValidKey[] {
	return [...(databases.get(name)?.stores.get(store)?.keys() ?? [])];
}

// As a tab from an earlier build does, which never closes its connection for an
// upgrade. Returns that tab's close.
export function openInAnotherTab(name: string, version: number): () => void {
	const named = databaseNamed(name);
	named.version = version;
	const waiting: (() => void)[] = [];
	named.held = waiting;
	return () => {
		named.held = undefined;
		for (const upgrade of waiting) {
			upgrade();
		}
	};
}

// Only the bound ranges the app asks for, over string keys.
interface FakeKeyRange {
	includes: (key: IDBValidKey) => boolean;
}

export function installIndexedDb(): void {
	globalThis.IDBKeyRange = {
		bound: (lower: string, upper: string): FakeKeyRange => ({
			includes: (key) =>
				typeof key === "string" && key >= lower && key <= upper,
		}),
	} as unknown as typeof IDBKeyRange;
	globalThis.indexedDB = {
		open: (name: string, version = 1) => {
			const named = databaseNamed(name);
			if (writes.failOpens || version < named.version) {
				const refused: FakeRequest<undefined> = {
					result: undefined,
					error: null,
					onsuccess: null,
					onerror: null,
				};
				realTimeout(() => {
					refused.error = writes.failOpens
						? new DOMException("Open failed", "UnknownError")
						: new DOMException(
								`Database ${name} is at a higher version`,
								"VersionError",
							);
					refused.onerror?.();
				});
				return refused;
			}
			const opening: FakeRequest<ReturnType<typeof connect>> & {
				transaction: { objectStore: (name: string) => unknown };
			} = {
				result: undefined as unknown as ReturnType<typeof connect>,
				error: null,
				onsuccess: null,
				onerror: null,
				onupgradeneeded: null,
				onblocked: null,
				transaction: {
					objectStore: (store: string) => indexing(named.indexes, store),
				},
			};
			const earlier = named.turn;
			let done = () => {};
			named.turn = new Promise<void>((resolve) => {
				done = resolve;
			});
			void earlier.then(() =>
				realTimeout(() => {
					const upgrade = version > named.version;
					const others = [...named.connections];
					opening.result = connect(name, named);
					const finish = () => {
						named.version = Math.max(version, named.version);
						if (upgrade) {
							opening.onupgradeneeded?.();
						}
						opening.onsuccess?.();
						done();
					};
					if (upgrade) {
						for (const other of others) {
							other.onversionchange?.();
						}
					}
					const blocked = () =>
						named.held !== undefined ||
						others.some((other) => named.connections.has(other));
					if (!upgrade || !blocked()) {
						finish();
						return;
					}
					const wait = () => {
						(named.held ?? named.closing).push(() =>
							blocked() ? wait() : realTimeout(finish),
						);
					};
					wait();
					opening.onblocked?.();
				}),
			);
			return opening;
		},
	} as unknown as IDBFactory;
}

// As a browser does after an I/O failure: every connection closes, and says so.
export function closeIndexedDbConnections(name: string): void {
	for (const connection of databaseNamed(name).connections) {
		connection.close();
		connection.onclose?.();
	}
}

let releaseReads = () => {};

// Holds every read back until the returned release is called, or the reset after the
// test calls `releaseIndexedDbReads`.
export function holdIndexedDbReads(): () => void {
	readGate = new Promise<void>((resolve) => {
		releaseReads = () => {
			readGate = undefined;
			releaseReads = () => {};
			resolve();
		};
	});
	return releaseReads;
}

export function releaseIndexedDbReads(): void {
	releaseReads();
}

export function heldIndexedDbRequests(): number {
	return gated.size;
}

let releaseWrites = () => {};

// Holds every put and delete back until the returned release is called, or the reset
// after the test calls `releaseIndexedDbWrites`.
export function holdIndexedDbWrites(): () => void {
	writeGate = new Promise<void>((resolve) => {
		releaseWrites = () => {
			writeGate = undefined;
			releaseWrites = () => {};
			resolve();
		};
	});
	return releaseWrites;
}

export function releaseIndexedDbWrites(): void {
	releaseWrites();
}

let releaseKeys = () => {};

// Holds every key listing, such as a fence's check, back until the returned release is
// called, or the reset after the test.
export function holdIndexedDbKeyLists(): () => void {
	keyGate = new Promise<void>((resolve) => {
		releaseKeys = () => {
			keyGate = undefined;
			releaseKeys = () => {};
			resolve();
		};
	});
	return releaseKeys;
}

export function refuseIndexedDbWrites(): () => void {
	writes.refuse = true;
	return () => {
		writes.refuse = false;
	};
}

// As a browser over its quota usually does: the request succeeds and the
// transaction aborts at commit.
// Returns the stop.
export function abortIndexedDbCommits(name?: string): () => void {
	writes.abort = name ?? true;
	return () => {
		writes.abort = false;
	};
}

// Returns the stop.
export function failIndexedDbOpens(): () => void {
	writes.failOpens = true;
	return () => {
		writes.failOpens = false;
	};
}

// Returns the stop.
export function failIndexedDbReads(): () => void {
	writes.failReads = true;
	return () => {
		writes.failReads = false;
	};
}

export function refusedIndexedDbWrites(): number {
	return writes.refused;
}

// The records read whole, which an index lookup does not count.
export function indexedDbReads(): number {
	return writes.reads;
}

export function clearIndexedDb(): void {
	releaseKeys();
	epoch += 1;
	for (const named of databases.values()) {
		named.held = undefined;
	}
	writes.refuse = false;
	writes.abort = false;
	writes.failOpens = false;
	writes.failReads = false;
	writes.refused = 0;
	writes.reads = 0;
	for (const { stores } of databases.values()) {
		for (const store of stores.values()) {
			store.clear();
		}
	}
}
