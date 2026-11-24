import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import {
	type Draft,
	type DraftEntry,
	type EntryKey,
	emptyDraft,
	sameValue,
	type UpdateEntry,
} from "@/features/drafts/draft";
import {
	componentPart,
	type DraftRecord,
	followCreates,
	isDraftRecord,
	type Renames,
	recordOf,
	rememberComponentPart,
	renamesOf,
	seriesPart,
	valueCount,
	withoutSaved,
} from "@/features/drafts/record";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { toast } from "@/ui/toast";

const DATABASE = "conductor";
const VERSION = 4;
export const DRAFT_STORE = "drafts";
const STAMPS = "stamp";
const STORES = [DRAFT_STORE, "series-drafts", "meta"];
const CHANNEL = "conductor.drafts";
const BLOCKED = "conductor.drafts.blocked";
const UNDO_DROPPED = "conductor.drafts.undo-dropped";

export const DRAFT_VALUE_CAP = 2_000_000;

export const draftKey = (project: string, network: string) =>
	`${project}/${network}`;

type Change = (
	record: DraftRecord | undefined,
	life: string | undefined,
) => DraftRecord | undefined;

export type WriteOutcome = "stored" | "refused" | "changed";

interface Stored {
	record: DraftRecord | undefined;
	stamp: string | undefined;
	present: boolean;
	life: string | undefined;
}

interface Shown {
	record: DraftRecord | undefined;
	life: string | undefined;
}

const UNMARKED = "unmarked";

interface Operation {
	id: number;
	kind: "edit" | "restore" | "discard";
	apply: Change;
	target?: number;
	over?: Stored;
	revision?: number;
	settle?: (outcome: WriteOutcome) => void;
	reports?: boolean;
	life: string;
	writing: boolean;
	shown?: boolean;
}

const bases = new Map<string, Stored>();
const unbased = new Map<string, string>();
const logs = new Map<string, Operation[]>();
const loaded = new Map<string, Shown>();
const loading = new Map<string, Promise<void>>();
const unread = new Set<string>();
const revisions = new Map<string, number>();
let operations = 0;
let stamped = 0;
const listeners = new Set<() => void>();
let channel: BroadcastChannel | undefined;
let opened: Promise<IDBDatabase> | undefined;
let warnedUnstored = false;
let warnedLarge = false;
let generation = 0;
const waiting = new Set<Promise<unknown>>();
const unsettled = new Set<Promise<unknown>>();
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
			db.onversionchange = () => {
				db.close();
				opened = undefined;
			};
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

function run<T>(
	mode: IDBTransactionMode,
	act: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
	const next = queue.then(async () => {
		const db = await database();
		return new Promise<T | undefined>((resolve, reject) => {
			const transaction = db.transaction(DRAFT_STORE, mode);
			const request = act(transaction.objectStore(DRAFT_STORE));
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

const bump = (key: string) => revisions.set(key, (revisions.get(key) ?? 0) + 1);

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

const rests = (base: Stored | undefined, found: Stored) =>
	base === undefined ? !found.present : sameStored(base, found);

async function readStored(key: string): Promise<Stored | undefined> {
	try {
		return storedOf(await run<unknown>("readonly", (store) => store.get(key)));
	} catch {
		return undefined;
	}
}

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

function carried(key: string, stored: Stored): Stored {
	const life = unbased.get(key);
	unbased.delete(key);
	return stored.present || life === undefined ? stored : { ...stored, life };
}

function keepLife(key: string, life: string | undefined) {
	if (life === undefined || view(key).life !== undefined) return;
	const base = bases.get(key);
	if (base === undefined) unbased.set(key, life);
	else bases.set(key, { ...base, life });
}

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

function confirm(key: string, stored: Stored) {
	if (rests(bases.get(key), stored)) {
		if (!bases.has(key)) bases.set(key, carried(key, stored));
		unread.delete(key);
		return;
	}
	rebase(key, stored);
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

function readLoaded(key: string): Shown | undefined {
	const entry = loaded.get(key);
	if (entry === undefined) {
		void load(key);
	}
	return entry;
}

function flush(key: string): Promise<void> {
	const begun = generation;
	stamped += 1;
	const stamp = `${freshToken()}.${stamped}`;
	const seen = new Set((logs.get(key) ?? []).map(({ id }) => id));
	let found: Stored | undefined;
	let captured: Operation[] = [];
	let written: Stored | undefined;
	let replayedLife: string | undefined;
	let diverged = false;
	const outcomes = new Map<Operation, WriteOutcome>();
	const proceed = (store: IDBObjectStore, stored: Stored) => {
		const base = bases.get(key);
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
			const lands =
				operation.kind === "edit" ||
				(operation.kind === "restore" && sameStored(operation.over, stored)) ||
				(operation.kind === "discard" &&
					rests(bases.get(key), stored) &&
					revisions.get(key) === operation.revision);
			if (lands) {
				const before = shown.record;
				shown = step(shown, operation);
				discarded ||= operation.kind === "discard";
				if (operation.kind !== "discard")
					diverged ||= (shown.record !== before) !== operation.shown;
			} else {
				outcomes.set(operation, "changed");
			}
		}
		const { record, life } = shown;
		replayedLife = life;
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
	const saved = run<IDBValidKey | undefined>("readwrite", (store) => {
		if (!logs.get(key)?.some((operation) => !operation.writing)) {
			return undefined;
		}
		const read = () => {
			const request = store.get(key);
			request.onsuccess = () => {
				proceed(store, storedOf(request.result));
			};
			return request;
		};
		const base = bases.get(key);
		if (base?.stamp === undefined) {
			return read();
		}
		const holding = store.index(STAMPS).getKey(base.stamp);
		holding.onsuccess = () => {
			if (holding.result === key) {
				proceed(store, base);
			} else {
				read();
			}
		};
		return holding;
	});
	return saved.then(
		() => {
			if (begun !== generation || found === undefined) return;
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
				const landed = captured.filter((operation) => !outcomes.has(operation));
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
			const attempted =
				found === undefined
					? (logs.get(key) ?? []).filter(
							(operation) => !operation.writing && seen.has(operation.id),
						)
					: captured;
			for (const operation of captured) operation.writing = false;
			for (const operation of attempted) {
				if (operation.kind === "edit") operation.settle?.("refused");
			}
			settle(
				key,
				(operation) =>
					operation.kind === "discard" && attempted.includes(operation),
				"refused",
			);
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

function whenLoaded(key: string, act: () => void): void {
	if (loaded.has(key)) {
		act();
		return;
	}
	const deferred = load(key).then(act);
	waiting.add(deferred);
	void deferred.finally(() => waiting.delete(deferred));
}

function change(
	key: string,
	apply: Change,
	settle?: (outcome: WriteOutcome) => void,
	reports?: boolean,
	life?: string,
): number | undefined {
	let id: number | undefined;
	whenLoaded(key, () => {
		const operation = append(
			key,
			{ kind: "edit", apply, settle, reports },
			life,
		);
		id = operation.id;
		show(key, operation);
		void write(key);
	});
	return id;
}

function askBeforeUnload(event: BeforeUnloadEvent) {
	event.preventDefault();
	event.returnValue = "";
}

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

function onMessage(event: MessageEvent) {
	const key: unknown = event.data;
	if (typeof key !== "string" || !loaded.has(key)) {
		return;
	}
	const begun = generation;
	void readStored(key).then((stored) => {
		if (begun !== generation) {
			return;
		}
		if (stored === undefined) {
			unread.add(key);
			return;
		}
		confirm(key, stored);
	});
}

export function subscribeDrafts(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function loadDraft(project: string, network: string): Promise<void> {
	return load(draftKey(project, network));
}

export function readDraft(project: string, network: string): Draft | undefined {
	return componentPart(readLoaded(draftKey(project, network))?.record);
}

export function readDraftRecord(
	project: string,
	network: string,
): DraftRecord | undefined {
	return readLoaded(draftKey(project, network))?.record;
}

function withComponents(
	current: DraftRecord | undefined,
	draft: Draft | undefined,
	renames: Renames = renamesOf(current, draft),
): DraftRecord | undefined {
	const next = followCreates(
		current,
		recordOf(draft, seriesPart(current)),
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

function find(entries: Entries, entry: DraftEntry): DraftEntry | undefined {
	const id = idOf(entry);
	const same = id === undefined ? undefined : entries.byId.get(id);
	if (same !== undefined) return same;
	const named = entries.byKey.get(keyOf(entry));
	return named !== undefined && (id === undefined || idOf(named) === undefined)
		? named
		: undefined;
}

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

export function draftLife(
	project: string,
	network: string,
): string | undefined {
	return loaded.get(draftKey(project, network))?.life;
}

export function updateDraft(
	project: string,
	network: string,
	baseVersion: string,
	edit: (draft: Draft, life: string | undefined) => Draft,
	settle?: (outcome: WriteOutcome) => void,
): number | undefined {
	const key = draftKey(project, network);
	const replayed = keepingCreateIds(edit);
	const held = loaded.get(key);
	if (held !== undefined) {
		const prev =
			componentPart(held.record) ??
			emptyDraft(held.record?.baseVersion ?? baseVersion);
		if (replayed(prev, held.life) === prev) {
			if (logs.get(key)?.some((operation) => !operation.writing))
				void write(key);
			settle?.("stored");
			return undefined;
		}
	}
	return change(
		key,
		(current, life) => {
			const part =
				componentPart(current) ??
				emptyDraft(current?.baseVersion ?? baseVersion);
			const edited = replayed(part, life);
			return edited === part ? current : withComponents(current, edited);
		},
		settle,
	);
}

export function discardDraft(
	project: string,
	network: string,
	revision: number,
): Promise<WriteOutcome> {
	const key = draftKey(project, network);
	return holdUnload(
		new Promise<WriteOutcome>((resolve) => {
			whenLoaded(key, () => {
				append(key, {
					kind: "discard",
					apply: () => undefined,
					revision,
					settle: resolve,
				});
				void write(key);
			});
		}),
	);
}

export function undoEdit(
	project: string,
	network: string,
	operation: number | undefined,
	record: DraftRecord | undefined,
): void {
	const key = draftKey(project, network);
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

export function clearSaved(
	project: string,
	network: string,
	saved: DraftRecord,
): Promise<WriteOutcome> {
	return new Promise((resolve) => {
		change(
			draftKey(project, network),
			(current) => withoutSaved(current, saved),
			resolve,
			true,
		);
	});
}

type NetworkKey = { project: string; name: string };

export function moveDraft(from: NetworkKey, to: NetworkKey): Promise<void> {
	const source = draftKey(from.project, from.name);
	const target = draftKey(to.project, to.name);
	const moving = async () => {
		await Promise.all([load(source), load(target)]);
		const shown = loaded.get(source);
		const record = shown?.record;
		if (record === undefined || loaded.get(target)?.record !== undefined)
			return;
		const revision = revisions.get(source) ?? 0;
		let moved = false;
		const outcome = await new Promise<WriteOutcome>((resolve) => {
			change(
				target,
				(current) => {
					moved = current === undefined;
					return current ?? record;
				},
				resolve,
				false,
				shown?.life,
			);
		});
		if (!moved || outcome !== "stored") return;
		await discardDraft(from.project, from.name, revision);
	};
	return holdUnload(moving());
}

export async function moveProjectDrafts(
	from: string,
	to: string,
): Promise<void> {
	const prefix = `${from}/`;
	let stored: IDBValidKey[] = [];
	try {
		stored = (await run("readonly", (store) => store.getAllKeys())) ?? [];
	} catch {}
	const names = new Set(
		[...stored, ...loaded.keys()].flatMap((key) =>
			typeof key === "string" && key.startsWith(prefix)
				? [key.slice(prefix.length)]
				: [],
		),
	);
	await Promise.all(
		[...names].map((name) =>
			moveDraft({ project: from, name }, { project: to, name }),
		),
	);
}

export const draftRevision = (project: string, network: string): number =>
	revisions.get(draftKey(project, network)) ?? 0;

export async function draftsSettled(): Promise<void> {
	let settled: Promise<unknown> | undefined;
	while (settled !== queue || waiting.size > 0 || unsettled.size > 0) {
		settled = queue;
		await Promise.all([queue, ...waiting, ...unsettled]);
	}
}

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
	warnedUnstored = false;
	warnedLarge = false;
}
