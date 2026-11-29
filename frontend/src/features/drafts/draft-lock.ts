import { t } from "@lingui/core/macro";
import { endPopupEdit, hasPopupEdit } from "@/components/data-grid/editor";
import {
	draftAccess,
	draftKey,
	draftsSettled,
	dropUnstored,
	setDraftAccess,
	takeDraftWrites,
} from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { toast } from "@/ui/toast";

// The store's channel, which carries the drafts' keys beside these messages. Tabs of
// different builds read each other's, so a message's shape is a contract.
const CHANNEL = "conductor.drafts";
// A writer that has not answered a Take over by then is hung or frozen, and is stolen
// from. A live tab busy parsing a large file can take seconds to answer. A tab that
// steals waits as long for its fence.
const ANSWER_MS = 5_000;
// How long a writer that answered may take to settle what it has in flight, such as a
// save, before it is stolen from.
const SETTLE_MS = 30_000;
// A tab that holds the Take over lock longer than a whole Take over takes is hung.
const TAKE_MS = 2 * ANSWER_MS + SETTLE_MS;
// A new name's lock a rename took that no claim adopts by then is let go.
const ADOPT_MS = 10_000;
// Rounds of asking before a Take over steals whatever tab then holds the lock.
const ROUNDS = 5;
const MOVED = "conductor.drafts.moved";

type Message =
	| { kind: "release" | "releasing" | "released"; key: string; id: string }
	| { kind: "saved" | "taken"; key: string }
	| { kind: "renamed"; key: string; to: string };

interface Claim {
	project: string;
	network: string;
	users: number;
	// Ends the lock while this tab holds it.
	release?: () => void;
	queued?: AbortController;
	// Handing over or leaving: no save, Re-apply or rename starts.
	relinquishing: boolean;
	// The network was renamed: the claim takes no grant of the old name's lock.
	renamed: boolean;
	// After a refused fence: the claim waits for the lock again only once a Take over
	// or a release elsewhere starts it.
	parked: boolean;
	// Ends a Take over in progress; `asking` once it holds the Take over lock.
	taking?: AbortController;
	asking: boolean;
	// While another tab takes over, a grant of the lock is passed on to it.
	yielding?: ReturnType<typeof setTimeout>;
	// Wakes a Take over once a grant here is decided.
	wake?: () => void;
	// Settles once the grant this tab holds is decided.
	deciding?: Promise<void>;
}

// A lock taken for a rename's new name, waiting for the claim that follows the rename.
interface Reserved {
	release: () => void;
	timer: ReturnType<typeof setTimeout>;
	onLost: () => void;
}

const lockName = (key: string) => `conductor.draft/${key}`;
// Held by a tab for the whole of its Take over, so two never take over at once.
const takeName = (key: string) => `conductor.draft-take/${key}`;
const freshId = () => Math.random().toString(36).slice(2);
const delay = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

const claims = new Map<string, Claim>();
const reserved = new Map<string, Reserved>();
const answers = new Map<string, (kind: "releasing" | "released") => void>();
const held = new Map<string, Set<Promise<unknown>>>();
const saves = new Map<string, Set<() => void>>();
const renames = new Map<string, Set<(to: string) => void>>();
let channel: BroadcastChannel | undefined;

// Absent outside a secure context.
const locks = (): LockManager | undefined =>
	"locks" in navigator ? navigator.locks : undefined;

function isMessage(data: unknown): data is Message {
	return (
		typeof data === "object" &&
		data !== null &&
		"kind" in data &&
		"key" in data &&
		typeof data.key === "string"
	);
}

function heard(data: Message) {
	const claim = claims.get(data.key);
	switch (data.kind) {
		case "saved":
			for (const listener of saves.get(data.key) ?? []) listener();
			return;
		case "renamed":
			if (claim !== undefined) {
				claim.renamed = true;
				claim.queued?.abort();
				claim.queued = undefined;
				claim.taking?.abort();
			}
			for (const listener of renames.get(data.key) ?? []) listener(data.to);
			return;
		case "taken":
			if (claim === undefined) return;
			clearTimeout(claim.yielding);
			claim.yielding = undefined;
			if (!claim.asking) claim.taking?.abort();
			return;
		case "release":
			if (claim === undefined) return;
			if (
				claim.release !== undefined &&
				!claim.relinquishing &&
				draftAccess(claim.project, claim.network) === "writer"
			) {
				void handOver(data.key, claim, data.id);
			} else if (claim.taking === undefined) {
				clearTimeout(claim.yielding);
				claim.yielding = setTimeout(() => {
					claim.yielding = undefined;
				}, TAKE_MS);
			}
			return;
		case "released":
			if (claim?.parked) {
				claim.parked = false;
				queue(data.key, claim);
			}
			answers.get(data.id)?.(data.kind);
			return;
		case "releasing":
			answers.get(data.id)?.(data.kind);
	}
}

function listen(): BroadcastChannel {
	if (channel === undefined) {
		channel = new BroadcastChannel(CHANNEL);
		channel.onmessage = ({ data }) => {
			if (isMessage(data)) heard(data);
		};
	}
	return channel;
}

const post = (message: Message) => listen().postMessage(message);

function becomeReader(claim: Claim) {
	const { project, network: name } = claim;
	const moved = draftAccess(project, name) === "writer";
	setDraftAccess(project, name, "reader");
	if (!moved) return;
	const save = useSaveVersion.getState();
	if (save.network?.project === project && save.network.name === name)
		save.close(save.network);
	const discard = useDiscardDraft.getState();
	if (discard.network?.project === project && discard.network.name === name)
		discard.close(discard.network);
	const reapply = useReapplyDraft.getState();
	if (reapply.network?.project === project && reapply.network.name === name)
		reapply.close();
	const dropped = dropUnstored(project, name);
	toast.add({
		id: MOVED,
		title: t`Editing moved to another tab.`,
		...(dropped > 0 && {
			description: t`Edits this browser had not stored were not handed over.`,
		}),
		type: "info",
	});
}

// Holds the lock just granted until it is released or stolen. The tab writes only once
// its fence is stored, as a tab that held the lock before may still have writes queued.
// A tab that stole waits for its fence only so long. A fence that is not stored leaves
// the tab a reader that waits for the lock no more.
function hold(
	key: string,
	claim: Claim,
	stolen: boolean,
	onDecided?: () => void,
): Promise<void> {
	return new Promise<void>((release) => {
		claim.release = release;
		const current = () =>
			claim.release === release && claims.get(key) === claim;
		const fencing = takeDraftWrites(claim.project, claim.network, current);
		claim.deciding = (
			stolen
				? Promise.race([fencing, delay(ANSWER_MS).then(() => false)])
				: fencing
		).then((fenced) => {
			if (current() && fenced) {
				setDraftAccess(claim.project, claim.network, "writer");
				if (claim.taking !== undefined) post({ kind: "taken", key });
			} else if (current()) {
				claim.release = undefined;
				release();
				claim.parked = true;
				setDraftAccess(claim.project, claim.network, "reader");
				toast.add({
					id: MOVED,
					title: stolen
						? t`Could not take over editing. Try again.`
						: t`This tab could not start editing the draft.`,
					type: "warning",
				});
			}
			claim.wake?.();
			onDecided?.();
		});
	});
}

function lost(key: string, claim: Claim) {
	claim.release = undefined;
	if (claims.get(key) !== claim) return;
	becomeReader(claim);
	queue(key, claim);
}

// Waits for the lock, so a reader becomes the writer once the writer's tab closes. A
// grant that comes while another tab takes over goes to that tab, if it waits too.
function queue(key: string, claim: Claim) {
	const manager = locks();
	if (
		manager === undefined ||
		claim.queued !== undefined ||
		claim.renamed ||
		claim.parked
	)
		return;
	const controller = new AbortController();
	claim.queued = controller;
	manager
		.request(lockName(key), { signal: controller.signal }, async () => {
			if (claim.queued === controller) claim.queued = undefined;
			if (claims.get(key) !== claim || claim.renamed) return;
			if (claim.yielding !== undefined) {
				const { pending = [] } = await manager.query();
				if (pending.some(({ name }) => name === lockName(key))) {
					queueMicrotask(() => queue(key, claim));
					return;
				}
			}
			return hold(key, claim, false);
		})
		.catch(() => {
			if (!controller.signal.aborted) lost(key, claim);
		});
}

function open(key: string, claim: Claim) {
	listen();
	const manager = locks();
	if (manager === undefined) {
		setDraftAccess(claim.project, claim.network, "writer");
		return;
	}
	const kept = reserved.get(key);
	if (kept !== undefined) {
		reserved.delete(key);
		clearTimeout(kept.timer);
		claim.release = kept.release;
		kept.onLost = () => lost(key, claim);
		setDraftAccess(claim.project, claim.network, "writer");
		return;
	}
	setDraftAccess(claim.project, claim.network, "pending");
	manager
		.request(lockName(key), { ifAvailable: true }, (lock) => {
			if (claims.get(key) !== claim || claim.renamed) return;
			if (lock !== null) return hold(key, claim, false);
			becomeReader(claim);
			queue(key, claim);
		})
		.catch(() => lost(key, claim));
}

function close(key: string, claim: Claim) {
	claims.delete(key);
	claim.queued?.abort();
	claim.queued = undefined;
	claim.taking?.abort();
	clearTimeout(claim.yielding);
	claim.release?.();
	claim.release = undefined;
	setDraftAccess(claim.project, claim.network, undefined);
}

// Commits an open cell editor, then waits for the saves, Re-applies and renames already
// begun, and for the draft's writes.
async function settled(key: string) {
	if (hasPopupEdit() && endPopupEdit())
		// The editor commits as it unmounts, a task on.
		await new Promise((resolve) => setTimeout(resolve));
	for (
		let work = held.get(key);
		work !== undefined && work.size > 0;
		work = held.get(key)
	)
		await Promise.allSettled(work);
	await draftsSettled();
}

async function handOver(key: string, claim: Claim, id: string) {
	const grant = claim.release;
	claim.relinquishing = true;
	post({ kind: "releasing", key, id });
	await settled(key);
	claim.relinquishing = false;
	if (claims.get(key) !== claim || claim.release !== grant || !grant) return;
	becomeReader(claim);
	post({ kind: "released", key, id });
	claim.release = undefined;
	grant();
	queue(key, claim);
}

// Resolves once this tab is granted the lock, `ms` passes, or `signal` ends it.
function granted(claim: Claim, signal: AbortSignal, ms: number) {
	return new Promise<void>((done) => {
		const end = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", end);
			if (claim.wake === end) claim.wake = undefined;
			done();
		};
		const timer = setTimeout(end, ms);
		signal.addEventListener("abort", end);
		claim.wake = end;
	});
}

// Asks the writer to let go, and answers how it went.
function ask(
	key: string,
	claim: Claim,
	signal: AbortSignal,
): Promise<"released" | "unanswered"> {
	const id = freshId();
	return new Promise((answered) => {
		let timer: ReturnType<typeof setTimeout>;
		const waiting = granted(claim, signal, TAKE_MS);
		const done = (outcome: "released" | "unanswered") => {
			clearTimeout(timer);
			answers.delete(id);
			claim.wake?.();
			answered(outcome);
		};
		void waiting.then(() => done("unanswered"));
		timer = setTimeout(() => done("unanswered"), ANSWER_MS);
		answers.set(id, (kind) => {
			clearTimeout(timer);
			if (kind === "released") done("released");
			else timer = setTimeout(() => done("unanswered"), SETTLE_MS);
		});
		post({ kind: "release", key, id });
	});
}

const holderOf = async (manager: LockManager, key: string) =>
	(await manager.query()).held?.find(({ name }) => name === lockName(key))
		?.clientId;

function steal(key: string, claim: Claim, manager: LockManager) {
	return new Promise<void>((decided) => {
		manager
			.request(lockName(key), { steal: true }, () => {
				if (claims.get(key) !== claim || claim.renamed) return decided();
				return hold(key, claim, true, decided);
			})
			.catch(() => {
				lost(key, claim);
				decided();
			});
	});
}

// Asks whichever tab holds the lock to let go, again if another comes to hold it, and
// steals it from one that does not answer.
async function negotiate(
	key: string,
	claim: Claim,
	manager: LockManager,
	signal: AbortSignal,
) {
	const ended = () =>
		signal.aborted ||
		claims.get(key) !== claim ||
		claim.renamed ||
		claim.release !== undefined;
	claim.parked = false;
	queue(key, claim);
	for (let round = 0; round < ROUNDS; round += 1) {
		if (ended()) return;
		const holder = await holderOf(manager, key);
		if (holder === undefined) {
			await granted(claim, signal, ANSWER_MS);
			continue;
		}
		const answer = await ask(key, claim, signal);
		if (ended()) return;
		if (answer === "released") {
			await granted(claim, signal, ANSWER_MS);
			continue;
		}
		if ((await holderOf(manager, key)) === holder) break;
	}
	if (ended()) return;
	claim.queued?.abort();
	claim.queued = undefined;
	await steal(key, claim, manager);
}

/**
 * Takes and holds the network's draft lock while the network is open, so this tab is
 * its writer, or its reader while another tab holds it. Without Web Locks every tab is
 * a writer. Returns the unclaim, which lets the lock go once the saves and writes
 * begun under it settle.
 */
export function claimDraft(project: string, network: string): () => void {
	const key = draftKey(project, network);
	let claim = claims.get(key);
	if (claim === undefined) {
		claim = {
			project,
			network,
			users: 0,
			relinquishing: false,
			renamed: false,
			parked: false,
			asking: false,
		};
		claims.set(key, claim);
		open(key, claim);
	}
	claim.users += 1;
	const ours = claim;
	let unclaimed = false;
	return () => {
		if (unclaimed) return;
		unclaimed = true;
		ours.users -= 1;
		if (ours.users > 0) return;
		ours.relinquishing = true;
		ours.taking?.abort();
		void settled(key).then(() => {
			if (ours.users === 0 && claims.get(key) === ours) close(key, ours);
			else ours.relinquishing = false;
		});
	};
}

/**
 * Asks the writer to let go once what it has in flight settles, and waits for the
 * lock; steals it only from a writer that does not answer. Waits first for another
 * tab's Take over, and drops this one if that one completes.
 */
export async function takeOverDraft(
	project: string,
	network: string,
): Promise<void> {
	const key = draftKey(project, network);
	const claim = claims.get(key);
	const manager = locks();
	if (
		claim === undefined ||
		manager === undefined ||
		claim.release !== undefined ||
		claim.taking !== undefined
	)
		return;
	const taking = new AbortController();
	claim.taking = taking;
	clearTimeout(claim.yielding);
	claim.yielding = undefined;
	const waited = new AbortController();
	const stop = () => waited.abort();
	taking.signal.addEventListener("abort", stop);
	const timer = setTimeout(stop, TAKE_MS);
	const take = async () => {
		clearTimeout(timer);
		claim.asking = true;
		await negotiate(key, claim, manager, taking.signal);
		await claim.deciding;
	};
	try {
		await manager
			.request(takeName(key), { signal: waited.signal }, take)
			.catch(() => {
				if (!taking.signal.aborted && !claim.asking)
					return manager.request(takeName(key), { steal: true }, take);
			});
	} catch {
		// Another taker took the Take over lock from this one.
	} finally {
		clearTimeout(timer);
		claim.asking = false;
		if (claim.taking === taking) claim.taking = undefined;
	}
}

/**
 * Runs `work`, such as a save, only in the network's writer, and not while it lets go
 * of the lock; the writer lets go only once the work it ran settles. Resolves undefined
 * for work it did not run.
 */
export function holdHandover<T>(
	project: string,
	network: string,
	work: () => Promise<T>,
): Promise<T | undefined> {
	const key = draftKey(project, network);
	const role = draftAccess(project, network);
	if (claims.get(key)?.relinquishing || (role && role !== "writer")) {
		toast.add({
			id: MOVED,
			title:
				role === "writer"
					? t`Editing moved to another tab.`
					: t`Another tab is editing this draft.`,
			type: "info",
		});
		return Promise.resolve(undefined);
	}
	const started = work();
	const works = held.get(key) ?? new Set();
	held.set(key, works);
	works.add(started);
	const done = () => {
		works.delete(started);
		if (works.size === 0 && held.get(key) === works) held.delete(key);
	};
	void started.then(done, done);
	return started;
}

/**
 * In the writer of the network's draft under its old name, takes the lock of the new
 * name a rename moves the draft to, so no other tab writes it first; the claim that
 * follows the rename adopts it. "taken" where another tab holds it, and the draft
 * cannot move; "free" where no lock governs the move.
 */
export async function reserveDraft(
	project: string,
	from: string,
	to: string,
): Promise<"reserved" | "taken" | "free"> {
	const manager = locks();
	const key = draftKey(project, to);
	if (
		manager === undefined ||
		draftAccess(project, from) !== "writer" ||
		claims.has(key) ||
		reserved.has(key)
	)
		return "free";
	let kept: Reserved | undefined;
	return new Promise((answered) => {
		manager
			.request(lockName(key), { ifAvailable: true }, (lock) => {
				if (lock === null) return answered("taken");
				return new Promise<void>((release) => {
					const ours: Reserved = {
						release,
						timer: setTimeout(() => {
							if (reserved.get(key) !== ours) return;
							reserved.delete(key);
							release();
							setDraftAccess(project, to, undefined);
						}, ADOPT_MS),
						onLost: () => {
							if (reserved.get(key) === ours) reserved.delete(key);
						},
					};
					kept = ours;
					reserved.set(key, ours);
					void takeDraftWrites(
						project,
						to,
						() => reserved.get(key) === ours,
					).then((fenced) => {
						if (fenced) return answered("reserved");
						ours.onLost();
						clearTimeout(ours.timer);
						release();
						answered("taken");
					});
				});
			})
			.catch(() => {
				kept?.onLost();
				answered("taken");
			});
	});
}

export function announceRenamed(project: string, from: string, to: string) {
	post({ kind: "renamed", key: draftKey(project, from), to });
}

export function announceSaved(project: string, network: string): void {
	post({ kind: "saved", key: draftKey(project, network) });
}

function subscribe<T>(
	to: Map<string, Set<T>>,
	key: string,
	listener: T,
): () => void {
	listen();
	const listeners = to.get(key) ?? new Set();
	to.set(key, listeners);
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0 && to.get(key) === listeners) to.delete(key);
	};
}

export function subscribeSaved(
	project: string,
	network: string,
	listener: () => void,
): () => void {
	return subscribe(saves, draftKey(project, network), listener);
}

export function subscribeRenamed(
	project: string,
	network: string,
	listener: (to: string) => void,
): () => void {
	return subscribe(renames, draftKey(project, network), listener);
}

// Tests wait on this, as the draft bar waits for the lock to answer before it draws.
export async function draftLocksDecided(): Promise<void> {
	for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
	await Promise.all([...claims.values()].map((claim) => claim.deciding));
}

// Tests call this, as a page load starts with no lock asked for.
export function forgetDraftLocks(): void {
	for (const claim of claims.values()) {
		claim.queued?.abort();
		claim.taking?.abort();
		clearTimeout(claim.yielding);
		claim.release?.();
	}
	for (const kept of reserved.values()) {
		clearTimeout(kept.timer);
		kept.release();
	}
	claims.clear();
	reserved.clear();
	answers.clear();
	held.clear();
	channel?.close();
	channel = undefined;
}
