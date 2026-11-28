import { t } from "@lingui/core/macro";
import { endPopupEdit, hasPopupEdit } from "@/components/data-grid/editor";
import {
	draftAccess,
	draftKey,
	draftsSettled,
	fenceDraft,
	setDraftAccess,
} from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { toast } from "@/ui/toast";

// The store's channel, which carries the drafts' keys beside these messages. Tabs of
// different builds read each other's, so a message's shape is a contract.
const CHANNEL = "conductor.drafts";
// A writer that has not answered a Take over by then is hung or frozen, and is stolen
// from.
const ANSWER_MS = 2_000;
// How long a writer that answered may take to settle what it has in flight, such as a
// save, before it is stolen from.
const SETTLE_MS = 30_000;
const MOVED = "conductor.drafts.moved";

type Message =
	| { kind: "release"; key: string; from: string }
	| { kind: "releasing" | "released"; key: string; to: string }
	| { kind: "saved"; key: string };

interface Claim {
	project: string;
	network: string;
	users: number;
	// Ends the lock while this tab holds it.
	release?: () => void;
	queued?: AbortController;
	handing: boolean;
}

const lockName = (key: string) => `conductor.draft/${key}`;

const tab = crypto.randomUUID();
const claims = new Map<string, Claim>();
const answers = new Map<string, (kind: "releasing" | "released") => void>();
const held = new Map<string, Set<Promise<unknown>>>();
const saves = new Map<string, Set<() => void>>();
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

function listen(): BroadcastChannel {
	if (channel === undefined) {
		channel = new BroadcastChannel(CHANNEL);
		channel.onmessage = ({ data }) => {
			if (!isMessage(data)) return;
			if (data.kind === "saved") {
				for (const listener of saves.get(data.key) ?? []) listener();
				return;
			}
			if (data.kind === "release") {
				const claim = claims.get(data.key);
				if (
					claim?.release !== undefined &&
					!claim.handing &&
					draftAccess(claim.project, claim.network) === "writer"
				)
					void handOver(data.key, claim, data.from);
				return;
			}
			if (data.to === tab) answers.get(data.key)?.(data.kind);
		};
	}
	return channel;
}

const post = (message: Message) => listen().postMessage(message);

function becomeReader(claim: Claim) {
	const moved = draftAccess(claim.project, claim.network) === "writer";
	setDraftAccess(claim.project, claim.network, "reader");
	if (!moved) return;
	const { project, network: name } = claim;
	const save = useSaveVersion.getState();
	if (save.network?.project === project && save.network.name === name)
		save.close(save.network);
	const discard = useDiscardDraft.getState();
	if (discard.network?.project === project && discard.network.name === name)
		discard.close(discard.network);
	const reapply = useReapplyDraft.getState();
	if (reapply.network?.project === project && reapply.network.name === name)
		reapply.close();
	toast.add({
		id: MOVED,
		title: t`Editing moved to another tab.`,
		type: "info",
	});
}

// Holds the lock just granted until it is released or stolen. `fence` is for a steal,
// whose old writer may still have writes queued.
function hold(
	claim: Claim,
	fence: boolean,
	onWriter?: () => void,
): Promise<void> {
	return new Promise<void>((release) => {
		claim.release = release;
		const writer = () => {
			if (claim.release !== release) return;
			setDraftAccess(claim.project, claim.network, "writer");
			onWriter?.();
		};
		if (fence) void fenceDraft(claim.project, claim.network).then(writer);
		else writer();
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
	if (manager === undefined || claim.queued !== undefined) return;
	const controller = new AbortController();
	claim.queued = controller;
	manager
		.request(lockName(key), { signal: controller.signal }, () => {
			if (claim.queued === controller) claim.queued = undefined;
			if (claims.get(key) !== claim) return;
			return hold(claim, false);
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
	setDraftAccess(claim.project, claim.network, "pending");
	manager
		.request(lockName(key), { ifAvailable: true }, (lock) => {
			if (claims.get(key) !== claim) return;
			if (lock !== null) return hold(claim, false);
			becomeReader(claim);
			queue(key, claim);
		})
		.catch(() => lost(key, claim));
}

function close(key: string, claim: Claim) {
	claims.delete(key);
	claim.queued?.abort();
	claim.queued = undefined;
	claim.release?.();
	claim.release = undefined;
	setDraftAccess(claim.project, claim.network, undefined);
}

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

async function handOver(key: string, claim: Claim, to: string) {
	claim.handing = true;
	post({ kind: "releasing", key, to });
	await settled(key);
	claim.handing = false;
	const release = claim.release;
	if (claims.get(key) !== claim || release === undefined) return;
	becomeReader(claim);
	post({ kind: "released", key, to });
	// The taker steals the lock; one that never does leaves it to the queue.
	setTimeout(() => {
		if (claim.release !== release) return;
		claim.release = undefined;
		release();
		queue(key, claim);
	}, ANSWER_MS);
}

/**
 * Takes and holds the network's draft lock while the network is open, so this tab is
 * its writer, or its reader while another tab holds it. Without Web Locks every tab is
 * a writer. Returns the unclaim, which lets the lock go once the draft's writes settle.
 */
export function claimDraft(project: string, network: string): () => void {
	const key = draftKey(project, network);
	let claim = claims.get(key);
	if (claim === undefined) {
		claim = { project, network, users: 0, handing: false };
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
		void draftsSettled().then(() => {
			if (ours.users === 0 && claims.get(key) === ours) close(key, ours);
		});
	};
}

/**
 * Asks the writer to let go once what it has in flight settles, then steals the lock:
 * at once when the writer has let go, or after a timeout from one that is hung.
 */
export async function takeOverDraft(
	project: string,
	network: string,
): Promise<void> {
	const key = draftKey(project, network);
	const claim = claims.get(key);
	const manager = locks();
	if (claim === undefined || manager === undefined || claim.release) return;
	await new Promise<void>((answered) => {
		let timer = setTimeout(answered, ANSWER_MS);
		answers.set(key, (kind) => {
			clearTimeout(timer);
			if (kind === "released") answered();
			else timer = setTimeout(answered, SETTLE_MS);
		});
		post({ kind: "release", key, from: tab });
	});
	answers.delete(key);
	if (claims.get(key) !== claim || claim.release) return;
	claim.queued?.abort();
	claim.queued = undefined;
	await new Promise<void>((granted) => {
		manager
			.request(lockName(key), { steal: true }, () => {
				if (claims.get(key) !== claim) return granted();
				return hold(claim, true, granted);
			})
			.catch(() => {
				lost(key, claim);
				granted();
			});
	});
}

/** The writer lets go of the lock only once `work`, such as a save, settles. */
export function holdHandover<T>(
	project: string,
	network: string,
	work: Promise<T>,
): Promise<T> {
	const key = draftKey(project, network);
	const works = held.get(key) ?? new Set();
	held.set(key, works);
	works.add(work);
	const done = () => works.delete(work);
	void work.then(done, done);
	return work;
}

/** Tells the network's other tabs that a save made a new version. */
export function announceSaved(project: string, network: string): void {
	post({ kind: "saved", key: draftKey(project, network) });
}

/** Hears a save another tab made on the network. */
export function subscribeSaved(
	project: string,
	network: string,
	listener: () => void,
): () => void {
	listen();
	const key = draftKey(project, network);
	const listeners = saves.get(key) ?? new Set();
	saves.set(key, listeners);
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

// Tests call this, as a page load starts with no lock asked for.
export function forgetDraftLocks(): void {
	for (const claim of claims.values()) {
		claim.queued?.abort();
		claim.release?.();
	}
	claims.clear();
	answers.clear();
	held.clear();
	channel?.close();
	channel = undefined;
}
