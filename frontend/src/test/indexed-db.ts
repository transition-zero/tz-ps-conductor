// jsdom has no IndexedDB. This answers the calls the app makes (open with an upgrade,
// one object store, get, put and delete by key) asynchronously, as a browser does,
// and keeps values structured-cloned. Clearing empties every store, as a fresh
// profile would, while an open database stays usable.
const databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();
const writes = { refuse: false, refused: 0 };

interface FakeRequest<T> {
	result: T;
	error: DOMException | null;
	onsuccess: (() => void) | null;
	onerror: (() => void) | null;
	onupgradeneeded?: (() => void) | null;
}

function request<T>(answer: () => T): FakeRequest<T> {
	const pending: FakeRequest<T> = {
		result: undefined as T,
		error: null,
		onsuccess: null,
		onerror: null,
	};
	setTimeout(() => {
		pending.result = answer();
		pending.onsuccess?.();
	});
	return pending;
}

// As a browser over its quota, or in a private window that keeps no storage, does.
function refusal<T>(): FakeRequest<T> {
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
	});
	return pending;
}

function database(stores: Map<string, Map<IDBValidKey, unknown>>) {
	return {
		objectStoreNames: { contains: (name: string) => stores.has(name) },
		createObjectStore: (name: string) => {
			stores.set(name, new Map());
		},
		transaction: (name: string) => ({
			objectStore: () => {
				const store = stores.get(name);
				if (store === undefined) {
					throw new DOMException(`No store ${name}`, "NotFoundError");
				}
				return {
					get: (key: IDBValidKey) =>
						request(() => structuredClone(store.get(key))),
					put: (value: unknown, key: IDBValidKey) =>
						writes.refuse
							? refusal()
							: request(() => {
									store.set(key, structuredClone(value));
									return key;
								}),
					delete: (key: IDBValidKey) =>
						writes.refuse
							? refusal()
							: request(() => {
									store.delete(key);
								}),
				};
			},
		}),
		close: () => {},
	};
}

export function installIndexedDb(): void {
	globalThis.indexedDB = {
		open: (name: string) => {
			const fresh = !databases.has(name);
			const stores = databases.get(name) ?? new Map();
			databases.set(name, stores);
			const opening: FakeRequest<ReturnType<typeof database>> = {
				result: database(stores),
				error: null,
				onsuccess: null,
				onerror: null,
				onupgradeneeded: null,
			};
			setTimeout(() => {
				if (fresh) {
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

export function refusedIndexedDbWrites(): number {
	return writes.refused;
}

export function clearIndexedDb(): void {
	writes.refuse = false;
	writes.refused = 0;
	for (const stores of databases.values()) {
		for (const store of stores.values()) {
			store.clear();
		}
	}
}
