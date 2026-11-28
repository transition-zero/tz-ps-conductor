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
// from. A live tab busy parsing a large file can take seconds to answer.
const ANSWER_MS = 5_000;
// How long a writer that answered may take to settle what it has in flight, such as a
// save, before it is stolen from.
const SETTLE_MS = 30_000;
// A new name's lock a rename took that no claim adopts by then is let go.
const ADOPT_MS = 10_000;
const MOVED = "conductor.drafts.moved";

type Message =
	| { kind: "release"; key: string; id: string }
	| { kind: "releasing" | "released"; key: string; id: string }
	| { kind: "saved"; key: string }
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
	// Ends a Take over in progress.
	taking?: AbortController;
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
	if (data.kind === "saved") {
		for (const listener of saves.get(data.key) ?? []) listener();
		return;
	}
	if (data.kind === "renamed") {
		const claim = claims.get(data.key);
		if (claim !== undefined) {
			claim.renamed = true;
			claim.queued?.abort();
			claim.queued = undefined;
			claim.taking?.abort();
		}
		for (const listener of renames.get(data.key) ?? []) listener(data.to);
		return;
	}
	if (data.kind === "release") {
		const claim = claims.get(data.key);
		if (
			claim?.release !== undefined &&
			!claim.relinquishing &&
			draftAccess(claim.project, claim.network) === "writer"
		)
			void handOver(data.key, claim, data.id);
		return;
	}
	answers.get(data.id)?.(data.kind);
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

// Holds the lock just granted until it is released or stolen. A steal makes the tab the
// writer only once its fence is stored, as the old writer may still have writes queued,
// and a fence the browser refuses leaves it a reader. Any other grant follows a writer
// that let go, so the tab writes at once and stores its fence behind.
function hold(
	key: string,
	claim: Claim,
	stolen: boolean,
	onDecided?: () => void,
): Promise<void> {
	return new Promise<void>((release) => {
		claim.release = release;
		const fencing = takeDraftWrites(claim.project, claim.network);
		if (!stolen) {
			setDraftAccess(claim.project, claim.network, "writer");
			onDecided?.();
			return;
		}
		void fencing.then((fenced) => {
			if (claim.release !== release) {
				onDecided?.();
				return;
			}
			if (fenced) {
				setDraftAccess(claim.project, claim.network, "writer");
			} else {
				claim.release = undefined;
				release();
				setDraftAccess(claim.project, claim.network, "reader");
				toast.add({
					id: MOVED,
					title: t`Could not take over editing. Try again.`,
					type: "warning",
				});
				queue(key, claim);
			}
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

// Waits for the lock, so a reader becomes the writer once the writer's tab closes.
function queue(key: string, claim: Claim) {
	const manager = locks();
	if (manager === undefined || claim.queued !== undefined || claim.renamed)
		return;
	const controller = new AbortController();
	claim.queued = controller;
	manager
		.request(lockName(key), { signal: controller.signal }, () => {
			if (claim.queued === controller) claim.queued = undefined;
			if (claims.get(key) !== claim || claim.renamed) return;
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
	// The taker steals the lock; one that never does leaves it to the queue.
	setTimeout(() => {
		if (claim.release !== grant || claims.get(key) !== claim) return;
		claim.release = undefined;
		grant();
		queue(key, claim);
	}, ANSWER_MS);
}

// Asks the writer to let go. Resolves once it has, or once it has not answered in time,
// or once `signal` ends the Take over.
function ask(key: string, signal: AbortSignal): Promise<void> {
	const id = freshId();
	return new Promise<void>((answered) => {
		const done = () => {
			clearTimeout(timer);
			answers.delete(id);
			signal.removeEventListener("abort", done);
			answered();
		};
		let timer = setTimeout(done, ANSWER_MS);
		signal.addEventListener("abort", done);
		answers.set(id, (kind) => {
			clearTimeout(timer);
			if (kind === "released") done();
			else timer = setTimeout(done, SETTLE_MS);
		});
		post({ kind: "release", key, id });
	});
}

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
 * Asks the writer to let go once what it has in flight settles, then steals the lock:
 * at once when the writer has let go, or after a timeout from one that is hung. Waits
 * first for any other tab's Take over of the draft to finish.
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
	const ended = () =>
		taking.signal.aborted || claims.get(key) !== claim || claim.release;
	try {
		await manager.request(
			takeName(key),
			{ signal: taking.signal },
			async () => {
				if (ended()) return;
				await ask(key, taking.signal);
				if (ended()) return;
				claim.queued?.abort();
				claim.queued = undefined;
				await steal(key, claim, manager);
			},
		);
	} catch {
		// Ended while it waited for another tab's Take over.
	} finally {
		if (claim.taking === taking) claim.taking = undefined;
	}
}

/**
 * Runs `work`, such as a save, unless the writer is letting go of the lock; the writer
 * lets go only once the work it ran settles. Resolves undefined for work it did not run.
 */
export function holdHandover<T>(
	project: string,
	network: string,
	work: () => Promise<T>,
): Promise<T | undefined> {
	const key = draftKey(project, network);
	if (claims.get(key)?.relinquishing) {
		toast.add({
			id: MOVED,
			title: t`Editing moved to another tab.`,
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
 * Takes the lock of the name a rename moves the network's draft to, so no other tab
 * writes it first. The claim that follows the rename adopts it.
 */
export async function reserveDraft(
	project: string,
	network: string,
): Promise<void> {
	const manager = locks();
	const key = draftKey(project, network);
	if (manager === undefined || claims.has(key) || reserved.has(key)) return;
	let kept: Reserved | undefined;
	await new Promise<void>((taken) => {
		manager
			.request(lockName(key), { ifAvailable: true }, (lock) => {
				if (lock === null) return taken();
				return new Promise<void>((release) => {
					const ours: Reserved = {
						release,
						timer: setTimeout(() => {
							if (reserved.get(key) !== ours) return;
							reserved.delete(key);
							release();
						}, ADOPT_MS),
						onLost: () => {
							if (reserved.get(key) === ours) reserved.delete(key);
						},
					};
					kept = ours;
					reserved.set(key, ours);
					void takeDraftWrites(project, network).then(() => taken());
				});
			})
			.catch(() => {
				kept?.onLost();
				taken();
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

// Tests call this, as a page load starts with no lock asked for.
export function forgetDraftLocks(): void {
	for (const claim of claims.values()) {
		claim.queued?.abort();
		claim.taking?.abort();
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
