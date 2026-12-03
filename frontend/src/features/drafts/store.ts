import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import {
	type CreateEntry,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	emptyDraft,
	sameValue,
	type UpdateEntry,
} from "@/features/drafts/draft";
import {
	componentPart,
	constraintPart,
	type DraftRecord,
	followCreates,
	isDraftRecord,
	movedOnto,
	type Renames,
	recordOf,
	rememberComponentPart,
	renamesOf,
	seriesPart,
	valueCount,
	withoutSaved,
} from "@/features/drafts/record";
import {
	type AxisFingerprint,
	axisCompatible,
	changedSeries,
	type SeriesAddress,
	type SeriesDraft,
	writtenOverRemoval,
} from "@/features/drafts/series-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { toast } from "@/ui/toast";

// IndexedDB rather than localStorage: a draft can hold a year of edits per column,
// past localStorage's few megabytes. The database's name, version and stores must
// stay the old app's, so a draft carries over from the old app on the same origin.
// Every build that opens it creates all three stores at this version: the old app reads
// `series-drafts`, and every write's transaction names `meta`.
const DATABASE = "conductor";
const VERSION = 4;
export const DRAFT_STORE = "drafts";
const STAMPS = "stamp";
const META = "meta";
const STORES = [DRAFT_STORE, "series-drafts", META];
const CHANNEL = "conductor.drafts";
const BLOCKED = "conductor.drafts.blocked";
const UNDO_DROPPED = "conductor.drafts.undo-dropped";
const ELSEWHERE = "conductor.drafts.elsewhere";

// The meta store holds a key per grant of a draft's lock, which names its token; the
// latest is the token of the tab that took the lock last. A fence lists keys only, so
// it reads no record. No name holds a "/", so one draft's keys never take in another's.
const fencePrefix = (key: string) => `writer/${key}/`;
// Stored in the meta store by a rename's move: every tab's write under the old name is
// refused there, until a claim of a network made under that name takes its lock.
const retiredMark = (key: string) => `retired/${key}`;
const fenceRange = (key: string) =>
	IDBKeyRange.bound(fencePrefix(key), `${fencePrefix(key)}\uffff`);

// A token's grant time: one granted later supersedes it.
const grantedAt = (token: string) => Number(token.split(":")[0]) || 0;

// Grants of the same time are ordered by token, the same way in every tab.
const precedes = (token: string, other: string) =>
	grantedAt(token) < grantedAt(other) ||
	(grantedAt(token) === grantedAt(other) && token < other);

function latestToken(keys: IDBValidKey[], key: string): string | undefined {
	const prefix = fencePrefix(key);
	let latest: string | undefined;
	for (const each of keys) {
		if (typeof each !== "string" || !each.startsWith(prefix)) continue;
		const token = each.slice(prefix.length);
		if (latest === undefined || precedes(latest, token)) latest = token;
	}
	return latest;
}

// About 50 MB of a tab's memory as text cells, 16 MB as whole series.
export const DRAFT_VALUE_CAP = 2_000_000;

export const draftKey = (project: string, network: string) =>
	`${project}/${network}`;

// `life` is the life of `record`, kept while an edit leaves the draft empty.
type Change = (
	record: DraftRecord | undefined,
	life: string | undefined,
) => DraftRecord | undefined;

export type WriteOutcome = "stored" | "refused" | "changed";

// Whether this tab may write a draft, as its lock decides: "pending" while the lock is
// asked for. A draft no lock governs has none, and every write goes ahead.
export type DraftAccess = "pending" | "writer" | "reader";

// Why a write to series applied nothing: the draft's series rest on another version or
// axis, a component it was bound to is gone, or the series it would write were changed
// in a way its `refuse` turns down.
export type SeriesRefusal = "version" | "axis" | "gone" | "series";

// A record as stored under a draft's key. `present` tells a record with no stamp, which
// The old app's migration wrote, from no record at all.
interface Stored {
	record: DraftRecord | undefined;
	stamp: string | undefined;
	present: boolean;
	life: string | undefined;
}

// The life of the draft a record holds, stored in it. A draft begun after a Discard, in
// any tab, has another, so a change begun on the old one can tell.
interface Shown {
	record: DraftRecord | undefined;
	life: string | undefined;
}

// The life of a record the old app wrote, which holds none.
const UNMARKED = "unmarked";

// An edit, Undo or Discard this tab made that is not yet known to be stored.
interface Operation {
	id: number;
	kind: "edit" | "restore" | "discard";
	apply: Change;
	// A restore lands only over `over`, the stored record that holds `target`, the edit
	// it takes back; `over` is unknown while that edit's write is in flight.
	target?: number;
	over?: Stored;
	// A Discard lands only over the record this tab rests on, at this count of `drafted`.
	revision?: number;
	settle?: (outcome: WriteOutcome) => void;
	// Its caller reports a refused write, so the generic warning stays quiet.
	reports?: boolean;
	// The life the draft takes when this operation starts it.
	life: string;
	// The record this tab rested on when it was made, moved on by this tab's own writes.
	// A governed draft takes it only over that record.
	rests?: Stored;
	// Whether its last run applied nothing for a conflict: read straight after the
	// write's replay runs it, as a refresh before the commit runs it again.
	conflicted?: () => boolean;
	writing: boolean;
	// Whether the draft as shown took it; a replay that does not puts the shown draft
	// right.
	shown?: boolean;
}

// The last stored record this tab knows for each draft; absent until a read succeeds.
const bases = new Map<string, Stored>();
// The life of a draft an Undo emptied before any read succeeded, which an empty store
// then takes; a record found stored, or a Discard, ends it.
const unbased = new Map<string, string>();
// Each draft's operations not yet known to be stored, in the order they were made.
const logs = new Map<string, Operation[]>();
// Each draft as shown: its base with its log applied, a Discard only once stored.
const loaded = new Map<string, Shown>();
const loading = new Map<string, Promise<void>>();
// Drafts another tab announced that this tab could not read; the next load reads them.
const unread = new Set<string>();
const revisions = new Map<string, number>();
// Moves on with the draft as shown, and not when this tab gains or loses the right to
// write it, as `revisions` does.
const drafted = new Map<string, number>();
const access = new Map<string, DraftAccess>();
// Readers whose own fence the browser refused, rather than readers of another tab's.
const blocked = new Set<string>();
// Changes that wait for the lock to decide whether this tab writes their draft.
const deciding = new Map<
	string,
	{ act: () => void; done: () => void; cancel?: () => void }[]
>();
// The token this tab wrote to the meta store on taking a draft's lock: its writes land
// only while the store still holds it.
const tokens = new Map<string, string>();
// Drafts of networks renamed since this tab claimed them: an edit still made under the
// old name, as the page follows the rename, is refused rather than stored there again.
const retired = new Set<string>();
// Revivals still deleting the mark: a write queued before one finds the mark, and is
// refused, but does not retire the name again.
const reviving = new Map<string, number>();
// The last operation made before the first revival still in flight began: one made
// after it is not refused by a write that found the mark.
const revivedAfter = new Map<string, number>();
let operations = 0;
let stamped = 0;
const listeners = new Set<() => void>();
// Open from the first read until a page load, so a draft this tab holds stays current
// while no page shows it.
let channel: BroadcastChannel | undefined;
let opened: Promise<IDBDatabase> | undefined;
let warnedUnstored = false;
let warnedLarge = false;
// A read or write begun before `forgetLoadedDrafts` is not kept.
let generation = 0;
// Changes that wait for the stored draft to be read before they join the log.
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
			// A browser closes the connection itself after an I/O failure.
			db.onclose = () => {
				if (opened === attempt) opened = undefined;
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

const runWrite = <T>(
	act: (
		store: IDBObjectStore,
		meta: IDBObjectStore,
	) => IDBRequest<T> | undefined,
) => run<T>("readwrite", (store, meta) => act(store, meta as IDBObjectStore));

// A transaction is done only once it completes: a full disk usually shows as an abort
// after the request has succeeded. Resolves to undefined when `act` makes no request.
// `meta` only where `mode` writes.
function run<T>(
	mode: IDBTransactionMode,
	act: (
		store: IDBObjectStore,
		meta: IDBObjectStore | undefined,
	) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
	const next = queue.then(async () => {
		const db = await database();
		return new Promise<T | undefined>((resolve, reject) => {
			const writing = mode === "readwrite";
			const transaction = db.transaction(
				writing ? [DRAFT_STORE, META] : DRAFT_STORE,
				mode,
			);
			const request = act(
				transaction.objectStore(DRAFT_STORE),
				writing ? transaction.objectStore(META) : undefined,
			);
			if (request === undefined) {
				resolve(undefined);
				return;
			}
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

function bump(key: string, shown = true) {
	revisions.set(key, (revisions.get(key) ?? 0) + 1);
	if (shown) drafted.set(key, (drafted.get(key) ?? 0) + 1);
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

// A draft takes no write from a reader, nor, where Web Locks exists, from a tab that
// holds no claim of it. Settles a refused one.
function refusedHere(
	key: string,
	settle?: (outcome: WriteOutcome) => void,
	unclaimed = false,
): boolean {
	if (retired.has(key)) {
		settle?.("refused");
		warnRetired();
		return true;
	}
	const role = access.get(key);
	if (role === undefined && "locks" in navigator && !unclaimed) {
		settle?.("refused");
		return true;
	}
	if (role !== "reader") return false;
	settle?.("refused");
	// A tab whose own fence was refused has said so.
	if (!blocked.has(key))
		toast.add({
			id: ELSEWHERE,
			title: t`Another tab is editing this draft.`,
			type: "warning",
		});
	return true;
}

function stampOf(value: unknown): string | undefined {
	return typeof value === "object" &&
		value !== null &&
		"stamp" in value &&
		typeof value.stamp === "string"
		? value.stamp
		: undefined;
}

function lifeOf(value: unknown): string | undefined {
	if (!isDraftRecord(value)) return undefined;
	return "life" in value && typeof value.life === "string"
		? value.life
		: UNMARKED;
}

function storedOf(value: unknown): Stored {
	return {
		record: isDraftRecord(value) ? value : undefined,
		stamp: stampOf(value),
		present: value !== undefined,
		life: lifeOf(value),
	};
}

const freshToken = () => Math.random().toString(36).slice(2);

const sameStored = (a: Stored | undefined, b: Stored | undefined) =>
	a !== undefined &&
	b !== undefined &&
	a.stamp === b.stamp &&
	a.present === b.present;

// With nothing read before, an empty store is what this tab's draft assumed.
const rests = (base: Stored | undefined, found: Stored) =>
	base === undefined ? !found.present : sameStored(base, found);

// Undefined when the stored record could not be read.
async function readStored(key: string): Promise<Stored | undefined> {
	try {
		return storedOf(await run<unknown>("readonly", (store) => store.get(key)));
	} catch {
		return undefined;
	}
}

// Whether a write replaying `operation` over `stored` applies it: an edit always, a
// restore only over the record it was made over, a Discard only while the store holds
// the base at the revision it was confirmed at.
function lands(key: string, operation: Operation, stored: Stored): boolean {
	return (
		operation.kind === "edit" ||
		(operation.kind === "restore" && sameStored(operation.over, stored)) ||
		(operation.kind === "discard" &&
			rests(bases.get(key), stored) &&
			(drafted.get(key) ?? 0) === operation.revision)
	);
}

// Whether writes to the draft are checked against another tab's: where its lock
// governs this tab, and always without Web Locks.
const checked = (key: string) => access.has(key) || !("locks" in navigator);

// Under a lock, an edit made before any read succeeded is the writer's, over whatever
// is stored; without one, it assumed an empty store, as `rests` does.
const madeOn = (key: string, operation: Operation, stored: Stored) =>
	!checked(key) ||
	("locks" in navigator
		? operation.rests === undefined || sameStored(operation.rests, stored)
		: rests(operation.rests, stored));

// The token a write must find stored, taken when the write is queued: null where this
// tab holds no live grant of the draft. Undefined, so unchecked, without Web Locks, and
// for a write `unclaimed` by design: a rename made where no claim governs the draft.
type Grant = string | null | undefined;

const grantOf = (key: string, unclaimed = false): Grant =>
	"locks" in navigator && !unclaimed ? (tokens.get(key) ?? null) : undefined;

// Runs `go` only while this tab still writes the draft under the grant the write was
// queued with; otherwise `refuse`, told whether a later grant's token took its place.
function granted(
	key: string,
	grant: Grant,
	meta: IDBObjectStore,
	go: () => IDBRequest | undefined,
	refuse: (replaced: boolean, by?: string) => void,
): IDBRequest | undefined {
	if (access.get(key) === "reader" || grant === null) {
		refuse(false);
		return undefined;
	}
	if (grant === undefined) return go();
	const check = meta.getAllKeys(fenceRange(key));
	check.onsuccess = () => {
		const latest = latestToken(check.result, key);
		if (latest === grant) go();
		else refuse(true, latest);
	};
	return check;
}

// Set by the lock: whether this tab, holding a draft's lock, has fenced it again over
// `over`, the later token a write found. Writes that find the same later token share one.
let reclaim:
	| ((key: string, over: string | undefined) => Promise<boolean>)
	| undefined;
const refencing = new Map<string, Promise<boolean>>();

export function onSuperseded(
	handler: (key: string, over: string | undefined) => Promise<boolean>,
) {
	reclaim = handler;
}

function fenceAgain(key: string, over: string | undefined): Promise<boolean> {
	if (reclaim === undefined) return Promise.resolve(false);
	let again = refencing.get(key);
	if (again === undefined) {
		again = reclaim(key, over)
			.catch(() => false)
			.finally(() => refencing.delete(key));
		refencing.set(key, again);
	}
	return again;
}

// An edit that leaves the draft empty keeps its life; only a Discard ends it.
function step(shown: Shown, operation: Operation): Shown {
	if (operation.kind === "discard")
		return { record: undefined, life: undefined };
	const record = operation.apply(shown.record, shown.life);
	return {
		record,
		life: record === undefined ? shown.life : (shown.life ?? operation.life),
	};
}

function view(key: string): Shown {
	const base = bases.get(key);
	return (logs.get(key) ?? []).reduce(
		(shown, operation) => {
			if (operation.kind === "discard") return shown;
			const next = step(shown, operation);
			operation.shown = next.record !== shown.record;
			return next;
		},
		{
			record: base?.record,
			life: base === undefined ? unbased.get(key) : base.life,
		},
	);
}

// `stored` as the first base of a draft, with the life an Undo kept while none was known.
function carried(key: string, stored: Stored): Stored {
	const life = unbased.get(key);
	unbased.delete(key);
	return stored.present || life === undefined ? stored : { ...stored, life };
}

// As an edit that empties the draft keeps its life, so does taking one back.
function keepLife(key: string, life: string | undefined) {
	if (life === undefined || view(key).life !== undefined) return;
	const base = bases.get(key);
	if (base === undefined) unbased.set(key, life);
	else bases.set(key, { ...base, life });
}

// A draft gone, from this tab or another, takes the last save's refusals with it.
function dropRefusalsOfGone(key: string, shown: Shown) {
	const { refused, refuse } = useSaveVersion.getState();
	if (shown.record === undefined && (refused[key]?.length ?? 0) > 0) {
		refuse(key, []);
	}
}

function refresh(key: string) {
	const shown = view(key);
	loaded.set(key, shown);
	dropRefusalsOfGone(key, shown);
	bump(key);
	notify();
}

// Takes the operations `leaving` picks out of the log. Returns whether any left.
function settle(
	key: string,
	leaving: (operation: Operation) => boolean,
	outcome: WriteOutcome,
): boolean {
	const log = logs.get(key) ?? [];
	const left = log.filter(leaving);
	logs.set(
		key,
		log.filter((operation) => !left.includes(operation)),
	);
	for (const operation of left) operation.settle?.(outcome);
	return left.length > 0;
}

// A restore whose edit the new base no longer holds can never land. Returns whether
// one was dropped.
function rebase(key: string, stored: Stored): boolean {
	bases.set(key, bases.has(key) ? stored : carried(key, stored));
	unread.delete(key);
	return settle(
		key,
		(operation) =>
			operation.over !== undefined && !sameStored(operation.over, stored),
		"changed",
	);
}

// Takes out the changes not being written that rest on a record other than `stored`,
// another tab's write, which a write would refuse, and the Undos of them. Returns
// whether it took any.
function dropStale(key: string, stored: Stored): boolean {
	const stale = (logs.get(key) ?? []).filter(
		(operation) => !operation.writing && !madeOn(key, operation, stored),
	);
	if (stale.length === 0) return false;
	const ids = new Set(stale.map(({ id }) => id));
	settle(key, (operation) => stale.includes(operation), "changed");
	settle(
		key,
		(operation) => operation.target !== undefined && ids.has(operation.target),
		"changed",
	);
	return true;
}

// Records a read of the stored draft, and redraws the draft only when it is not the base.
function confirm(key: string, stored: Stored) {
	if (rests(bases.get(key), stored)) {
		if (!bases.has(key)) bases.set(key, carried(key, stored));
		unread.delete(key);
		return;
	}
	rebase(key, stored);
	if (dropStale(key, stored)) warnSuperseded();
	refresh(key);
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
	if (bases.has(key) && !unread.has(key)) {
		return Promise.resolve();
	}
	const pending = loading.get(key);
	if (pending !== undefined) {
		return pending;
	}
	const begun = generation;
	const read = readStored(key).then((stored) => {
		if (begun !== generation) {
			return;
		}
		loading.delete(key);
		if (stored === undefined) {
			if (!loaded.has(key)) refresh(key);
		} else if (!loaded.has(key)) {
			rebase(key, stored);
			refresh(key);
		} else {
			confirm(key, stored);
		}
	});
	loading.set(key, read);
	return read;
}

// Undefined until the stored draft has been read.
function readLoaded(key: string): Shown | undefined {
	const entry = loaded.get(key);
	if (entry === undefined) {
		void load(key);
	}
	return entry;
}

// Applies every pending operation, in order, over the record it reads, and writes the
// result. A read that fails writes nothing and leaves the log to the next write.
// `healed` once this tab, finding a later grant's token, has fenced the draft again.
function flush(key: string, healed = false): Promise<void> {
	const begun = generation;
	stamped += 1;
	const stamp = `${freshToken()}.${stamped}`;
	// A Discard made after this write was queued has its own write to settle it.
	const seen = new Set((logs.get(key) ?? []).map(({ id }) => id));
	let found: Stored | undefined;
	let captured: Operation[] = [];
	let written: Stored | undefined;
	// The life the replay gave the draft, which a draft it leaves empty keeps unwritten.
	let replayedLife: string | undefined;
	let diverged = false;
	// A governed draft is written only by its writer, and only over the record this tab
	// last read or wrote: a steal does not cancel the old writer's queued writes.
	let fenced = false;
	let superseded = false;
	let replaced = false;
	let replacedBy: string | undefined;
	const fence = (
		stored: Stored | undefined,
		upTo = Number.POSITIVE_INFINITY,
	) => {
		fenced = true;
		found = stored;
		captured = (logs.get(key) ?? []).filter(
			(operation) => !operation.writing && operation.id <= upTo,
		);
		for (const operation of captured) operation.writing = true;
	};
	// The transaction found the old name retired: a claim that revives it meanwhile
	// does not let this write land.
	let marked = false;
	const outcomes = new Map<Operation, WriteOutcome>();
	const proceed = (store: IDBObjectStore, stored: Stored) => {
		if (marked || retired.has(key)) {
			fence(undefined, retired.has(key) ? undefined : revivedAfter.get(key));
			return undefined;
		}
		const base = bases.get(key);
		// The same record as the base, which carries a life an emptied draft kept.
		found = sameStored(base, stored)
			? base
			: base === undefined && !stored.present
				? { ...stored, life: unbased.get(key) }
				: stored;
		captured = (logs.get(key) ?? []).filter((operation) => !operation.writing);
		let shown: Shown = { record: found?.record, life: found?.life };
		const unchanged = shown.record;
		let discarded = false;
		for (const operation of captured) {
			operation.writing = true;
			superseded ||= !madeOn(key, operation, stored);
			if (lands(key, operation, stored) && madeOn(key, operation, stored)) {
				const before = shown.record;
				shown = step(shown, operation);
				if (operation.conflicted?.()) outcomes.set(operation, "changed");
				discarded ||= operation.kind === "discard";
				if (operation.kind !== "discard")
					diverged ||= (shown.record !== before) !== operation.shown;
			} else {
				outcomes.set(operation, "changed");
			}
		}
		const { record, life } = shown;
		replayedLife = life;
		// A change replayed to no effect, over this tab's record or another's, keeps the
		// record as stored, with its stamp.
		if (record === unchanged && !(discarded && stored.present))
			return undefined;
		written = {
			record,
			stamp: record === undefined ? undefined : stamp,
			present: record !== undefined,
			life,
		};
		return record === undefined
			? store.delete(key)
			: store.put({ ...record, stamp, life }, key);
	};
	const grant = grantOf(key);
	const saved = runWrite<unknown>((store, meta) => {
		if (!logs.get(key)?.some((operation) => !operation.writing)) {
			return undefined;
		}
		// It answers before the requests that follow it in the transaction, so before the
		// write reaches `proceed`.
		const mark = meta.getKey(retiredMark(key));
		mark.onsuccess = () => {
			if (mark.result === undefined) return;
			marked = true;
			if (!reviving.has(key)) retired.add(key);
		};
		return granted(
			key,
			grant,
			meta,
			() => attempt(store),
			(outrun, by) => {
				replaced = outrun;
				replacedBy = by;
				fence(undefined);
			},
		);
	});
	function attempt(store: IDBObjectStore) {
		const read = () => {
			const request = store.get(key);
			request.onsuccess = () => {
				const stored = storedOf(request.result);
				// Under a lock, a record this tab never managed to read is not another tab's
				// write since; without one, a stored record this tab never showed may be.
				const base = bases.get(key);
				if (
					checked(key) &&
					(base !== undefined
						? !rests(base, stored)
						: !("locks" in navigator) && stored.present)
				)
					fence(stored);
				else proceed(store, stored);
			};
			return request;
		};
		const base = bases.get(key);
		if (base?.stamp === undefined) {
			return read();
		}
		// The index finds the record holding this tab's stamp without reading a record
		// that can hold millions of values.
		const holding = store.index(STAMPS).getKey(base.stamp);
		holding.onsuccess = () => {
			if (holding.result === key) {
				proceed(store, base);
			} else {
				read();
			}
		};
		return holding;
	}
	return saved.then(
		() => {
			if (begun !== generation) return;
			if (fenced && replaced && !healed) {
				for (const operation of captured) operation.writing = false;
				return fenceAgain(key, replacedBy).then((again) =>
					again
						? holdUnload(flush(key, true))
						: fenceOff(key, captured, undefined),
				);
			}
			if (fenced) {
				fenceOff(key, captured, found, marked || retired.has(key));
				return;
			}
			if (found === undefined) return;
			if (superseded) warnSuperseded();
			const before = bases.get(key);
			const known = rests(before, found);
			const quiet =
				known &&
				outcomes.size === 0 &&
				!captured.some((operation) => operation.kind === "discard");
			for (const operation of captured) {
				operation.writing = false;
				operation.settle?.(outcomes.get(operation) ?? "stored");
			}
			logs.set(
				key,
				(logs.get(key) ?? []).filter(
					(operation) => !captured.includes(operation),
				),
			);
			if (written !== undefined) {
				advance(key, found, written);
				const landed = captured.filter((operation) => !outcomes.has(operation));
				// This tab's draft before the edit holds only what it had read; over any
				// other record, the Undo takes the edit out of what was written instead,
				// and with it every edit an earlier Undo in the log took out.
				const onView =
					known && !landed.some((operation) => operation.kind === "discard");
				const undone = new Set<number>();
				for (const operation of logs.get(key) ?? []) {
					const target = captured.find(({ id }) => id === operation.target);
					if (target !== undefined && !onView) {
						undone.add(target.id);
						const rebuilt = landed
							.filter((each) => !undone.has(each.id))
							.reduce((shown, each) => step(shown, each), {
								record: found.record,
								life: found.life,
							} as Shown).record;
						operation.apply = () => rebuilt;
					}
					if (
						target !== undefined ||
						(quiet && sameStored(operation.over, before))
					) {
						operation.over = written;
					}
				}
			}
			if (
				captured.some(
					(operation) =>
						operation.kind === "discard" && !outcomes.has(operation),
				)
			)
				unbased.delete(key);
			const dropped = rebase(
				key,
				written ??
					(found.life === replayedLife
						? found
						: { ...found, life: replayedLife }),
			);
			if (!quiet || dropped || diverged) refresh(key);
			if (written !== undefined) listen().postMessage(key);
		},
		() => {
			if (begun !== generation) return;
			// Once this tab no longer writes the draft, a failed write is not tried again.
			if (access.has(key) && access.get(key) !== "writer") {
				fenceOff(key, logs.get(key) ?? [], undefined);
				return;
			}
			const attempted =
				found === undefined
					? (logs.get(key) ?? []).filter(
							(operation) => !operation.writing && seen.has(operation.id),
						)
					: captured;
			for (const operation of captured) operation.writing = false;
			// An edit stays in the log for the next write; its caller hears this attempt.
			for (const operation of attempted) {
				if (operation.kind === "edit") operation.settle?.("refused");
			}
			// The Discard's caller reports the failure, and the generic warning would
			// say the opposite.
			settle(
				key,
				(operation) =>
					operation.kind === "discard" && attempted.includes(operation),
				"refused",
			);
			// An Undo of an edit that was never stored takes the edit out with it.
			const log = logs.get(key) ?? [];
			const undone = log.filter(
				(operation) =>
					operation.kind === "restore" &&
					log.some(({ id }) => id === operation.target),
			);
			const left = log.filter(
				(operation) =>
					!undone.includes(operation) &&
					!undone.some(({ target }) => target === operation.id),
			);
			// The Undo did what it asked, so its restore hears no conflict.
			for (const operation of log) {
				if (!left.includes(operation))
					operation.settle?.(
						operation.kind === "restore" ? "stored" : "changed",
					);
			}
			const life = loaded.get(key)?.life;
			logs.set(key, left);
			if (found !== undefined && !rests(bases.get(key), found)) {
				confirm(key, found);
			} else {
				if (found !== undefined) confirm(key, found);
				if (undone.length > 0) {
					keepLife(key, life);
					refresh(key);
				}
			}
			if (
				attempted.some(
					(operation) => operation.kind !== "discard" && !operation.reports,
				)
			) {
				warnUnstored();
			}
		},
	);
}

// Writes none of `captured`, nor any Undo of one of them. `found` is the record another
// tab wrote, which this tab then shows, and they settle "changed"; it is undefined where
// this tab may not write at all, and they settle "refused".
function fenceOff(
	key: string,
	captured: Operation[],
	found: Stored | undefined,
	renamed = retired.has(key),
) {
	for (const operation of captured) operation.writing = false;
	const ids = new Set(captured.map(({ id }) => id));
	settle(
		key,
		(operation) => captured.includes(operation),
		found === undefined ? "refused" : "changed",
	);
	settle(
		key,
		(operation) => operation.target !== undefined && ids.has(operation.target),
		"changed",
	);
	if (found !== undefined && !rests(bases.get(key), found)) rebase(key, found);
	if (found !== undefined) dropStale(key, found);
	refresh(key);
	// Without `found`, this tab stopped writing the draft, and the lock says so.
	if (found !== undefined) warnSuperseded();
	else if (renamed) warnRetired();
}

function warnRetired() {
	toast.add({
		id: ELSEWHERE,
		title: t`This network was renamed, so your change was not stored.`,
		type: "warning",
	});
}

function warnSuperseded() {
	toast.add({
		id: ELSEWHERE,
		title: t`Another tab changed this draft, so your change was not stored.`,
		type: "warning",
	});
}

// Moves the operations that rested on `from` onto `to`, this tab's own write over it.
function advance(key: string, from: Stored, to: Stored) {
	for (const operation of logs.get(key) ?? []) {
		if (rests(operation.rests, from)) operation.rests = to;
	}
}

function write(key: string): Promise<void> {
	return holdUnload(flush(key));
}

function append(
	key: string,
	operation: Omit<Operation, "id" | "life" | "writing">,
	life = freshToken(),
): Operation {
	operations += 1;
	const added = {
		rests: bases.get(key),
		...operation,
		id: operations,
		life,
		writing: false,
	};
	logs.set(key, [...(logs.get(key) ?? []), added]);
	return added;
}

function show(key: string, operation: Operation) {
	const was = loaded.get(key) ?? { record: undefined, life: undefined };
	const shown = step(was, operation);
	operation.shown = shown.record !== was.record;
	loaded.set(key, shown);
	dropRefusalsOfGone(key, shown);
	bump(key);
	notify();
	warnIfLarge(shown.record);
}

// A change made while the lock is asked for waits for its answer. `cancel` hears a reset
// of the store that ends the wait unanswered.
function whenDecided(key: string, act: () => void, cancel?: () => void): void {
	if (access.get(key) !== "pending") {
		act();
		return;
	}
	const deferred = new Promise<void>((done) => {
		const acts = deciding.get(key) ?? [];
		deciding.set(key, acts);
		acts.push({
			act: () => {
				act();
				done();
			},
			done,
			cancel,
		});
	});
	waiting.add(deferred);
	void deferred.finally(() => waiting.delete(deferred));
}

// False where a reset ended the wait.
const decided = (key: string) =>
	new Promise<boolean>((resolve) =>
		whenDecided(
			key,
			() => resolve(true),
			() => resolve(false),
		),
	);

// A change before the stored draft has been read waits for it, so it cannot drop it.
function whenLoaded(key: string, act: () => void): void {
	if (loaded.has(key)) {
		act();
		return;
	}
	const deferred = load(key).then(act);
	waiting.add(deferred);
	void deferred.finally(() => waiting.delete(deferred));
}

// Returns the edit's operation, for an Undo to take back; undefined while the stored
// draft is read. `settle` hears the edit's first write stored or refused, or the edit
// taken back before it was stored.
function change(
	key: string,
	apply: Change,
	{
		settle,
		reports,
		life,
		conflicted,
	}: Pick<Operation, "settle" | "reports" | "conflicted"> & {
		life?: string;
	} = {},
): number | undefined {
	let id: number | undefined;
	whenDecided(
		key,
		() => {
			if (refusedHere(key, settle)) return;
			whenLoaded(key, () => {
				if (refusedHere(key, settle)) return;
				const operation = append(
					key,
					{ kind: "edit", apply, settle, reports, conflicted },
					life,
				);
				id = operation.id;
				show(key, operation);
				void write(key);
			});
		},
		() => settle?.("refused"),
	);
	return id;
}

function askBeforeUnload(event: BeforeUnloadEvent) {
	event.preventDefault();
	// Browsers that ignore preventDefault here ask only when returnValue is set.
	event.returnValue = "";
}

// Also for a change that waits on something else before it writes, such as a read.
export function holdUnload<T>(write: Promise<T>): Promise<T> {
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

// Whether the draft is now read: a failed read is false, and an absent draft is a read.
async function reread(key: string): Promise<boolean> {
	if (!loaded.has(key)) return true;
	const begun = generation;
	const stored = await readStored(key);
	if (begun !== generation) return true;
	if (stored === undefined) {
		unread.add(key);
		return false;
	}
	confirm(key, stored);
	return true;
}

function onMessage(event: MessageEvent) {
	const key: unknown = event.data;
	if (typeof key === "string") void reread(key);
}

const REREAD_ATTEMPTS = 3;
const REREAD_RETRY_MS = 200;

// Reads the draft again, trying a failed read a few times. False when none succeeded.
export async function rereadDraft(
	project: string,
	network: string,
): Promise<boolean> {
	const key = draftKey(project, network);
	for (let attempt = 1; attempt <= REREAD_ATTEMPTS; attempt++) {
		if (await reread(key)) return true;
		if (attempt < REREAD_ATTEMPTS)
			await new Promise((resolve) => setTimeout(resolve, REREAD_RETRY_MS));
	}
	return false;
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
	renames: Renames = renamesOf(current, draft),
): DraftRecord | undefined {
	const next = followCreates(
		current,
		recordOf(draft, seriesPart(current), constraintPart(current)),
		renames,
	);
	rememberComponentPart(next, draft);
	return next;
}

const keyOf = ({ type, name }: EntryKey) => JSON.stringify([type, name]);

const idOf = (entry: DraftEntry) =>
	entry.op === "create" && entry.id !== undefined
		? JSON.stringify([entry.type, entry.id])
		: undefined;

interface Entries {
	byKey: Map<string, DraftEntry>;
	byId: Map<string, DraftEntry>;
}

function indexed(entries: readonly DraftEntry[] = []): Entries {
	const byId = new Map<string, DraftEntry>();
	for (const entry of entries) {
		const id = idOf(entry);
		if (id !== undefined) byId.set(id, entry);
	}
	return {
		byKey: new Map(entries.map((entry) => [keyOf(entry), entry])),
		byId,
	};
}

// The same create by `id` where both carry one, and otherwise the entry of the same key.
function find(entries: Entries, entry: DraftEntry): DraftEntry | undefined {
	const id = idOf(entry);
	const same = id === undefined ? undefined : entries.byId.get(id);
	if (same !== undefined) return same;
	const named = entries.byKey.get(keyOf(entry));
	return named !== undefined && (id === undefined || idOf(named) === undefined)
		? named
		: undefined;
}

// `current`'s update with the fields `to` changed from `from` set, and those it cleared
// removed; undefined once no field is left.
function merged(
	from: DraftEntry | undefined,
	to: UpdateEntry | undefined,
	current: UpdateEntry,
): UpdateEntry | undefined {
	const was = from?.op === "update" ? from : undefined;
	const patch = { ...current.patch };
	const before = { ...current.before };
	for (const field of Object.keys(was?.patch ?? {})) {
		if (to === undefined || !Object.hasOwn(to.patch, field)) {
			delete patch[field];
			delete before[field];
		}
	}
	for (const [field, value] of Object.entries(to?.patch ?? {})) {
		if (
			was === undefined ||
			!Object.hasOwn(was.patch, field) ||
			!sameValue(was.patch[field], value)
		) {
			patch[field] = value;
			before[field] = to?.before[field];
		}
	}
	return Object.keys(patch).length === 0
		? undefined
		: { ...current, patch, before };
}

// `to`'s changes from `from`, made over `current`. An entry `to` holds as `from` did
// keeps `current`'s, and an entry of `current`'s that `to` did not change stays; an
// update both changed takes `to`'s changes field by field. Where `to` changed an entry
// to the name `current`'s holds, the entry falls back to the one `from` held, and is
// dropped only when that name is taken too.
function rebased(
	from: Draft | undefined,
	to: Draft | undefined,
	current: Draft | undefined,
): Draft | undefined {
	if (current?.entries === from?.entries) return to;
	const before = indexed(from?.entries);
	const now = indexed(current?.entries);
	const written = indexed(to?.entries);
	const mine = (to?.entries ?? []).filter(
		(entry) => find(before, entry) !== entry,
	);
	const named = new Set(mine.map(keyOf));
	const entries: DraftEntry[] = [];
	const keep = (entry: DraftEntry | undefined) => {
		if (entry === undefined) return;
		entries.push(entry);
		named.add(keyOf(entry));
	};
	for (const entry of to?.entries ?? []) {
		const theirs = find(now, entry);
		if (mine.includes(entry)) {
			keep(
				entry.op === "update" && theirs?.op === "update"
					? merged(find(before, entry), entry, theirs)
					: entry,
			);
		} else if (theirs !== undefined && !named.has(keyOf(theirs))) {
			keep(theirs);
		} else if (theirs !== undefined && !named.has(keyOf(entry))) {
			keep(entry);
		}
	}
	for (const entry of current?.entries ?? []) {
		const was = find(before, entry);
		if (find(written, entry) !== undefined || named.has(keyOf(entry))) continue;
		if (was === undefined) {
			entries.push(entry);
		} else if (entry.op === "update") {
			const kept = merged(was, undefined, entry);
			if (kept !== undefined) entries.push(kept);
		}
	}
	if (to === undefined) {
		return current === undefined || entries.length === 0
			? undefined
			: { baseVersion: current.baseVersion, entries };
	}
	const baseVersion =
		to.baseVersion !== from?.baseVersion
			? to.baseVersion
			: (current?.baseVersion ?? to.baseVersion);
	return { baseVersion, entries };
}

// A whole draft is the change from `from`, the record shown when it was written, and
// each replay over a stored copy makes that change there.
function rewriting(
	from: DraftRecord | undefined,
	draft: Draft | undefined,
): Change {
	const renames = renamesOf(from, draft);
	return (current) =>
		withComponents(
			current,
			rebased(componentPart(from), draft, componentPart(current)),
			renames,
		);
}

export function writeDraft(
	project: string,
	network: string,
	draft: Draft | undefined,
): number | undefined {
	const key = draftKey(project, network);
	return change(key, rewriting(loaded.get(key)?.record, draft));
}

// Each replay runs `edit` again, so a create it makes keeps the id its first run gave
// it, matched by type and name.
function keepingCreateIds<A extends unknown[]>(
	edit: (draft: Draft, ...rest: A) => Draft,
) {
	let made: Map<string, string> | undefined;
	return (draft: Draft, ...rest: A): Draft => {
		const held = new Set(draft.entries.map(idOf));
		const next = edit(draft, ...rest);
		const fresh = (entry: DraftEntry) =>
			idOf(entry) !== undefined && !held.has(idOf(entry));
		if (made === undefined) {
			made = new Map();
			for (const entry of next.entries) {
				if (entry.op === "create" && entry.id !== undefined && fresh(entry))
					made.set(keyOf(entry), entry.id);
			}
			return next;
		}
		const first = made;
		const entries = next.entries.map((entry) => {
			const id = first.get(keyOf(entry));
			if (entry.op !== "create" || id === undefined || !fresh(entry))
				return entry;
			const kept = { ...entry, id };
			return held.has(idOf(kept)) ? entry : kept;
		});
		return entries.every((entry, index) => entry === next.entries[index])
			? next
			: { ...next, entries };
	};
}

const writtenFields = (
	entry: DraftEntry,
): Record<string, unknown> | undefined =>
	entry.op === "update"
		? entry.patch
		: entry.op === "create"
			? entry.body
			: undefined;

const sameField = (
	a: Record<string, unknown> | undefined,
	b: Record<string, unknown> | undefined,
	field: string,
) =>
	(a !== undefined && Object.hasOwn(a, field)) ===
		(b !== undefined && Object.hasOwn(b, field)) &&
	sameValue(a?.[field], b?.[field]);

// `to`, the edit of `from`, without each field it sets or clears where the draft holds a
// series, each such field back as `from` held it: a replay over another tab's draft can
// meet a series the grid's guard never saw, and the series would take the field's place
// at the save, or fill its untouched steps from the default. `from` itself where nothing
// else of the edit is left.
function withoutWritesUnderSeries(
	from: Draft,
	to: Draft,
	series: SeriesDraft | undefined,
): Draft {
	const held = new Set(
		changedSeries(series).flatMap((each) =>
			each.removed
				? []
				: [JSON.stringify([each.type, each.component, each.attribute])],
		),
	);
	if (held.size === 0 || to === from) return to;
	const before = indexed(from.entries);
	let guarded = false;
	let other = false;
	const entries = to.entries.flatMap((entry): DraftEntry[] => {
		const was = find(before, entry);
		const fields = writtenFields(entry);
		if (fields === undefined) {
			other ||= entry !== was;
			return [entry];
		}
		const wasFields =
			was?.op === entry.op ? (writtenFields(was) ?? {}) : undefined;
		// A series follows a create's name, which this edit may change.
		const holder = was?.name ?? entry.name;
		const touched = [
			...new Set([...Object.keys(fields), ...Object.keys(wasFields ?? {})]),
		].filter((field) => !sameField(fields, wasFields, field));
		const written = touched.filter((field) =>
			held.has(JSON.stringify([entry.type, holder, field])),
		);
		other ||=
			(was !== undefined && entry.name !== was.name) ||
			touched.length > written.length;
		if (written.length === 0) return [entry];
		guarded = true;
		const kept = { ...fields };
		const fieldsBefore = entry.op === "update" ? { ...entry.before } : {};
		for (const field of written) {
			if (wasFields !== undefined && Object.hasOwn(wasFields, field)) {
				kept[field] = wasFields[field];
				if (was?.op === "update") fieldsBefore[field] = was.before[field];
			} else {
				delete kept[field];
				delete fieldsBefore[field];
			}
		}
		if (entry.op === "create") return [{ ...entry, body: kept }];
		if (entry.op !== "update") return [entry];
		return Object.keys(kept).length === 0
			? []
			: [{ ...entry, patch: kept, before: fieldsBefore }];
	});
	const after = indexed(to.entries);
	for (const was of from.entries) {
		if (was.op !== "update" || find(after, was) !== undefined) continue;
		const fields = Object.keys(was.patch);
		const written = fields.filter((field) =>
			held.has(JSON.stringify([was.type, was.name, field])),
		);
		if (written.length === 0) continue;
		guarded = true;
		if (written.length === fields.length) {
			entries.push(was);
			continue;
		}
		other = true;
		entries.push({
			...was,
			patch: Object.fromEntries(
				written.map((field) => [field, was.patch[field]]),
			),
			before: Object.fromEntries(
				written.flatMap((field) =>
					Object.hasOwn(was.before, field) ? [[field, was.before[field]]] : [],
				),
			),
		});
	}
	if (!guarded) return to;
	return other || entries.length !== from.entries.length
		? { ...to, entries }
		: from;
}

// The life of the network's draft as this tab shows it: undefined while it has none.
export function draftLife(
	project: string,
	network: string,
): string | undefined {
	return loaded.get(draftKey(project, network))?.life;
}

// A draft started here holds `baseVersion`, unless the network's draft already holds
// series, whose base it then shares. `edit` runs again on every draft the edit is applied
// to, another tab's included, until it is stored, and is given that draft's life. A
// field it writes where that draft holds a series is left out; where that leaves nothing,
// `settle` hears "changed".
export function updateDraft(
	project: string,
	network: string,
	baseVersion: string,
	edit: (draft: Draft, life: string | undefined) => Draft,
	settle?: (outcome: WriteOutcome) => void,
	// A `whole` write is taken or refused as a whole, so one field under a series refuses
	// the others too.
	{ whole = false }: { whole?: boolean } = {},
): number | undefined {
	const key = draftKey(project, network);
	const replayed = keepingCreateIds(edit);
	const held = loaded.get(key);
	if (held !== undefined) {
		const prev =
			componentPart(held.record) ??
			emptyDraft(held.record?.baseVersion ?? baseVersion);
		if (replayed(prev, held.life) === prev) {
			// An edit an earlier write failed to store is stored now, as the user asked.
			if (logs.get(key)?.some((operation) => !operation.writing))
				void write(key);
			settle?.("stored");
			return undefined;
		}
	}
	let conflicted = false;
	return change(
		key,
		(current, life) => {
			const part =
				componentPart(current) ??
				emptyDraft(current?.baseVersion ?? baseVersion);
			const written = replayed(part, life);
			const edited = withoutWritesUnderSeries(
				part,
				written,
				seriesPart(current),
			);
			conflicted =
				written !== part && (edited === part || (whole && edited !== written));
			return conflicted || edited === part
				? current
				: withComponents(current, edited);
		},
		{ settle, conflicted: () => conflicted },
	);
}

/**
 * As `updateDraft` and `updateSeries` in one write, so one Undo takes both back and a
 * refusal leaves neither. `series` is given the series part once `components` has
 * written, and answers undefined where it cannot apply. A draft resting on another
 * version than `baseVersion` takes nothing and settles as "changed". A `components` that
 * changes nothing leaves the series out too.
 */
export function updateDraftWithSeries(
	project: string,
	network: string,
	baseVersion: string,
	components: (draft: Draft, life: string | undefined) => Draft,
	series: (part: SeriesDraft) => SeriesDraft | undefined,
	settle?: (outcome: WriteOutcome) => void,
): number | undefined {
	const key = draftKey(project, network);
	const replayed = keepingCreateIds(components);
	let conflicted = false;
	return change(
		key,
		(current, life) => {
			const held =
				componentPart(current) ??
				emptyDraft(current?.baseVersion ?? baseVersion);
			const written = replayed(held, life);
			conflicted = false;
			if (written === held) return current;
			const next = withComponents(current, written);
			const part = seriesPart(next) ?? {
				baseVersion: next?.baseVersion ?? baseVersion,
				changes: {},
			};
			const edited =
				held.baseVersion === baseVersion && part.baseVersion === baseVersion
					? series(part)
					: undefined;
			conflicted = edited === undefined;
			if (edited === undefined) return current;
			return recordOf(componentPart(next), edited, constraintPart(next));
		},
		{ settle, reports: true, conflicted: () => conflicted },
	);
}

// As `updateDraft`, for the custom constraints' changes, which rest on the draft's base.
export function updateConstraints(
	project: string,
	network: string,
	baseVersion: string,
	edit: (draft: Draft) => Draft,
	settle?: (outcome: WriteOutcome) => void,
): number | undefined {
	const key = draftKey(project, network);
	const replayed = keepingCreateIds(edit);
	const partOf = (record: DraftRecord | undefined) =>
		constraintPart(record) ?? emptyDraft(record?.baseVersion ?? baseVersion);
	const held = loaded.get(key);
	if (held !== undefined) {
		const prev = partOf(held.record);
		if (replayed(prev) === prev) {
			if (logs.get(key)?.some((operation) => !operation.writing))
				void write(key);
			settle?.("stored");
			return undefined;
		}
	}
	return change(
		key,
		(current) => {
			const part = partOf(current);
			const edited = replayed(part);
			return edited === part
				? current
				: recordOf(componentPart(current), seriesPart(current), edited);
		},
		{ settle },
	);
}

// An axis not recorded, on the same version, is no conflict; two recorded must match.
const axesAgree = (a?: AxisFingerprint, b?: AxisFingerprint) =>
	a === undefined ||
	b === undefined ||
	(a.count === b.count &&
		a.first === b.first &&
		a.last === b.last &&
		a.digest === b.digest);

const createAt = (
	record: DraftRecord | undefined,
	type: string,
	name: string,
) =>
	componentPart(record)?.entries.find(
		(entry): entry is CreateEntry =>
			entry.op === "create" && entry.type === type && entry.name === name,
	);

export const createIdOf = (
	record: DraftRecord | undefined,
	type: string,
	name: string,
): string | undefined => createAt(record, type, name)?.id;

// A create with no id, as the old app wrote: bound by its name, which must still
// name a create with no id.
export const NO_ID: unique symbol = Symbol("no id");

// The create an edit is bound to: its id, NO_ID, null for a component the draft did not
// create, or undefined to bind it at its first run.
export type CreateBinding = string | null | typeof NO_ID | undefined;
/** `null` where the draft creates no such component, `undefined` for a create without an id. */
export const createBindingOf = (
	record: DraftRecord | undefined,
	type: string,
	name: string,
): string | null | undefined => {
	const create = createAt(record, type, name);
	return create === undefined ? null : create.id;
};

/**
 * As `updateDraft`, for the series at `address`, which `edit` is given as it stands in
 * each draft the edit is replayed over. `baseVersion` is the version the edit was made
 * on. Its first run binds it to the series' axis, and to the create of the component,
 * by id, where the draft creates it, else to there being none, or to `createId`, the
 * create the edit began on;
 * a `createId` of null binds it to a component the draft did not create, and a create
 * with no id is bound to a create with no id under its name.
 * A `conditional` edit is queued though it changes nothing in the draft this tab
 * holds, as it may change the stored one. A run over series resting on another
 * version or axis, over a draft that no longer holds that create, or over one that
 * deletes the component, applies nothing and settles as "changed", since a timestep's
 * index means nothing on another axis. Cells or values the edit writes take the place
 * of a removal there. A "changed" settles with its `SeriesRefusal` where a run refused.
 */
export function updateSeries(
	project: string,
	network: string,
	baseVersion: string,
	address: SeriesAddress,
	edit: (series: SeriesDraft, at: SeriesAddress) => SeriesDraft,
	settle?: (outcome: WriteOutcome, reason?: SeriesRefusal) => void,
	{
		createId,
		conditional = false,
		reports = false,
		axis,
	}: {
		createId?: CreateBinding;
		conditional?: boolean;
		reports?: boolean;
		// The axis the edit was made on: a run over series recorded on another one applies
		// nothing and settles as changed, for that reason.
		axis?: AxisFingerprint;
	} = {},
): number | undefined {
	return updateSeriesAt(
		project,
		network,
		baseVersion,
		[address],
		(series, [at = address]) => edit(series, at),
		settle,
		{ createIds: [createId], conditional, reports, ...(axis && { axis }) },
	);
}

/**
 * As `updateSeries`, for the series at every one of `addresses` in one change, which
 * one Undo takes back. `edit` is given each address as it stands in the draft, in the
 * order given, and the whole draft it runs over. Each address is bound to its own
 * create, or to its entry of `createIds`; a run over a draft that no longer holds any
 * one of them, or that deletes any one of their components, applies nothing at all. So does a run where `refuse` holds of the
 * series as they stand, before the edit, or where they rest on an axis other than
 * `axis`, the one the edit was made on.
 */
export function updateSeriesAt(
	project: string,
	network: string,
	baseVersion: string,
	addresses: readonly SeriesAddress[],
	edit: (
		series: SeriesDraft,
		ats: readonly SeriesAddress[],
		record: DraftRecord | undefined,
	) => SeriesDraft,
	settle?: (outcome: WriteOutcome, reason?: SeriesRefusal) => void,
	{
		createIds,
		conditional = false,
		reports = false,
		refuse,
		axis,
	}: {
		createIds?: readonly CreateBinding[];
		conditional?: boolean;
		reports?: boolean;
		refuse?: (series: SeriesDraft, ats: readonly SeriesAddress[]) => boolean;
		axis?: AxisFingerprint;
	} = {},
): number | undefined {
	const key = draftKey(project, network);
	const partOf = (record: DraftRecord | undefined): SeriesDraft =>
		seriesPart(record) ?? {
			baseVersion: record?.baseVersion ?? baseVersion,
			changes: {},
		};
	const targetIn = (
		record: DraftRecord | undefined,
		address: SeriesAddress,
		id: CreateBinding,
	) => {
		if (id === undefined) return address;
		if (id === NO_ID) {
			const entry = createAt(record, address.type, address.component);
			return entry !== undefined && entry.id === undefined
				? address
				: undefined;
		}
		if (id === null)
			return createAt(record, address.type, address.component) === undefined
				? address
				: undefined;
		const entry = componentPart(record)?.entries.find(
			(each) =>
				each.op === "create" && each.type === address.type && each.id === id,
		);
		return entry && { ...address, component: entry.name };
	};
	const idsIn = (record: DraftRecord | undefined) =>
		addresses.map((address, index) => {
			const id = createIds?.[index];
			if (id !== undefined) return id;
			const entry = createAt(record, address.type, address.component);
			return entry === undefined ? null : (entry.id ?? NO_ID);
		});
	// Every address as it stands in `record`, or undefined when any one's create is gone
	// or its component deleted.
	const resolveIn = (
		record: DraftRecord | undefined,
		ids: readonly CreateBinding[],
	): SeriesAddress[] | undefined => {
		const components = componentPart(record);
		const ats = addresses.map((address, index) =>
			targetIn(record, address, ids[index]),
		);
		return ats.every(
			(at) =>
				at !== undefined &&
				(components === undefined ||
					deletedBy(components, { type: at.type, name: at.component }) ===
						undefined),
		)
			? (ats as SeriesAddress[])
			: undefined;
	};
	const otherAxis = (part: SeriesDraft) =>
		axis !== undefined &&
		part.baseAxis !== undefined &&
		!axisCompatible(part.baseAxis, axis);
	const held = loaded.get(key);
	const early = held === undefined ? undefined : idsIn(held.record);
	if (held !== undefined && early !== undefined) {
		const prev = partOf(held.record);
		const ats = resolveIn(held.record, early);
		const why =
			prev.baseVersion !== baseVersion
				? "version"
				: otherAxis(prev)
					? "axis"
					: ats === undefined
						? "gone"
						: refuse?.(prev, ats)
							? "series"
							: undefined;
		if (why !== undefined || ats === undefined) {
			settle?.("changed", why);
			return undefined;
		}
		if (!conditional && edit(prev, ats, held.record) === prev) {
			if (logs.get(key)?.some((operation) => !operation.writing))
				void write(key);
			settle?.("stored");
			return undefined;
		}
	}
	let bound:
		| {
				axis?: AxisFingerprint;
				createIds: readonly CreateBinding[];
		  }
		| undefined;
	// Why the last run applied nothing, and why the replay that decided the outcome did.
	let refusal: SeriesRefusal | undefined;
	let decided: SeriesRefusal | undefined;
	return change(
		key,
		(current) => {
			const part = partOf(current);
			bound ??= { axis: part.baseAxis, createIds: early ?? idsIn(current) };
			const resolved = resolveIn(current, bound.createIds);
			refusal =
				part.baseVersion !== baseVersion
					? "version"
					: !axesAgree(part.baseAxis, bound.axis) || otherAxis(part)
						? "axis"
						: resolved === undefined
							? "gone"
							: refuse?.(part, resolved)
								? "series"
								: undefined;
			if (refusal !== undefined || resolved === undefined) return current;
			const edited = resolved.reduce(
				(each, at) => writtenOverRemoval(each, at),
				edit(part, resolved, current),
			);
			return edited === part
				? current
				: recordOf(componentPart(current), edited, constraintPart(current));
		},
		{
			settle:
				settle &&
				((outcome) =>
					settle(outcome, outcome === "changed" ? decided : undefined)),
			reports,
			// Asked straight after the replay that decides the outcome: a refresh may run the
			// edit again before it settles.
			conflicted: () => {
				decided = refusal;
				return refusal !== undefined;
			},
		},
	);
}

// Deletes the draft only as it stood at `revision`, the one its confirmation showed, and
// only over the record this tab rests on; otherwise it deletes nothing and resolves to
// "changed". The draft shows the Discard only once it is stored.
export function discardDraft(
	project: string,
	network: string,
	revision: number,
): Promise<WriteOutcome> {
	const key = draftKey(project, network);
	const shown =
		(revisions.get(key) ?? 0) === revision ? (drafted.get(key) ?? 0) : -1;
	return holdUnload(
		new Promise<WriteOutcome>((resolve) => {
			whenDecided(
				key,
				() => {
					if (refusedHere(key, resolve)) return;
					whenLoaded(key, () => {
						if (refusedHere(key, resolve)) return;
						append(key, {
							kind: "discard",
							apply: () => undefined,
							revision: shown,
							settle: resolve,
						});
						void write(key);
					});
				},
				() => resolve("refused"),
			);
		}),
	);
}

// Takes back the edit `operation`, whose draft before it was `record`, both parts, so a
// removed component's series come back with it. An edit not yet stored leaves the log.
// A stored one is restored only over the record that holds it, so another write since,
// this tab's or another's, stays.
export function undoEdit(
	project: string,
	network: string,
	operation: number | undefined,
	record: DraftRecord | undefined,
): void {
	const key = draftKey(project, network);
	if (access.get(key) === "pending" || refusedHere(key)) return;
	const log = logs.get(key) ?? [];
	const pending = log.find((each) => each.id === operation && !each.writing);
	if (pending !== undefined) {
		const life = loaded.get(key)?.life;
		logs.set(
			key,
			log.filter((each) => each !== pending),
		);
		pending.settle?.("changed");
		keepLife(key, life);
		refresh(key);
		return;
	}
	const writing = log.some((each) => each.id === operation);
	const restore = append(key, {
		kind: "restore",
		apply: () => record,
		target: operation,
		...(writing ? {} : { over: bases.get(key) }),
		settle: (outcome) => {
			if (outcome !== "changed") return;
			toast.add({
				id: UNDO_DROPPED,
				title: t`Another tab changed the draft, so Undo was not applied.`,
				type: "warning",
			});
		},
	});
	show(key, restore);
	void write(key);
}

// Takes an edit this tab made out of the log while it is not being written, whatever
// edits and Undos followed it, which replay over the draft without it. For a caller
// whose edit was refused and must not land with a later write. Answers whether it
// took one out; the redraw that follows moves the draft's revision on.
export function dropPendingEdit(
	project: string,
	network: string,
	operation: number | undefined,
): boolean {
	const key = draftKey(project, network);
	const log = logs.get(key) ?? [];
	const pending = log.find(
		(each) => each.id === operation && each.kind === "edit" && !each.writing,
	);
	if (pending === undefined) return false;
	const life = loaded.get(key)?.life;
	logs.set(
		key,
		log.filter((each) => each !== pending && each.target !== pending.id),
	);
	keepLife(key, life);
	refresh(key);
	return true;
}

// Takes out of the draft what the save of `saved` sent, keeping what another tab
// added while it was in flight. `life` is the draft's life when the save took it.
export function clearSaved(
	project: string,
	network: string,
	saved: DraftRecord,
	life?: string,
): Promise<WriteOutcome> {
	return new Promise((resolve) => {
		change(
			draftKey(project, network),
			// A draft of another life was begun after the one sent, by a Discard, and a
			// change sent that it lacks was never taken back from it.
			(current, held) =>
				withoutSaved(current, saved, life === undefined || held === life),
			{ settle: resolve, reports: true },
		);
	});
}

// `log` replayed over `stored` as a write would replay it, and the edits that applied
// nothing for a conflict.
function replayed(
	key: string,
	log: Operation[],
	stored: Stored,
): Shown & { conflicted: Operation[] } {
	const conflicted: Operation[] = [];
	const shown = log.reduce<Shown>(
		(shown, operation) => {
			if (!lands(key, operation, stored)) return shown;
			if (!madeOn(key, operation, stored)) {
				conflicted.push(operation);
				return shown;
			}
			const next = step(shown, operation);
			if (operation.conflicted?.()) conflicted.push(operation);
			return next;
		},
		{ record: stored.record, life: stored.life },
	);
	return { ...shown, conflicted };
}

// Writes `to` only over `from`, the record a Re-apply was planned on, checked against
// the stored record in the same transaction. Another tab's write since then becomes
// the base, this tab's unstored edits made over the old one leave the draft, and
// nothing is written ("changed"). A write the browser refuses changes nothing, here or
// stored.
export function replaceDraft(
	project: string,
	network: string,
	from: DraftRecord,
	to: DraftRecord | undefined,
): Promise<WriteOutcome> {
	return replaceOnce(project, network, from, to, false);
}

// `healed` once this tab, finding a later grant's token, has fenced the draft again:
// the retry checks the stored record and the draft it was planned on afresh.
async function replaceOnce(
	project: string,
	network: string,
	from: DraftRecord,
	to: DraftRecord | undefined,
	healed: boolean,
): Promise<WriteOutcome> {
	const key = draftKey(project, network);
	if (!(await decided(key)) || refusedHere(key)) return "refused";
	await load(key);
	if (refusedHere(key)) return "refused";
	const begun = generation;
	stamped += 1;
	const stamp = `${freshToken()}.${stamped}`;
	let found: Stored | undefined;
	let captured: Operation[] = [];
	let written: Stored | undefined;
	let fenced = false;
	let replaced = false;
	let replacedBy: string | undefined;
	const grant = grantOf(key);
	const write = runWrite<unknown>((store, meta) =>
		granted(
			key,
			grant,
			meta,
			() => {
				const read = store.get(key);
				read.onsuccess = () => {
					found = storedOf(read.result);
					captured = [...(logs.get(key) ?? [])];
					if (!rests(bases.get(key), found) || loaded.get(key)?.record !== from)
						return;
					const life = to === undefined ? undefined : loaded.get(key)?.life;
					written = {
						record: to,
						stamp: to === undefined ? undefined : stamp,
						present: to !== undefined,
						life,
					};
					if (to === undefined) store.delete(key);
					else store.put({ ...to, stamp, life }, key);
				};
				return read;
			},
			(outrun, by) => {
				fenced = true;
				replaced = outrun;
				replacedBy = by;
			},
		),
	).then(
		() => true,
		() => false,
	);
	const stored = await holdUnload(write);
	if (stored && begun === generation && fenced && replaced && !healed)
		return (await fenceAgain(key, replacedBy))
			? replaceOnce(project, network, from, to, true)
			: "refused";
	if (!stored || begun !== generation || fenced || found === undefined)
		return "refused";
	if (written === undefined) {
		confirm(key, found);
		return "changed";
	}
	settle(key, (operation) => captured.includes(operation), "stored");
	unbased.delete(key);
	advance(key, found, written);
	rebase(key, written);
	refresh(key);
	listen().postMessage(key);
	return "stored";
}

// Moves a network's draft, both parts on the versions they were drafted on, to its
// new name, in one transaction: the new name's check, the copy and the old name's
// removal land together or not at all. The stored draft is the one moved, with this
// tab's edits not yet stored replayed over it, so another tab's edit moves with it and
// a draft another tab discarded is not brought back. A draft the new name already
// holds is kept ("kept"), and the old name's then stays put; so does a move the browser
// refuses, and a stored draft this build cannot read ("refused"). A draft the replay
// empties moves nowhere and leaves the old name ("none").
// `destination` is the token a rename's hold of the new name's lock stored. `onto` is a
// version that differs from `onto.from` only in the name: a part of the draft resting
// on `onto.from` moves onto it.
export function moveDraft(
	project: string,
	from: string,
	to: string,
	destination?: string,
	onto?: { from: string; to: string },
): Promise<"moved" | "kept" | "none" | "refused"> {
	return moveDraftBetween(project, from, project, to, destination, onto);
}

async function moveDraftBetween(
	fromProject: string,
	from: string,
	toProject: string,
	to: string,
	destination?: string,
	onto?: { from: string; to: string },
): Promise<"moved" | "kept" | "none" | "refused"> {
	const source = draftKey(fromProject, from);
	const target = draftKey(toProject, to);
	// Where Web Locks exists a move needs this tab to hold the source's lock, as a claim
	// or `holdNetwork` does; without it every tab moves drafts unchecked.
	const unclaimed = !access.has(source);
	if (unclaimed && "locks" in navigator) return "refused";
	if (!(await decided(source)) || refusedHere(source, undefined, unclaimed))
		return "refused";
	await Promise.all([load(source), load(target)]);
	if (
		loaded.get(source)?.record !== undefined &&
		loaded.get(target)?.record !== undefined
	)
		return "kept";
	const begun = generation;
	stamped += 1;
	const stamp = `${freshToken()}.${stamped}`;
	const found: {
		held?: Stored;
		source?: Stored;
		captured: Operation[];
		conflicted: Operation[];
		dropped: Operation[];
		moved?: Stored;
		emptied?: boolean;
		unmade?: boolean;
	} = { captured: [], conflicted: [], dropped: [] };
	let unreadable = false;
	const grant = grantOf(source, unclaimed);
	const refuse = () => {
		unreadable = true;
	};
	const write = runWrite<unknown>((store, meta) =>
		granted(
			source,
			grant,
			meta,
			() =>
				granted(
					target,
					destination,
					meta,
					() => {
						const read = store.get(source);
						const retire = () => {
							if (!unclaimed) meta.put(true, retiredMark(source));
							meta.delete(retiredMark(target));
						};
						read.onsuccess = () => {
							found.source = storedOf(read.result);
							if (found.source.present && found.source.record === undefined) {
								unreadable = true;
								return;
							}
							// As a write does: over another tab's write since this tab last read
							// the draft, the draft moves as stored, without this tab's changes.
							const log = logs.get(source) ?? [];
							const superseded =
								access.has(source) &&
								bases.has(source) &&
								!rests(bases.get(source), found.source);
							found.captured = superseded ? [] : [...log];
							found.dropped = superseded ? [...log] : [];
							const stored = found.source;
							found.unmade = found.captured.some(
								(operation) => !madeOn(source, operation, stored),
							);
							const replay = replayed(source, found.captured, found.source);
							const { life, conflicted } = replay;
							const record =
								replay.record !== undefined && onto !== undefined
									? movedOnto(replay.record, onto.from, onto.to)
									: replay.record;
							found.conflicted = conflicted;
							if (record === undefined) {
								retire();
								if (!found.source.present) return;
								found.emptied = true;
								store.delete(source);
								return;
							}
							const held = store.get(target);
							held.onsuccess = () => {
								if (held.result !== undefined) {
									found.held = storedOf(held.result);
									return;
								}
								found.moved = { record, stamp, present: true, life };
								store.put({ ...record, stamp, life }, target);
								store.delete(source);
								retire();
							};
						};
						return read;
					},
					refuse,
				),
			refuse,
		),
	).then(
		() => true,
		() => false,
	);
	const stored = await holdUnload(write);
	if (!stored || begun !== generation || unreadable) return "refused";
	if (found.held !== undefined) {
		confirm(target, found.held);
		return "kept";
	}
	if (found.source === undefined) return "refused";
	// An edit the replay skipped can never land, whether or not anything moved.
	settle(
		source,
		(operation) =>
			found.conflicted.includes(operation) || found.dropped.includes(operation),
		"changed",
	);
	if (found.dropped.length > 0 || found.unmade) warnSuperseded();
	if (!unclaimed) retired.add(source);
	retired.delete(target);
	if (found.moved === undefined && !found.emptied) {
		confirm(source, found.source);
		return "none";
	}
	settle(source, (operation) => found.captured.includes(operation), "stored");
	unbased.delete(source);
	rebase(source, storedOf(undefined));
	if (found.moved !== undefined) rebase(target, found.moved);
	refresh(source);
	listen().postMessage(source);
	if (found.moved === undefined) return "none";
	refresh(target);
	listen().postMessage(target);
	return "moved";
}

/**
 * The networks of the project with a draft stored here, or loaded in this tab. Rejects
 * when the stored drafts cannot be read, unless `tolerant`, which counts only the
 * drafts this tab holds.
 */
export async function projectDrafts(
	project: string,
	tolerant = false,
): Promise<string[]> {
	const prefix = `${project}/`;
	let stored: IDBValidKey[] = [];
	try {
		stored = (await run("readonly", (store) => store.getAllKeys())) ?? [];
	} catch (error) {
		if (!tolerant) throw error;
	}
	return [
		...new Set(
			[...stored, ...loaded.keys()].flatMap((key) =>
				typeof key === "string" && key.startsWith(prefix)
					? [key.slice(prefix.length)]
					: [],
			),
		),
	];
}

// Moves every draft of the project's networks to the project's new name, each as
// `moveDraft` does, and gives each network's outcome; with `held`, only those
// networks', as the ones whose locks a rename holds.
export async function moveProjectDrafts(
	from: string,
	to: string,
	held?: ReadonlySet<string>,
): Promise<
	{ network: string; moved: Awaited<ReturnType<typeof moveDraft>> }[]
> {
	return Promise.all(
		(await projectDrafts(from, true)).map(async (network) => ({
			network,
			moved:
				held === undefined || held.has(network)
					? await moveDraftBetween(from, network, to, network)
					: ("refused" as const),
		})),
	);
}

export const writerToken = (project: string, network: string) =>
	tokens.get(draftKey(project, network));

// A claim of a network made under a renamed one's old name, with no fence to clear the
// mark: its writes land there again.
export async function reviveDraft(
	project: string,
	network: string,
): Promise<void> {
	const key = draftKey(project, network);
	retired.delete(key);
	if (!reviving.has(key)) revivedAfter.set(key, operations);
	reviving.set(key, (reviving.get(key) ?? 0) + 1);
	await holdUnload(
		runWrite<IDBValidKey | undefined>((_, meta) => {
			const mark = meta.getKey(retiredMark(key));
			mark.onsuccess = () => {
				if (mark.result !== undefined) meta.delete(retiredMark(key));
			};
			return mark;
		}),
	)
		.catch(() => undefined)
		.finally(() => {
			const left = (reviving.get(key) ?? 1) - 1;
			if (left > 0) reviving.set(key, left);
			else {
				reviving.delete(key);
				revivedAfter.delete(key);
			}
		});
}

// A network another tab renamed: this tab stores no more edits under its old name.
export function retireDraft(project: string, network: string): void {
	retired.add(draftKey(project, network));
}

/**
 * Deletes the draft of a network the server deleted, or with no `network` the drafts of
 * every network in a deleted project, edits not yet stored included. The tab forgets
 * them even when the browser refuses the delete.
 */
export async function forgetDrafts(
	project: string,
	network?: string,
): Promise<void> {
	const keys =
		network === undefined
			? (await projectDrafts(project, true)).map((each) =>
					draftKey(project, each),
				)
			: [draftKey(project, network)];
	if (keys.length === 0) return;
	const begun = generation;
	const deleted = await holdUnload(
		run<undefined>("readwrite", (store) =>
			keys.map((key) => store.delete(key)).at(-1),
		).then(
			() => true,
			() => false,
		),
	);
	if (begun !== generation) return;
	for (const key of keys) {
		settle(key, () => true, "changed");
		unbased.delete(key);
		rebase(key, storedOf(undefined));
		refresh(key);
		if (deleted) listen().postMessage(key);
	}
}

export const draftDecided = (project: string, network: string) =>
	decided(draftKey(project, network));

export const draftStuck = (project: string, network: string) =>
	blocked.has(draftKey(project, network));

export const draftAccess = (
	project: string,
	network: string,
): DraftAccess | undefined => access.get(draftKey(project, network));

// Undefined ends the lock's say over the draft. A `stuck` reader is one whose own
// fence the browser refused.
export function setDraftAccess(
	project: string,
	network: string,
	to: DraftAccess | undefined,
	stuck = false,
): void {
	const key = draftKey(project, network);
	if ((to === "writer" || to === "pending") && access.get(key) !== to)
		retired.delete(key);
	if (to !== "writer") tokens.delete(key);
	const wasStuck = blocked.has(key);
	if (to === "reader" && stuck) blocked.add(key);
	else blocked.delete(key);
	if (access.get(key) === to && wasStuck === blocked.has(key)) return;
	if (to === undefined) access.delete(key);
	else access.set(key, to);
	bump(key, false);
	notify();
	if (to === "pending") return;
	const acts = deciding.get(key) ?? [];
	deciding.delete(key);
	for (const { act } of acts) act();
}

/**
 * For a tab granted the lock at `grantedTime`: stores a fresh token in the meta store,
 * which fences off the writes of any tab that held the lock before, then reads the
 * draft again where another tab has written it since, so an edit made once it resolves
 * rests on that tab's write. Stores nothing once `current` no longer holds, or over a
 * later grant's token. A token of the same time says nothing of which grant came first,
 * so it is replaced only where the lock manager shows this tab holding the lock.
 * Resolves whether it stored the token.
 *
 * With `over`, for a tab the lock manager shows holding the lock, grant times are not
 * compared: the token replaces exactly `over`, the later token a write found, but not a
 * token stored since, which a later grant may have stored after the lock manager
 * answered.
 *
 * `unmarked` hears that the fence it stored also cleared the network's retirement mark.
 */
export async function takeDraftWrites(
	project: string,
	network: string,
	current: () => boolean,
	grantedTime: number,
	over?: string,
	unmarked?: () => void,
): Promise<boolean> {
	const key = draftKey(project, network);
	const token = `${grantedTime}:${freshToken()}`;
	await loading.get(key);
	const begun = generation;
	let stored = false;
	let cleared = false;
	let tied: string | undefined;
	const taken = runWrite<IDBValidKey[]>((_, meta) => {
		const held = meta.getAllKeys(fenceRange(key));
		held.onsuccess = () => {
			const latest = latestToken(held.result, key);
			// A later grant's token supersedes this one, unless its time is still to come,
			// which only a clock that went back leaves.
			if (
				!current() ||
				(over === undefined
					? latest !== undefined &&
						precedes(token, latest) &&
						grantedAt(latest) <= Date.now()
					: latest !== over)
			) {
				if (
					over === undefined &&
					latest !== undefined &&
					grantedAt(latest) === grantedTime
				)
					tied = latest;
				return;
			}
			for (const each of held.result) meta.delete(each);
			meta.put(true, `${fencePrefix(key)}${token}`);
			const mark = meta.getKey(retiredMark(key));
			mark.onsuccess = () => {
				if (mark.result === undefined) return;
				meta.delete(retiredMark(key));
				cleared = true;
			};
			stored = true;
		};
		return held;
	}).then(
		() => stored,
		() => false,
	);
	const fenced = await holdUnload(taken);
	if (begun !== generation || !current()) return false;
	if (!fenced) return tied !== undefined && fenceAgain(key, tied);
	tokens.set(key, token);
	if (cleared) unmarked?.();
	if (loaded.has(key)) await readAgain(key);
	return true;
}

// Puts back a retirement mark `takeDraftWrites` cleared, for a rename that was not made.
export function markRetired(project: string, network: string): Promise<void> {
	const key = draftKey(project, network);
	return holdUnload(
		runWrite<IDBValidKey>((_, meta) => meta.put(true, retiredMark(key))).then(
			() => undefined,
			() => undefined,
		),
	);
}

// Reads the draft again unless the store still holds this tab's last stamp.
async function readAgain(key: string) {
	const begun = generation;
	const stamp = bases.get(key)?.stamp;
	const holding =
		stamp === undefined
			? undefined
			: await run<IDBValidKey | undefined>("readonly", (store) =>
					store.index(STAMPS).getKey(stamp),
				).catch(() => undefined);
	if (holding === key) return;
	const found = await readStored(key);
	if (found !== undefined && begun === generation) confirm(key, found);
}

// Takes every change this tab has not yet stored out of the draft, for a tab that
// stops writing it. Answers how many edits it took.
export function dropUnstored(project: string, network: string): number {
	const key = draftKey(project, network);
	const left = (logs.get(key) ?? []).filter((operation) => !operation.writing);
	if (left.length === 0) return 0;
	settle(key, (operation) => left.includes(operation), "refused");
	refresh(key);
	return left.filter((operation) => operation.kind === "edit").length;
}

// Changes on every write, on a draft another tab wrote, even one that leaves the draft
// as it was, and when this tab gains or loses the right to write it, so a caller can
// tell its own write from a later one.
export const draftRevision = (project: string, network: string): number =>
	revisions.get(draftKey(project, network)) ?? 0;

// Whether no change is waiting to join the log or being written, read without waiting.
export const draftsIdle = (): boolean =>
	waiting.size === 0 && unsettled.size === 0;

// Resolves once every change begun so far, a rename still reading included, has been
// stored or refused.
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
	bases.clear();
	unbased.clear();
	for (const log of logs.values()) {
		for (const operation of log) {
			if (operation.kind === "edit") operation.settle?.("changed");
		}
	}
	logs.clear();
	loaded.clear();
	loading.clear();
	unread.clear();
	access.clear();
	blocked.clear();
	tokens.clear();
	retired.clear();
	refencing.clear();
	for (const acts of deciding.values()) {
		for (const { done, cancel } of acts) {
			cancel?.();
			done();
		}
	}
	deciding.clear();
	warnedUnstored = false;
	warnedLarge = false;
}
