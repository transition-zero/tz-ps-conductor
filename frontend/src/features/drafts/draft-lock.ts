import { t } from "@lingui/core/macro";
import { endPopupEdit, hasPopupEdit } from "@/components/data-grid/editor";
import {
	draftAccess,
	draftKey,
	draftsSettled,
	dropUnstored,
	onSuperseded,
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
// A new name's lock a rename took that no claim adopts by then is let go.
const ADOPT_MS = 10_000;
// Rounds of asking before a Take over steals whatever tab then holds the lock.
const ROUNDS = 5;
// A tab that holds the Take over lock longer than a whole Take over takes is hung.
const TAKE_MS = ROUNDS * (2 * ANSWER_MS + SETTLE_MS) + ANSWER_MS;
const MOVED = "conductor.drafts.moved";

// `from` is the asking tab's clientId in the lock manager.
type Message =
	| { kind: "release"; key: string; id: string; from?: string }
	| { kind: "releasing" | "released"; key: string; id: string }
	| { kind: "abandoned"; key: string; from?: string }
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
	// While another tab takes over, a grant of the lock is passed on to it, `to` its
	// clientId.
	yielding?: { timer: ReturnType<typeof setTimeout>; to?: string };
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
let self: Promise<string | undefined> | undefined;

// Absent outside a secure context.
const locks = (): LockManager | undefined =>
	"locks" in navigator ? navigator.locks : undefined;

// This tab's clientId in the lock manager, named by a lock only this tab holds.
function selfId(manager: LockManager): Promise<string | undefined> {
	self ??= new Promise((found) => {
		const name = `conductor.tab/${freshId()}`;
		void manager.request(name, () => {
			void manager
				.query()
				.then(({ held = [] }) =>
					found(held.find((each) => each.name === name)?.clientId),
				);
			return new Promise<void>(() => {});
		});
	});
	return self;
}

const stopYielding = (claim: Claim) => {
	clearTimeout(claim.yielding?.timer);
	claim.yielding = undefined;
};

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
			stopYielding(claim);
			if (!claim.asking) claim.taking?.abort();
			return;
		case "abandoned":
			if (claim?.yielding !== undefined && claim.yielding.to === data.from)
				stopYielding(claim);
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
				const yielding = claim;
				stopYielding(yielding);
				yielding.yielding = {
					to: data.from,
					timer: setTimeout(() => stopYielding(yielding), TAKE_MS),
				};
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

function closeDialogs({ project, network: name }: Claim) {
	const save = useSaveVersion.getState();
	if (save.network?.project === project && save.network.name === name)
		save.close(save.network);
	const discard = useDiscardDraft.getState();
	if (discard.network?.project === project && discard.network.name === name)
		discard.close(discard.network);
	const reapply = useReapplyDraft.getState();
	if (reapply.network?.project === project && reapply.network.name === name)
		reapply.close();
}

function becomeReader(claim: Claim) {
	const { project, network: name } = claim;
	const moved = draftAccess(project, name) === "writer";
	setDraftAccess(project, name, "reader");
	if (!moved) return;
	closeDialogs(claim);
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
	const grantedTime = Date.now();
	return new Promise<void>((release) => {
		claim.release = release;
		claim.parked = false;
		const current = () =>
			claim.release === release && claims.get(key) === claim;
		const fencing = takeDraftWrites(
			claim.project,
			claim.network,
			current,
			grantedTime,
		);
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
				// Asks again later, not at once, as an empty queue would grant it straight back.
				setTimeout(() => {
					if (claim.parked && claims.get(key) === claim) queue(key, claim);
				}, ANSWER_MS);
				setDraftAccess(claim.project, claim.network, "reader");
				toast.add({
					id: MOVED,
					title: stolen
						? t`Could not take over editing. Try again.`
						: t`This tab could not start editing the draft.`,
					type: "warning",
				});
			} else {
				release();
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
	if (manager === undefined || claim.queued !== undefined || claim.renamed)
		return;
	const controller = new AbortController();
	claim.queued = controller;
	manager
		.request(lockName(key), { signal: controller.signal }, async () => {
			if (claim.queued === controller) claim.queued = undefined;
			if (claims.get(key) !== claim || claim.renamed) return;
			const to = claim.yielding?.to;
			if (to !== undefined) {
				const { pending = [] } = await manager.query();
				if (claims.get(key) !== claim || claim.renamed) return;
				if (
					pending.some(
						(each) => each.name === lockName(key) && each.clientId === to,
					)
				) {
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
	stopYielding(claim);
	closeDialogs(claim);
	if (claim.release !== undefined) {
		claim.release();
		claim.release = undefined;
		post({ kind: "released", key, id: "" });
	}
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
	// An unclaim while it settled leaves the claim leaving.
	if (claim.users > 0) claim.relinquishing = false;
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
	from: string | undefined,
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
		post({ kind: "release", key, id, from });
	});
}

const holderOf = async (manager: LockManager, key: string) =>
	(await manager.query()).held?.find(({ name }) => name === lockName(key))
		?.clientId;

function steal(
	key: string,
	claim: Claim,
	manager: LockManager,
	signal: AbortSignal,
) {
	return new Promise<void>((decided) => {
		manager
			.request(lockName(key), { steal: true }, () => {
				if (
					claims.get(key) !== claim ||
					claim.renamed ||
					claim.relinquishing ||
					signal.aborted
				)
					return decided();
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
	from: string | undefined,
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
		const answer = await ask(key, claim, signal, from);
		if (ended()) return;
		if (answer === "released") {
			await granted(claim, signal, ANSWER_MS);
			continue;
		}
		if ((await holderOf(manager, key)) === holder) break;
	}
	if (ended() || claim.relinquishing) return;
	claim.queued?.abort();
	claim.queued = undefined;
	await steal(key, claim, manager, signal);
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
		ours.queued?.abort();
		ours.queued = undefined;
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
	stopYielding(claim);
	const from = await selfId(manager);
	const before = await holderOf(manager, key);
	const waited = new AbortController();
	const stop = () => waited.abort();
	taking.signal.addEventListener("abort", stop);
	const timer = setTimeout(stop, TAKE_MS);
	const take = async () => {
		clearTimeout(timer);
		claim.asking = true;
		// Another tab that became the writer while this one waited ends this Take over.
		if ((await holderOf(manager, key)) !== before) return;
		await negotiate(key, claim, manager, taking.signal, from);
		await claim.deciding;
	};
	try {
		await manager
			.request(takeName(key), { signal: waited.signal }, take)
			.catch(() => {
				if (!taking.signal.aborted && !claim.asking)
					return manager.request(takeName(key), { steal: true }, take);
				throw new Error("The Take over lock was taken from this tab.");
			});
	} catch {
		taking.abort();
	} finally {
		clearTimeout(timer);
		claim.asking = false;
		if (claim.taking === taking) claim.taking = undefined;
		if (draftAccess(project, network) !== "writer")
			post({ kind: "abandoned", key, from });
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
						Date.now(),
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

// A write that finds a later grant's token fences again only where the lock manager
// still shows this tab holding the lock.
onSuperseded(async (key) => {
	const claim = claims.get(key);
	const manager = locks();
	const grant = claim?.release;
	if (claim === undefined || manager === undefined || grant === undefined)
		return false;
	const [holder, here] = await Promise.all([
		holderOf(manager, key),
		selfId(manager),
	]);
	if (holder === undefined || holder !== here) return false;
	return takeDraftWrites(
		claim.project,
		claim.network,
		() => claim.release === grant && claims.get(key) === claim,
		Date.now(),
	);
});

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
		stopYielding(claim);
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
	self = undefined;
}
