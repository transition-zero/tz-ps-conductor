import { t } from "@lingui/core/macro";
import {
	endPopupEdit,
	hasPopupEdit,
	popupEditsEnded,
} from "@/components/data-grid/editor";
import {
	type DraftAccess,
	draftAccess,
	draftDecided,
	draftKey,
	draftRetired,
	draftsIdle,
	draftsSettled,
	dropUnstored,
	markRetired,
	onSuperseded,
	projectDrafts,
	retireDraft,
	reviveDraft,
	setDraftAccess,
	takeDraftWrites,
	writerToken,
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
// A new name's lock a rename took that no claim adopts this long after the draft moved
// is let go.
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
	| { kind: "abandoned"; key: string; from?: string; ids?: string[] }
	| { kind: "saved" | "taken"; key: string }
	| { kind: "renamed"; key: string; to: string };

interface Claim {
	project: string;
	network: string;
	users: number;
	// Ends the lock while this tab holds it.
	release?: () => void;
	queued?: AbortController;
	// Asks for the lock once the tab is shown: a hidden reader leaves it to a visible
	// tab, such as the writer's tab reloaded.
	unseen: boolean;
	// Leaving the network, until what it has in flight settles.
	leaving: boolean;
	// The Take over request it is handing over to, `from` its taker; `cancelled` once
	// that taker gave up.
	handing?: { id: string; from?: string; cancelled: boolean };
	// Take over requests heard while the tab still fences, answered once it writes.
	awaiting: Set<string>;
	// When the lock it holds, or last held, was granted.
	grantedTime?: number;
	// The network was renamed: the claim takes no grant of the old name's lock.
	renamed: boolean;
	// After a refused fence: the claim waits for the lock again only while another tab
	// holds it, or once a Take over or a release elsewhere starts it.
	parked: boolean;
	// The Take over requests a writer that is leaving answered, to say it let go to, each
	// with its taker's clientId.
	promised: { id: string; from?: string }[];
	// The release requests its own Take over posted.
	asked: string[];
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
	// Settles once a claim its tab left has closed, or come back.
	closed?: Promise<void>;
}

// A lock taken for a rename's new name, waiting for the claim that follows the rename.
interface Reserved {
	release: () => void;
	// A claim adopts it only once its token is stored.
	fenced: boolean;
	grantedTime: number;
	timer?: ReturnType<typeof setTimeout>;
	onLost: () => void;
}

const lockName = (key: string) => `conductor.draft/${key}`;
// Held by each tab on a network's pages, earlier versions included, under a name of
// its own, so a project rename elsewhere sees every tab it would strand.
const presenceName = (key: string) => `conductor.present/${key}`;
// Held by a tab for the whole of its Take over, so two never take over at once.
const takeName = (key: string) => `conductor.draft-take/${key}`;
const freshId = () => Math.random().toString(36).slice(2);
const delay = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

const claims = new Map<string, Claim>();
// The Take over requests heard by each network `holdNetwork` holds with no claim,
// answered `released` once its write settles.
const holding = new Map<string, string[]>();
const reserved = new Map<string, Reserved>();
const answers = new Map<string, (kind: "releasing" | "released") => void>();
const held = new Map<string, Set<Promise<unknown>>>();
const saves = new Map<string, Set<() => void>>();
const readings = new Map<string, boolean>();
const renames = new Map<string, Set<(to: string) => void>>();
let channel: BroadcastChannel | undefined;
let self: Promise<string | undefined> | undefined;
let watching = false;

// Absent outside a secure context.
const locks = (): LockManager | undefined =>
	"locks" in navigator ? navigator.locks : undefined;

// This tab's clientId in the lock manager, named by a lock only this tab holds.
function selfId(manager: LockManager): Promise<string | undefined> {
	self ??= new Promise((found) => {
		const name = `conductor.tab/${freshId()}`;
		const unknown = () => {
			self = undefined;
			found(undefined);
		};
		manager
			.request(name, () => {
				return manager.query().then(({ held = [] }) => {
					const id = held.find((each) => each.name === name)?.clientId;
					if (id === undefined) return unknown();
					found(id);
					return new Promise<void>(() => {});
				});
			})
			.catch(unknown);
	});
	return self;
}

// While leaving or handing over, no save, Re-apply or rename starts.
const letting = (claim: Claim) =>
	claim.leaving || claim.handing !== undefined || claim.promised.length > 0;

const stopYielding = (claim: Claim) => {
	clearTimeout(claim.yielding?.timer);
	claim.yielding = undefined;
};

const optional = (value: unknown, is: (value: unknown) => boolean) =>
	value === undefined || is(value);
const isString = (value: unknown) => typeof value === "string";

function isMessage(data: unknown): data is Message {
	if (typeof data !== "object" || data === null) return false;
	const { kind, key, id, from, ids, to } = data as Record<string, unknown>;
	if (!isString(key)) return false;
	switch (kind) {
		case "release":
			return isString(id) && optional(from, isString);
		case "releasing":
		case "released":
			return isString(id);
		case "abandoned":
			return (
				optional(from, isString) &&
				optional(ids, (each) => Array.isArray(each) && each.every(isString))
			);
		case "saved":
		case "taken":
			return true;
		case "renamed":
			return isString(to);
		default:
			return false;
	}
}

function renameAway(claim: Claim) {
	retireDraft(claim.project, claim.network);
	claim.renamed = true;
	// Neither lock callback decides a renamed claim, so its waiting edits would hold
	// every leave's settle.
	if (draftAccess(claim.project, claim.network) === "pending")
		setDraftAccess(claim.project, claim.network, "reader");
}

function heard(data: Message) {
	const claim = claims.get(data.key);
	switch (data.kind) {
		case "saved":
			if (readings.has(data.key)) readings.set(data.key, true);
			for (const listener of saves.get(data.key) ?? []) listener();
			return;
		case "renamed":
			if (claim !== undefined) {
				renameAway(claim);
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
		case "abandoned": {
			if (claim === undefined) return;
			const ids = data.ids ?? [];
			if (claim.handing !== undefined && ids.includes(claim.handing.id))
				claim.handing.cancelled = true;
			claim.promised = claim.promised.filter(({ id }) => !ids.includes(id));
			for (const id of ids) claim.awaiting.delete(id);
			if (claim.yielding !== undefined && claim.yielding.to === data.from)
				stopYielding(claim);
			return;
		}
		case "release": {
			// A write this tab holds with no claim's grant answers before a queued claim,
			// but not once a claim has adopted the lock.
			const asked = holding.get(data.key);
			if (asked !== undefined && claim?.release === undefined) {
				asked.push(data.id);
				post({ kind: "releasing", key: data.key, id: data.id });
				return;
			}
			if (claim === undefined) return;
			if (claim.release !== undefined) {
				if (draftAccess(claim.project, claim.network) !== "writer") {
					// Granted, still fencing: it answers once it writes, or has let go.
					const grant = claim.release;
					claim.awaiting.add(data.id);
					void claim.deciding?.then(() => {
						if (!claim.awaiting.delete(data.id)) return;
						if (
							claim.release !== grant ||
							draftAccess(claim.project, claim.network) === "writer"
						)
							heard(data);
					});
				} else if (claim.leaving) {
					// It lets go once what it has in flight settles.
					claim.promised.push({ id: data.id, from: data.from });
					post({ kind: "releasing", key: data.key, id: data.id });
				} else if (claim.handing === undefined) {
					void handOver(data.key, claim, data.id, data.from);
				} else {
					void answerAgain(data.key, claim, data.id, data.from);
				}
			} else if (!claim.asking) {
				const yielding = claim;
				stopYielding(yielding);
				yielding.yielding = {
					to: data.from,
					timer: setTimeout(() => stopYielding(yielding), TAKE_MS),
				};
			}
			return;
		}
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
	if (moved) closeDialogs(claim);
	const dropped = dropUnstored(project, name);
	if (!moved && dropped === 0) return;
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
// the tab parked: a reader that asks for the lock again only while another tab holds
// it, since an empty queue would grant it straight back to a fence that fails again.
function hold(
	key: string,
	claim: Claim,
	stolen: boolean,
	onDecided?: () => void,
): Promise<void> {
	const grantedTime = Date.now();
	return new Promise<void>((release) => {
		claim.queued?.abort();
		claim.queued = undefined;
		claim.release = release;
		claim.grantedTime = grantedTime;
		claim.parked = false;
		const current = () =>
			claim.release === release && claims.get(key) === claim && !claim.renamed;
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
				if (claim.asking) post({ kind: "taken", key });
			} else if (current()) {
				claim.release = undefined;
				release();
				claim.parked = true;
				const dropped = dropUnstored(claim.project, claim.network);
				setTimeout(() => {
					const manager = locks();
					if (!claim.parked || claims.get(key) !== claim || !manager) return;
					void holderOf(manager, key).then(
						(holder) => {
							if (holder !== undefined && claim.parked) queue(key, claim);
						},
						() => undefined,
					);
				}, ANSWER_MS);
				setDraftAccess(claim.project, claim.network, "reader", true);
				toast.add({
					id: MOVED,
					title: stolen
						? t`Could not take over editing. Try again.`
						: t`This tab could not start editing the draft.`,
					...(dropped > 0 && {
						description: t`Edits this browser had not stored were not handed over.`,
					}),
					type: "warning",
				});
			} else {
				if (claim.release === release) claim.release = undefined;
				release();
			}
			claim.wake?.();
			onDecided?.();
		});
	});
}

function lost(key: string, claim: Claim) {
	claim.release = undefined;
	claim.handing = undefined;
	if (claims.get(key) !== claim) return;
	becomeReader(claim);
	queue(key, claim);
}

// A request ends in an AbortError when another tab steals its grant. Any other failure,
// such as a lock manager this document may not use, fails again at once, so the tab
// reads until a Take over asks again.
function failed(key: string, claim: Claim, error: unknown) {
	if (error instanceof DOMException && error.name === "AbortError") {
		lost(key, claim);
		return;
	}
	claim.release = undefined;
	claim.handing = undefined;
	if (claims.get(key) !== claim) return;
	const { project, network } = claim;
	const moved = draftAccess(project, network) === "writer";
	setDraftAccess(project, network, "reader", true);
	if (moved) closeDialogs(claim);
	const dropped = dropUnstored(project, network);
	toast.add({
		id: MOVED,
		title: t`This tab could not start editing the draft.`,
		...(dropped > 0 && {
			description: t`Edits this browser had not stored were not handed over.`,
		}),
		type: "warning",
	});
}

const hidden = () => document.visibilityState === "hidden";

// A Take over waits on the queued request whether the tab is shown or not.
function withdraw(claim: Claim) {
	if (claim.queued === undefined || claim.taking !== undefined) return;
	claim.queued.abort();
	claim.queued = undefined;
	claim.unseen = true;
}

function seen() {
	for (const [key, claim] of claims) {
		if (hidden()) {
			withdraw(claim);
		} else if (claim.unseen) {
			claim.unseen = false;
			queue(key, claim);
		}
	}
}

function watch() {
	if (watching) return;
	watching = true;
	document.addEventListener("visibilitychange", seen);
}

// Waits for the lock, so a reader becomes the writer once the writer's tab closes, but
// only while the tab is shown. A grant that comes while another tab takes over goes to
// that tab, if it waits too.
function queue(key: string, claim: Claim) {
	const manager = locks();
	if (
		manager === undefined ||
		claim.queued !== undefined ||
		claim.release !== undefined ||
		claim.renamed
	)
		return;
	if (hidden() && claim.taking === undefined) {
		claim.unseen = true;
		return;
	}
	const controller = new AbortController();
	claim.queued = controller;
	// A request a steal ends lets its callback run on.
	let ended = false;
	manager
		.request(lockName(key), { signal: controller.signal }, async () => {
			if (claim.queued === controller) claim.queued = undefined;
			if (claims.get(key) !== claim || claim.renamed) return;
			const to = claim.yielding?.to;
			if (to !== undefined) {
				const { pending = [] } = await manager.query();
				if (ended || claims.get(key) !== claim || claim.renamed) return;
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
		.catch((error: unknown) => {
			ended = true;
			if (claim.queued === controller) claim.queued = undefined;
			if (!controller.signal.aborted) failed(key, claim, error);
		});
}

function open(key: string, claim: Claim) {
	listen();
	watch();
	const manager = locks();
	if (manager === undefined) {
		void reviveDraft(claim.project, claim.network);
		setDraftAccess(claim.project, claim.network, "writer");
		return;
	}
	const kept = reserved.get(key);
	if (kept?.fenced) {
		reserved.delete(key);
		clearTimeout(kept.timer);
		claim.release = kept.release;
		claim.grantedTime = kept.grantedTime;
		kept.onLost = () => lost(key, claim);
		// The hold's name was itself renamed away, and a network made since under it.
		if (draftRetired(claim.project, claim.network))
			void reviveDraft(claim.project, claim.network);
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
		.catch((error: unknown) => failed(key, claim, error));
}

function close(key: string, claim: Claim) {
	claims.delete(key);
	claim.queued?.abort();
	claim.queued = undefined;
	claim.unseen = false;
	claim.taking?.abort();
	stopYielding(claim);
	closeDialogs(claim);
	if (claim.release !== undefined) {
		claim.release();
		claim.release = undefined;
		for (const id of [...claim.promised.splice(0).map(({ id }) => id), ""])
			post({ kind: "released", key, id });
	}
	setDraftAccess(claim.project, claim.network, undefined);
}

// Commits an open cell editor, then waits for the saves, Re-applies and renames already
// begun, and for the draft's writes.
async function settled(key: string) {
	if (hasPopupEdit() && endPopupEdit()) await popupEditsEnded();
	await workSettled(key);
	await draftsSettled();
}

async function workSettled(key: string) {
	for (
		let work = held.get(key);
		work !== undefined && work.size > 0;
		work = held.get(key)
	)
		await Promise.allSettled(work);
}

// Nothing in flight here: no held work and no draft write.
const idle = (key: string) => (held.get(key)?.size ?? 0) === 0 && draftsIdle();

// Whether the tab whose clientId is `from` still holds the Take over lock; a request
// from a build that sends none is taken as standing, and one the lock manager cannot
// check as given up, so the writer keeps the lock.
async function takerAsks(key: string, from: string | undefined) {
	const manager = locks();
	if (from === undefined || manager === undefined) return true;
	try {
		const { held = [] } = await manager.query();
		return held.some(
			(each) => each.name === takeName(key) && each.clientId === from,
		);
	} catch {
		return false;
	}
}

async function handOver(
	key: string,
	claim: Claim,
	id: string,
	from: string | undefined,
) {
	const grant = claim.release;
	const handing = { id, from, cancelled: false };
	claim.handing = handing;
	post({ kind: "releasing", key, id });
	// An edit begun while the taker is checked would be dropped on letting go, and a
	// request heard meanwhile replaces the taker checked, so it is checked in turn.
	let checked: string;
	do {
		await settled(key);
		checked = handing.id;
		if (
			!handing.cancelled &&
			!(await takerAsks(key, handing.from)) &&
			handing.id === checked
		)
			handing.cancelled = true;
	} while (
		!handing.cancelled &&
		(handing.id !== checked ||
			!idle(key) ||
			// Opened since `settled` ended the last one.
			(!claim.leaving && hasPopupEdit() && endPopupEdit()))
	);
	if (claim.handing === handing) claim.handing = undefined;
	if (handing.cancelled) return;
	// Leaving meanwhile: the leave lets go, and says so to this request too.
	if (claim.leaving)
		claim.promised.push({ id: handing.id, from: handing.from });
	else letGo(key, claim, grant, [handing.id]);
}

// A request heard while handing over takes the handover's place where its taker gave
// up or closed.
async function answerAgain(
	key: string,
	claim: Claim,
	id: string,
	from: string | undefined,
) {
	const handing = claim.handing;
	if (handing === undefined) return;
	if (!handing.cancelled && (await takerAsks(key, handing.from))) return;
	if (claim.handing !== handing) return;
	handing.id = id;
	handing.from = from;
	handing.cancelled = false;
	post({ kind: "releasing", key, id });
}

// Lets go of `grant` to the Take over requests `ids`, and waits for the lock again.
function letGo(
	key: string,
	claim: Claim,
	grant: (() => void) | undefined,
	ids: string[],
) {
	if (
		claims.get(key) !== claim ||
		grant === undefined ||
		claim.release !== grant ||
		claim.renamed
	)
		return;
	claim.handing = undefined;
	becomeReader(claim);
	for (const id of ids) post({ kind: "released", key, id });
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
		claim.asked.push(id);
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
					letting(claim) ||
					signal.aborted
				)
					return decided();
				return hold(key, claim, true, decided);
			})
			.catch((error: unknown) => {
				failed(key, claim, error);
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
		if (ended()) return;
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
	if (ended() || letting(claim)) return;
	claim.queued?.abort();
	claim.queued = undefined;
	await steal(key, claim, manager, signal);
}

// Has a claim that heard its network renamed away govern the name again.
function renew(key: string, claim: Claim) {
	// With no fence to come, the claim clears the old name's retirement itself.
	if (claim.renamed && (claim.release !== undefined || locks() === undefined))
		void reviveDraft(claim.project, claim.network);
	claim.renamed = false;
	// While the first request is still answering, it queues itself if refused.
	if (
		claim.release === undefined &&
		draftAccess(claim.project, claim.network) !== "pending"
	)
		queue(key, claim);
}

/** For a tab whose network was renamed away and back while it stayed on the name. */
export function renewDraftClaim(project: string, network: string): void {
	const key = draftKey(project, network);
	const claim = claims.get(key);
	if (claim?.renamed && claim.users > 0) renew(key, claim);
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
			leaving: false,
			renamed: false,
			parked: false,
			unseen: false,
			promised: [],
			asked: [],
			awaiting: new Set(),
			asking: false,
		};
		claims.set(key, claim);
		open(key, claim);
	} else if (claim.users === 0) {
		// Back while its close still settles: it stays open, but a Take over it promised
		// still stands.
		claim.leaving = false;
		renew(key, claim);
	}
	claim.users += 1;
	const ours = claim;
	let unclaimed = false;
	return () => {
		if (unclaimed) return;
		unclaimed = true;
		ours.users -= 1;
		if (ours.users > 0) return;
		ours.leaving = true;
		ours.taking?.abort();
		ours.queued?.abort();
		ours.queued = undefined;
		ours.unseen = false;
		ours.closed = settled(key).then(async () => {
			// Work begun on a return since, which `settled` had already passed. Not
			// `settled`, which would end a cell edit on the network the tab is on now.
			while (ours.users === 0 && !idle(key)) {
				await workSettled(key);
				await draftsSettled();
			}
			if (ours.users === 0 && claims.get(key) === ours) {
				close(key, ours);
				return;
			}
			// Back meanwhile: it lets go only to a taker that still asks, once idle.
			while (ours.promised.length > 0) {
				const asking = await Promise.all(
					ours.promised.map(({ from }) => takerAsks(key, from)),
				);
				if (!asking.includes(true)) {
					ours.promised = [];
					return;
				}
				// An editor opened since `settled` ended the last one is ended in turn.
				const ending = ours.users > 0 && hasPopupEdit() && endPopupEdit();
				if (idle(key) && !ending) break;
				await settled(key);
			}
			const promised = ours.promised.splice(0).map(({ id }) => id);
			if (promised.length > 0) letGo(key, ours, ours.release, promised);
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
	claim.asked = [];
	let from: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		from = await selfId(manager);
		const before = await holderOf(manager, key);
		// Left meanwhile: the unclaim aborted `taking` before anything listened.
		if (taking.signal.aborted || claims.get(key) !== claim) return;
		const waited = new AbortController();
		const stop = () => waited.abort();
		taking.signal.addEventListener("abort", stop);
		timer = setTimeout(stop, TAKE_MS);
		const take = async () => {
			clearTimeout(timer);
			claim.asking = true;
			// A taker passes the lock on to the one before it until it asks itself.
			stopYielding(claim);
			// Another tab that became the writer while this one waited ends this Take over.
			if ((await holderOf(manager, key)) !== before) return;
			await negotiate(key, claim, manager, taking.signal, from);
			await claim.deciding;
		};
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
		if (hidden() && claim.release === undefined) withdraw(claim);
		if (draftAccess(project, network) !== "writer")
			post({ kind: "abandoned", key, from, ids: claim.asked.splice(0) });
	}
}

/**
 * Why this tab may not start a save, Re-apply or rename of the network: it reads the
 * draft, or is letting go of its lock.
 */
export function handoverRefusal(
	project: string,
	network: string,
): string | undefined {
	const claim = claims.get(draftKey(project, network));
	if (claim !== undefined && letting(claim))
		return t`Another tab is taking over editing.`;
	if (draftAccess(project, network) === "reader")
		return t`Another tab is editing this draft.`;
	return undefined;
}

/** What to say of a write `holdHandover` did not run, or a tab that no longer writes. */
export const writeRefusal = (project: string, network: string): string =>
	handoverRefusal(project, network) ??
	(draftAccess(project, network) === undefined && locks() !== undefined
		? t`This network is no longer open in this tab, so nothing was changed.`
		: t`Another tab is editing this draft.`);

/**
 * Runs `work`, such as a save, once the lock has answered, only where this tab is not
 * the network's reader, and not while it lets go of the lock; the writer lets go only
 * once the work it ran settles. Resolves undefined for work it did not run, and says
 * why unless `notify` is false, for a caller that shows `writeRefusal` itself.
 */
export async function holdHandover<T>(
	project: string,
	network: string,
	work: () => Promise<T>,
	notify = true,
): Promise<T | undefined> {
	const key = draftKey(project, network);
	if (draftAccess(project, network) === "pending")
		await draftDecided(project, network);
	const refused = handoverRefusal(project, network);
	if (refused !== undefined) {
		if (notify) toast.add({ id: MOVED, title: refused, type: "info" });
		return undefined;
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
 * Whether this tab writes the network now: it holds its lock, or the browser has no
 * Web Locks.
 */
export const writesNetwork = (project: string, network: string): boolean =>
	accessWrites(draftAccess(project, network));

/** As `writesNetwork`, of the network's access as the store gives it. */
export const accessWrites = (access: DraftAccess | undefined): boolean =>
	(access ?? (locks() === undefined ? "writer" : undefined)) === "writer";

export type Held<T> =
	| { ran: true; value: T }
	| { ran: false; why: string; reason: "open" | "busy" | "other" };

// Has a Take over of the network answered while this tab holds it with no claim's
// grant. Returns the end, which says `released` to each request it heard.
function answerWhileHeld(key: string): () => void {
	const asked: string[] = [];
	holding.set(key, asked);
	listen();
	return () => {
		if (holding.get(key) === asked) holding.delete(key);
		for (const id of asked) post({ kind: "released", key, id });
	};
}

/**
 * Runs `work`, a write on the network, as its writer. Where this tab claims the network
 * it runs as `holdHandover` does, and only while this tab still writes it. Elsewhere,
 * as from the project's list of networks, it holds the network's lock for the work's
 * length, and refuses while another tab holds it. A move, as a rename's, also fences
 * the draft and writes it as the writer would. A delete also refuses while another tab
 * has the network open, as a hidden reader that holds no lock would become the writer
 * of the deleted network. Without Web Locks it runs.
 */
export async function holdNetwork<T>(
	project: string,
	network: string,
	work: () => Promise<T>,
	how: "writes" | "moves" | "deletes" = "writes",
): Promise<Held<T>> {
	const key = draftKey(project, network);
	const manager = locks();
	if (manager === undefined) return { ran: true, value: await work() };
	// A claim whose tab left the network holds the lock until it closes.
	const leaving = claims.get(key);
	if (leaving !== undefined && leaving.users === 0) await leaving.closed;
	if (claims.has(key) || reserved.has(key)) {
		// A rename's hold of its new name, which no claim has yet adopted.
		const end = claims.has(key) ? undefined : answerWhileHeld(key);
		try {
			const done = await holdHandover(
				project,
				network,
				async () =>
					writesNetwork(project, network) ? { value: await work() } : undefined,
				false,
			);
			return done === undefined
				? { ran: false, why: writeRefusal(project, network), reason: "other" }
				: { ran: true, value: done.value };
		} finally {
			end?.();
		}
	}
	if (holding.has(key))
		return {
			ran: false,
			why: t`Still saving ${network}. Try again.`,
			reason: "busy",
		};
	const elsewhere = {
		ran: false,
		why: t`Another tab has ${network} open.`,
		reason: "open",
	} as const;
	const unchecked = {
		ran: false,
		why: t`This browser could not check whether another tab has ${network} open. Try again.`,
		reason: "other",
	} as const;
	let stolen = false;
	let restore = () => {};
	let stopAnswering = () => {};
	const hold = async (lock: Lock | null): Promise<Held<T>> => {
		if (lock === null) return elsewhere;
		if (how === "deletes") {
			const open = await openElsewhere(manager, [`${presenceName(key)}/`]);
			if (open === undefined) return unchecked;
			if (open) return elsewhere;
		}
		const end = answerWhileHeld(key);
		const asked = holding.get(key);
		stopAnswering = () => {
			if (holding.get(key) === asked) holding.delete(key);
		};
		try {
			if (how !== "moves") return { ran: true, value: await work() };
			let current = true;
			const fenced = await takeDraftWrites(
				project,
				network,
				() => current && !stolen,
				Date.now(),
			);
			if (stolen) return elsewhere;
			if (!fenced) {
				current = false;
				return {
					ran: false,
					why: t`This browser could not reserve ${network}, so nothing was renamed. Try again.`,
					reason: "other",
				};
			}
			// A steal's AbortError can reach this tab after the fence's last read, so only
			// the lock manager says whether the grant still holds.
			const holds = await Promise.all([
				holderOf(manager, key),
				selfId(manager),
			]).then(
				([holder, here]) => (here === undefined ? undefined : holder === here),
				() => undefined,
			);
			if (holds === undefined) return unchecked;
			if (stolen || !holds) return elsewhere;
			const before = draftAccess(project, network);
			const fence = writerToken(project, network);
			setDraftAccess(project, network, "writer");
			// A claim opened meanwhile has set its own access, or waits for its grant
			// under the access it had before this one. One granted after a steal has
			// stored its own fence, and its "writer" is not this hold's.
			restore = () => {
				if (
					draftAccess(project, network) === "writer" &&
					writerToken(project, network) === fence
				)
					setDraftAccess(project, network, before);
			};
			try {
				return { ran: true, value: await work() };
			} finally {
				current = false;
				restore();
			}
		} finally {
			end();
		}
	};
	let running: Promise<Held<T>> | undefined;
	try {
		return await manager.request(
			lockName(key),
			{ ifAvailable: true },
			(lock) => {
				running = hold(lock);
				return running;
			},
		);
	} catch {
		// A steal ends the grant, not the work: its outcome is what landed. The access
		// goes at once, so a rename still reserving its new name is not sent.
		stolen = true;
		restore();
		stopAnswering();
		if (running !== undefined) return running;
		return unchecked;
	}
}

// Whether another tab holds or asks for a lock named with one of `prefixes`; undefined
// where the browser could not say.
async function openElsewhere(
	manager: LockManager,
	prefixes: readonly string[],
): Promise<boolean | undefined> {
	try {
		const [{ held = [], pending = [] }, here] = await Promise.all([
			manager.query(),
			selfId(manager),
		]);
		return [...held, ...pending].some(
			(each) =>
				prefixes.some((prefix) => each.name?.startsWith(prefix)) &&
				each.clientId !== here,
		);
	} catch {
		return undefined;
	}
}

/**
 * Runs `work`, a rename of the project, holding the lock of each network of it that has
 * a draft here, as `holdNetwork` does for a move; refuses while another tab has any of
 * its networks open, as a rename would strand it.
 */
export async function holdProject<T>(
	project: string,
	work: (held: ReadonlySet<string>) => Promise<T>,
): Promise<Held<T>> {
	const manager = locks();
	let networks: string[];
	try {
		networks = await projectDrafts(project);
	} catch {
		return {
			ran: false,
			why: t`This browser could not read the drafts of ${project}. Try again.`,
			reason: "other",
		};
	}
	if (manager === undefined)
		return { ran: true, value: await work(new Set(networks)) };
	const open = await openElsewhere(manager, [
		lockName(`${project}/`),
		presenceName(`${project}/`),
	]);
	if (open === undefined)
		return {
			ran: false,
			why: t`This browser could not check the project's networks. Try again.`,
			reason: "other",
		};
	if (open)
		return {
			ran: false,
			why: t`Another tab has a network of ${project} open.`,
			reason: "open",
		};
	const holdAll = async ([first, ...rest]: string[]): Promise<Held<T>> => {
		if (first === undefined)
			return { ran: true, value: await work(new Set(networks)) };
		const held = await holdNetwork(
			project,
			first,
			() => holdAll(rest),
			"moves",
		);
		return held.ran ? held.value : held;
	};
	return holdAll(networks);
}

/**
 * A rename's hold of the new name's lock, kept through the rename and the move: `token`
 * is the fence the move checks. `handOff` leaves the claim that follows the rename
 * ADOPT_MS to adopt it; `cancel` lets it go at once. A `cancel` before `handOff` is a
 * rename that was not made: a retirement mark the hold's fence cleared is put back.
 */
export interface Reserving {
	token?: string;
	cancel: () => void;
	handOff: () => void;
}

export type Reservation = "taken" | "refused" | Reserving;

/** A move no hold of the new name's lock governs. */
export const unreserved: Reserving = { cancel: () => {}, handOff: () => {} };

/**
 * In the writer of the network's draft under its old name, takes the lock of the new
 * name a rename moves the draft to, so no other tab writes it first. "taken" where
 * another tab holds it, and "refused" where the browser will not fence it, the store
 * was reset before the lock decided, this tab still has the new name claimed or held
 * for another rename, or it stopped writing the old name's draft meanwhile: the network
 * is then not renamed. No token where no lock governs the move.
 */
export async function reserveDraft(
	project: string,
	from: string,
	to: string,
): Promise<Reservation> {
	const manager = locks();
	const key = draftKey(project, to);
	if (!(await draftDecided(project, from))) return "refused";
	if (manager === undefined) return unreserved;
	if (draftAccess(project, from) !== "writer") return "refused";
	if (claims.has(key) || reserved.has(key)) return "refused";
	let kept: Reserved | undefined;
	return new Promise((answered) => {
		manager
			.request(lockName(key), { ifAvailable: true }, (lock) => {
				if (lock === null) return answered("taken");
				return new Promise<void>((release) => {
					const ours: Reserved = {
						release,
						fenced: false,
						grantedTime: Date.now(),
						onLost: () => {
							if (reserved.get(key) !== ours) return;
							reserved.delete(key);
							if (!claims.has(key)) setDraftAccess(project, to, undefined);
						},
					};
					kept = ours;
					reserved.set(key, ours);
					let unmarked = false;
					let handedOff = false;
					const letGo = () => {
						if (reserved.get(key) !== ours) return;
						ours.onLost();
						clearTimeout(ours.timer);
						if (unmarked && !handedOff)
							void markRetired(project, to).finally(release);
						else release();
					};
					void takeDraftWrites(
						project,
						to,
						() => reserved.get(key) === ours,
						ours.grantedTime,
						undefined,
						() => {
							unmarked = true;
						},
					).then(async (fenced) => {
						// A steal's notice can reach this tab after the new holder's grant.
						const holds =
							fenced &&
							(await Promise.all([
								holderOf(manager, draftKey(project, from)),
								selfId(manager),
							]).then(
								([holder, here]) => here === undefined || holder === here,
								() => true,
							));
						if (
							!holds ||
							reserved.get(key) !== ours ||
							claims.has(key) ||
							draftAccess(project, from) !== "writer"
						) {
							letGo();
							return answered("refused");
						}
						// While it holds the lock, before a claim adopts it: so an edit made
						// as the renamed page loads lands.
						ours.fenced = true;
						setDraftAccess(project, to, "writer");
						answered({
							token: writerToken(project, to),
							cancel: letGo,
							handOff: () => {
								handedOff = true;
								if (reserved.get(key) !== ours || ours.timer !== undefined)
									return;
								// A write made under the hold meanwhile keeps it.
								ours.timer = setTimeout(
									() => void workSettled(key).then(letGo),
									ADOPT_MS,
								);
							},
						});
					});
				});
			})
			.catch((error: unknown) => {
				kept?.onLost();
				answered(
					error instanceof DOMException && error.name === "AbortError"
						? "taken"
						: "refused",
				);
			});
	});
}

/**
 * For a network's pages: marks the network open in this tab while they are, for
 * `holdProject` in another tab to see. Returns the unmark.
 */
export function markPresent(project: string, network: string): () => void {
	const manager = locks();
	if (manager === undefined) return () => {};
	let gone = false;
	let release = () => {};
	void manager
		.request(
			`${presenceName(draftKey(project, network))}/${freshId()}`,
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
					if (gone) resolve();
				}),
		)
		.catch(() => undefined);
	return () => {
		gone = true;
		release();
	};
}

export function announceRenamed(project: string, from: string, to: string) {
	const key = draftKey(project, from);
	const claim = claims.get(key);
	// Also where the draft stayed under the old name.
	if (claim !== undefined) renameAway(claim);
	post({ kind: "renamed", key, to });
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

/**
 * For a network's route, as it starts to read the network: notes a save of it another
 * tab announces before `savedWhileRead` takes the note, which the layout's subscription
 * to saves would miss.
 */
export function noteSavesWhileRead(project: string, network: string): void {
	listen();
	readings.set(draftKey(project, network), false);
}

/** Whether a save was heard since `noteSavesWhileRead`; ends the note. */
export function savedWhileRead(project: string, network: string): boolean {
	const key = draftKey(project, network);
	const heard = readings.get(key) === true;
	readings.delete(key);
	return heard;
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
onSuperseded(async (key, over) => {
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
		claim.grantedTime ?? Date.now(),
		over,
	);
});

/** Tests wait on this, as the draft bar waits for the lock to answer before it draws. */
export async function draftLocksDecided(): Promise<void> {
	for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
	await Promise.all([...claims.values()].map((claim) => claim.deciding));
}

/** Tests call this, as a page load starts with no lock asked for. */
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
	holding.clear();
	document.removeEventListener("visibilitychange", seen);
	watching = false;
	answers.clear();
	held.clear();
	readings.clear();
	channel?.close();
	channel = undefined;
	self = undefined;
}
