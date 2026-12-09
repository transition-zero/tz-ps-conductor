// jsdom has no LockManager, and Node's is one per process, so neither can stand for two
// tabs that steal from each other. Here `navigator.locks` is this tab's, and
// `anotherTab` opens another over the same locks, as tabs of one profile share them.
// Exclusive locks only: the app takes no shared one.

interface Request {
	tab: string;
	name: string;
	callback: LockGrantedCallback<unknown>;
	resolve: (value: unknown) => void;
	reject: (reason: unknown) => void;
	signal?: AbortSignal;
}

const held = new Map<string, Request>();
const queues = new Map<string, Request[]>();
// While set, a stolen holder hears of the steal only once it is released.
let notices: (() => void)[] | undefined;
// While set, a request is taken up only once it is released.
let requests: (() => void)[] | undefined;
// A hold made before a reset submits nothing into the next test's locks.
let resets = 0;
let tabs = 0;
const closed = new Set<string>();
let thisTab = makeTab();

const unsupported = (message: string) =>
	new DOMException(message, "NotSupportedError");

function queueOf(name: string): Request[] {
	const queue = queues.get(name) ?? [];
	queues.set(name, queue);
	return queue;
}

function grant(request: Request) {
	held.set(request.name, request);
	const begun = resets;
	queueMicrotask(() => {
		if (begun !== resets) return;
		if (request.signal?.aborted) {
			if (release(request)) request.reject(request.signal.reason);
			return;
		}
		Promise.resolve()
			.then(() => request.callback({ name: request.name, mode: "exclusive" }))
			.then(
				(result) => {
					if (release(request)) request.resolve(result);
				},
				(error: unknown) => {
					if (release(request)) request.reject(error);
				},
			);
	});
}

// Whether `request` still held its lock; a stolen one's promise was settled already.
function release(request: Request): boolean {
	if (held.get(request.name) !== request) return false;
	held.delete(request.name);
	const next = queueOf(request.name).shift();
	if (next !== undefined) grant(next);
	return true;
}

function steal(request: Request) {
	const holder = held.get(request.name);
	if (holder !== undefined) {
		held.delete(request.name);
		const tell = () =>
			holder.reject(
				new DOMException(
					"Lock broken by another request with the 'steal' option.",
					"AbortError",
				),
			);
		if (notices === undefined) tell();
		else notices.push(tell);
	}
	grant(request);
}

function take(
	asked: Request,
	options: LockOptions,
	callback: LockGrantedCallback<unknown>,
	resolve: (value: unknown) => void,
	reject: (reason: unknown) => void,
) {
	const { name } = asked;
	if (options.steal) {
		steal(asked);
		return;
	}
	const free = !held.has(name) && queueOf(name).length === 0;
	if (free) {
		grant(asked);
		return;
	}
	if (options.ifAvailable) {
		queueMicrotask(() => {
			Promise.resolve()
				.then(() => callback(null))
				.then(resolve, reject);
		});
		return;
	}
	queueOf(name).push(asked);
	options.signal?.addEventListener("abort", () => {
		const queue = queueOf(name);
		const at = queue.indexOf(asked);
		if (at < 0) return;
		queue.splice(at, 1);
		reject(options.signal?.reason);
	});
}

function makeTab(): { id: string; locks: LockManager } {
	tabs += 1;
	const id = `tab-${tabs}`;
	const request = (
		name: string,
		...rest:
			| [LockGrantedCallback<unknown>]
			| [LockOptions, LockGrantedCallback<unknown>]
	): Promise<unknown> => {
		const [options, callback] =
			rest.length === 1 ? [{} as LockOptions, rest[0]] : rest;
		return new Promise((resolve, reject) => {
			if (options.steal && options.ifAvailable) {
				reject(unsupported("steal and ifAvailable cannot both be true"));
				return;
			}
			if (options.signal && (options.steal || options.ifAvailable)) {
				reject(unsupported("signal cannot be used with steal or ifAvailable"));
				return;
			}
			if (options.signal?.aborted) {
				reject(options.signal.reason);
				return;
			}
			const submit = () => {
				if (closed.has(id)) return;
				if (options.signal?.aborted) reject(options.signal.reason);
				else take(asked, options, callback, resolve, reject);
			};
			const asked: Request = {
				tab: id,
				name,
				callback,
				resolve,
				reject,
				signal: options.signal,
			};
			if (requests === undefined) submit();
			else requests.push(submit);
		});
	};
	const locks = {
		request,
		query: async () => ({
			held: [...held.values()].map(({ name, tab }) => ({
				name,
				mode: "exclusive" as const,
				clientId: tab,
			})),
			pending: [...queues.values()].flat().map(({ name, tab }) => ({
				name,
				mode: "exclusive" as const,
				clientId: tab,
			})),
		}),
	} as unknown as LockManager;
	return { id, locks };
}

export function installWebLocks(): void {
	Object.defineProperty(navigator, "locks", {
		configurable: true,
		get: () => thisTab.locks,
	});
}

/**
 * Another tab of the same profile. `id` is its `clientId` in a query. Its `close`
 * frees what it holds and drops what it asked for, as closing a tab does.
 */
export function anotherTab(): {
	id: string;
	locks: LockManager;
	close: () => void;
} {
	const tab = makeTab();
	return {
		...tab,
		close: () => {
			closed.add(tab.id);
			for (const queue of queues.values()) {
				for (const each of queue.filter(({ tab: by }) => by === tab.id)) {
					queue.splice(queue.indexOf(each), 1);
				}
			}
			for (const each of [...held.values()]) {
				if (each.tab === tab.id) release(each);
			}
		},
	};
}

/** Another tab that holds the lock `name` until the returned release. */
export function holdElsewhere(name: string): () => void {
	let release = () => {};
	void anotherTab()
		.locks.request(
			name,
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		)
		.catch(() => undefined);
	return () => release();
}

/**
 * Holds back the AbortError a steal gives the holder's request, as a tab that is busy
 * or frozen hears of it late. Returns the release.
 */
export function holdStolenNotices(): () => void {
	const held: (() => void)[] = [];
	notices = held;
	return () => {
		if (notices === held) notices = undefined;
		for (const tell of held.splice(0)) tell();
	};
}

/**
 * Holds back every request made from now, in every tab, as a browser slow to answer
 * one does, until the returned release.
 */
export function holdLockRequests(): () => void {
	const waiting: (() => void)[] = [];
	requests = waiting;
	const begun = resets;
	return () => {
		if (requests === waiting) requests = undefined;
		const submits = waiting.splice(0);
		if (begun !== resets) return;
		for (const submit of submits) submit();
	};
}

/** As an insecure context, which has no `navigator.locks`. Returns the restore. */
export function withoutWebLocks(): () => void {
	delete (navigator as { locks?: LockManager }).locks;
	return installWebLocks;
}

// A new tab each test, so a request left over from the last never answers this one.
export function resetWebLocks(): void {
	resets += 1;
	held.clear();
	queues.clear();
	closed.clear();
	notices = undefined;
	requests = undefined;
	thisTab = makeTab();
	installWebLocks();
}
