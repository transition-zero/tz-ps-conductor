import { t } from "@lingui/core/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
	DRAFT_RECOVERY_WAIT_MS,
	DRAFT_WRITE_PAUSE_MS,
} from "@/features/workflows/constants";
import {
	applyEdit,
	applyRedo,
	applyUndo,
	type DraftHistory,
	EMPTY_HISTORY,
} from "@/features/workflows/draft-history";
import { toast } from "@/ui/toast";

export interface WorkflowDraft {
	form: WorkflowForm;
	baseVersionId?: string;
	edits: number;
}

export type DraftSlot = "draft" | "stored";

// `draft` holds a workflow never saved; `stored` the edits made to a stored one.
export type WorkflowSlots = Partial<Record<DraftSlot, WorkflowDraft>>;

export type ProjectDrafts = Record<string, WorkflowSlots>;

export type Drafts = Record<string, ProjectDrafts>;

// The slot as a save sends it. `revision` is this tab's, so `markSaved` can tell this
// tab's later edits from another window's.
export interface SentDraft {
	form: WorkflowForm;
	text: string;
	edits: number;
	baseVersionId?: string;
	revision: number;
}

// The revisions of this tab's unbroken line of edits to a slot, oldest and newest.
export interface SlotRevisions {
	first: number;
	last: number;
}

interface WorkflowDrafts {
	drafts: Drafts;
	// False, and nothing written, when the project already has an unsaved draft of that name or
	// `wanted`, asked once the lock is held, resolves false. Rejects, changing nothing,
	// when the browser cannot store the drafts.
	create: (
		project: string,
		name: string,
		form: WorkflowForm,
		wanted?: () => boolean | Promise<boolean>,
	) => Promise<boolean>;
	// With `found`, from `slotAsFound`, and once `flush` has written this tab's edits, drops
	// this tab's slot only while it stands as found, and the stored one only while it does
	// too, so no later edit here or in another window is lost; false when it kept either.
	discard: (
		project: string,
		name: string,
		slot: DraftSlot,
		found?: string,
	) => Promise<boolean>;
	moveProject: (from: string, to: string) => Promise<void>;
	// The slot of `from` becomes `to`'s, its form named `to` and its undo history ended. Its
	// base becomes `onto.to` when it was `onto.from`. "kept" when `to` already holds the slot,
	// this tab's unwritten edits to it included, unless `replaces` answers true for that
	// slot, which drops it; "none" when `from` holds none, whose undo history then ends too,
	// and `to`'s slot is dropped when `replaces` answers true for it.
	// Rejects, changing nothing, when the browser refuses it.
	moveWorkflow: (
		project: string,
		from: string,
		to: string,
		slot: DraftSlot,
		onto?: { from: string; to: string },
		replaces?: (held: WorkflowDraft) => boolean,
	) => Promise<"moved" | "kept" | "none">;
	dropProject: (project: string) => Promise<void>;
	// Ends the undo history this tab holds for the slot, for a name the slot has left.
	endHistory: (project: string, name: string, slot: DraftSlot) => void;
	// In memory only, by `historyKey`: the undo history ends with the tab.
	history: Record<string, DraftHistory>;
	// The slots this tab has changed since it last wrote them, by `historyKey`.
	unwritten: Record<string, true>;
	// A stored workflow's slot undone to no edits, kept in memory only so Redo can bring
	// it back, by `historyKey`.
	undone: Record<string, WorkflowDraft>;
	refused: boolean;
	// In memory only, by `historyKey`: dropped once another tab rewrites the slot.
	revisions: Record<string, SlotRevisions>;
	// The unwritten slots a refused save changed, by `historyKey`, each mapped to the
	// stored text it found for every slot that save changes.
	cleanups: Record<string, Record<string, string>>;
	// A refused create's edits made while it was sent, by the draft's `historyKey`: they
	// stay in the draft if another window takes the `stored` slot they move to.
	fallbacks: Record<string, WorkflowDraft>;
	// Without the slot, `base` makes a stored workflow's on the version it was read at.
	edit: (
		project: string,
		name: string,
		slot: DraftSlot,
		change: (form: WorkflowForm) => WorkflowForm,
		options?: {
			coalesce?: string;
			base?: { form: WorkflowForm; baseVersionId: string };
		},
	) => void;
	undo: (project: string, name: string, slot: DraftSlot) => void;
	redo: (project: string, name: string, slot: DraftSlot) => void;
	// The slot as it stands, to send; starts this tab's line of revisions when it has none.
	sending: (
		project: string,
		name: string,
		slot: DraftSlot,
	) => SentDraft | undefined;
	// Ends the slot's undo history. Drops the slot when it holds the form sent; moves this
	// tab's edits since onto `versionId` as the `stored` slot, counted from the save,
	// unless a create finds a `stored` slot there; leaves any other slot as it is. A write
	// the browser refuses stays in memory, and is said, rather than thrown.
	markSaved: (
		project: string,
		name: string,
		slot: DraftSlot,
		sent: SentDraft,
		versionId: string,
	) => Promise<void>;
	// Moves the `stored` slot onto `versionId`, keeping its form and count; none, no change.
	rebase: (project: string, name: string, versionId: string) => void;
	// False when the browser refused the write.
	flush: () => Promise<boolean>;
	writeNow: () => void;
}

export const historyKey = (project: string, name: string, slot: DraftSlot) =>
	JSON.stringify([project, name, slot]);

const readHistoryKey = (key: string) =>
	JSON.parse(key) as [string, string, DraftSlot];

const ofProject = <T>(record: Record<string, T>, project: string) =>
	Object.fromEntries(
		Object.entries(record).filter(
			([key]) => readHistoryKey(key)[0] === project,
		),
	);

const withoutProject = <T>(record: Record<string, T>, project: string) =>
	Object.fromEntries(
		Object.entries(record).filter(
			([key]) => readHistoryKey(key)[0] !== project,
		),
	);

const DRAFTS_KEY = "conductor:workflow-drafts";

const NO_DRAFTS: ProjectDrafts = Object.freeze({});

// Own keys only: a project or workflow may be named `constructor` or `__proto__`.
export const projectDraftsOf = (
	drafts: Drafts,
	project: string,
): ProjectDrafts =>
	(Object.hasOwn(drafts, project) && drafts[project]) || NO_DRAFTS;

export function workflowSlotsOf(
	drafts: Drafts,
	project: string,
	name: string,
): WorkflowSlots | undefined {
	const found = projectDraftsOf(drafts, project);
	return Object.hasOwn(found, name) ? found[name] : undefined;
}

export const workflowDraftOf = (
	drafts: Drafts,
	project: string,
	name: string,
	slot: DraftSlot,
): WorkflowDraft | undefined => workflowSlotsOf(drafts, project, name)?.[slot];

const without = <T>(record: Record<string, T>, key: string) =>
	Object.fromEntries(Object.entries(record).filter(([each]) => each !== key));

const DRAFTS_VERSION = 1;

type UnslottedDrafts = Record<string, Record<string, WorkflowDraft>>;

// Before slots each name held one draft, a stored workflow's when it had a version.
function slotted(drafts: UnslottedDrafts): Drafts {
	return Object.fromEntries(
		Object.entries(drafts).map(([project, named]) => [
			project,
			Object.fromEntries(
				Object.entries(named).map(([name, draft]) => [
					name,
					{ [draft.baseVersionId === undefined ? "draft" : "stored"]: draft },
				]),
			),
		]),
	);
}

const storedDrafts = (stored: unknown, version = DRAFTS_VERSION): Drafts => {
	const drafts = (stored as { drafts?: Drafts } | undefined)?.drafts ?? {};
	return version < DRAFTS_VERSION
		? slotted(drafts as unknown as UnslottedDrafts)
		: drafts;
};

interface RecoveredEdit {
	project: string;
	name: string;
	slot: DraftSlot;
	draft?: WorkflowDraft;
	// A refused save's cleanup: the stored text of every slot it changes, by `historyKey`.
	expected?: Record<string, string>;
	// Written instead while the slot alone is as `expected` says.
	fallback?: WorkflowDraft;
}

interface Capture {
	closedAt: number;
	edits: RecoveredEdit[];
}

const RECOVERY_PREFIX = `${DRAFTS_KEY}:recovery:`;

// `randomUUID` exists only on a secure origin; the server may be reached over plain HTTP.
const windowId = Array.from(
	crypto.getRandomValues(new Uint32Array(4)),
	(part) => part.toString(36),
).join("");

let captures = 0;

// The captures merged into the drafts the next `stored` writes.
const merged = new Set<string>();

function recoveryKeys(): string[] {
	const keys: string[] = [];
	for (let index = 0; index < localStorage.length; index += 1) {
		const key = localStorage.key(index);
		if (key?.startsWith(RECOVERY_PREFIX)) keys.push(key);
	}
	return keys;
}

const isRecoveredEdit = (edit: unknown): edit is RecoveredEdit => {
	const { project, name, slot, draft, expected, fallback } = (edit ??
		{}) as Partial<RecoveredEdit>;
	const isDraft = (held: unknown) =>
		held === undefined || (typeof held === "object" && held !== null);
	return (
		typeof project === "string" &&
		typeof name === "string" &&
		(slot === "draft" || slot === "stored") &&
		isDraft(draft) &&
		isDraft(expected) &&
		Object.values(expected ?? {}).every((text) => typeof text === "string") &&
		isDraft(fallback)
	);
};

function readCapture(key: string): Capture | undefined {
	try {
		const capture = JSON.parse(localStorage.getItem(key) ?? "") as Capture;
		if (
			typeof capture.closedAt === "number" &&
			Array.isArray(capture.edits) &&
			capture.edits.every(isRecoveredEdit)
		)
			return capture;
	} catch {}
	localStorage.removeItem(key);
	return undefined;
}

function withRecovered(drafts: Drafts): Drafts {
	const read = recoveryKeys().flatMap((key) => {
		const capture = readCapture(key);
		return capture === undefined ? [] : [{ key, ...capture }];
	});
	read.sort((a, b) => a.closedAt - b.closedAt || a.key.localeCompare(b.key));
	let result = drafts;
	for (const { key, edits } of read) {
		const found = result;
		for (const { project, name, slot, draft, expected, fallback } of edits) {
			const slotKey = historyKey(project, name, slot);
			if (expected === undefined || isAsFound(found, expected))
				result = withSlot(result, project, name, slot, draft);
			else if (
				fallback !== undefined &&
				slotText(found, slotKey) === expected[slotKey]
			)
				result = withSlot(result, project, name, slot, fallback);
		}
		merged.add(key);
	}
	return result;
}

// A missing key means every draft was cleared.
function latestDrafts(inMemory: Drafts): Drafts {
	merged.clear();
	let stored = inMemory;
	try {
		const raw = localStorage.getItem(DRAFTS_KEY);
		if (raw === null) stored = {};
		else {
			const { state, version } = JSON.parse(raw);
			stored = storedDrafts(state, version);
		}
	} catch {
		return inMemory;
	}
	return withRecovered(stored);
}

function withSlot(
	drafts: Drafts,
	project: string,
	name: string,
	slot: DraftSlot,
	draft: WorkflowDraft | undefined,
): Drafts {
	const slots = without(workflowSlotsOf(drafts, project, name) ?? {}, slot);
	const named = without(projectDraftsOf(drafts, project), name);
	const nextNamed =
		draft === undefined && Object.keys(slots).length === 0
			? named
			: {
					...named,
					[name]: draft === undefined ? slots : { ...slots, [slot]: draft },
				};
	const others = without(drafts, project);
	return Object.keys(nextNamed).length === 0
		? others
		: { ...others, [project]: nextNamed };
}

// Another tab's write replaces every slot but those this tab has yet to write.
function withUnwritten(
	drafts: Drafts,
	inMemory: Drafts,
	unwritten: Record<string, true>,
	restored: Record<string, WorkflowDraft> = {},
): Drafts {
	let merged = drafts;
	for (const key of Object.keys(unwritten)) {
		const [project, name, slot] = readHistoryKey(key);
		merged = withSlot(
			merged,
			project,
			name,
			slot,
			Object.hasOwn(restored, key)
				? restored[key]
				: workflowDraftOf(inMemory, project, name, slot),
		);
	}
	return merged;
}

const slotText = (drafts: Drafts, key: string) =>
	JSON.stringify(workflowDraftOf(drafts, ...readHistoryKey(key)) ?? null);

/**
 * A slot's draft as text, for `discard`'s `found`. A slot with no draft reads as `"null"`,
 * which keeps a draft made after this was taken; an omitted `found` discards whatever is there.
 */
export const slotAsFound = (
	drafts: Drafts,
	project: string,
	name: string,
	slot: DraftSlot,
) => slotText(drafts, historyKey(project, name, slot));

const isAsFound = (drafts: Drafts, expected: Record<string, string>) =>
	Object.entries(expected).every(
		([key, text]) => slotText(drafts, key) === text,
	);

// A stale cleanup with a fallback, on a slot still as the save found it, becomes an
// ordinary unwritten edit holding the fallback: `restored`.
function pending(
	drafts: Drafts,
	unwritten: Record<string, true>,
	cleanups: Record<string, Record<string, string>>,
	fallbacks: Record<string, WorkflowDraft>,
) {
	const stale = Object.entries(cleanups)
		.filter(([, expected]) => !isAsFound(drafts, expected))
		.map(([key]) => key);
	const restored: Record<string, WorkflowDraft> = Object.fromEntries(
		stale.flatMap((key) => {
			const fallback = Object.hasOwn(fallbacks, key)
				? fallbacks[key]
				: undefined;
			return fallback !== undefined &&
				slotText(drafts, key) === cleanups[key]?.[key]
				? [[key, fallback]]
				: [];
		}),
	);
	return {
		unwritten: stale
			.filter((key) => !Object.hasOwn(restored, key))
			.reduce(without, unwritten),
		cleanups: stale.reduce(without, cleanups),
		fallbacks: stale.reduce(without, fallbacks),
		restored,
	};
}

// A slot's undo history and revisions hold only while no other tab has rewritten the
// slot: its form, its count of edits or its version.
function kept<T>(
	record: Record<string, T>,
	before: Drafts,
	after: Drafts,
): Record<string, T> {
	return Object.fromEntries(
		Object.entries(record).filter(
			([key]) => slotText(before, key) === slotText(after, key),
		),
	);
}

let revision = 0;

const nextRevisions = (
	revisions: Record<string, SlotRevisions>,
	key: string,
): SlotRevisions => {
	revision += 1;
	const held = Object.hasOwn(revisions, key) ? revisions[key] : undefined;
	return { first: held?.first ?? revision, last: revision };
};

let pendingWrite: ReturnType<typeof setTimeout> | undefined;

// Stored before the state changes, so a write the browser refuses changes nothing here.
function stored(drafts: Drafts): Drafts {
	localStorage.setItem(
		DRAFTS_KEY,
		JSON.stringify({ state: { drafts }, version: DRAFTS_VERSION }),
	);
	for (const key of merged) localStorage.removeItem(key);
	merged.clear();
	return drafts;
}

async function underLock<T>(
	write: () => T | Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	if (!("locks" in navigator)) return write();
	return navigator.locks.request(DRAFTS_KEY, { signal }, async () => write());
}

// Publishes drafts read from storage, keeping this tab's unwritten edits.
function publish(drafts: Drafts) {
	const {
		drafts: inMemory,
		unwritten,
		cleanups,
		fallbacks,
		history,
		revisions,
	} = useWorkflowDrafts.getState();
	const { restored, ...still } = pending(
		drafts,
		unwritten,
		cleanups,
		fallbacks,
	);
	const next = withUnwritten(drafts, inMemory, still.unwritten, restored);
	useWorkflowDrafts.setState({
		drafts: next,
		...still,
		history: kept(history, inMemory, next),
		revisions: kept(revisions, inMemory, next),
	});
}

function refuse() {
	if (!useWorkflowDrafts.getState().refused)
		toast.add({
			title: t`Could not keep your changes in this browser. They stay while this tab is open.`,
			type: "error",
		});
	useWorkflowDrafts.setState({ refused: true });
}

let recovered = typeof window === "undefined";

// Merges every capture into the stored drafts and publishes the result, which stays in
// memory, with the captures kept, when the browser refuses to store it.
const recoverUnderLock = (signal?: AbortSignal) =>
	underLock(() => {
		const drafts = latestDrafts(useWorkflowDrafts.getState().drafts);
		if (merged.size > 0)
			try {
				stored(drafts);
			} catch {
				refuse();
			}
		publish(drafts);
	}, signal);

/**
 * The browser's drafts of workflows, shared by every tab of the profile.
 *
 * - Every read, change and write of the stored drafts runs under one Web Lock and starts
 *   from what is stored with every capture merged in, so no tab writes over a draft
 *   another stored meanwhile.
 * - Another tab's write replaces every slot but those this tab has yet to write.
 * - A project move stores this tab's unwritten slots of the project with it, or rejects
 *   and changes nothing; a drop forgets them. Neither leaves one to come back later.
 * - A closing page, which may never get the lock, writes its unwritten slots as a
 *   capture: a key of its own, `<prefix><window>:<n>`, written once, holding `closedAt`.
 *   The capture then carries them, so a page restored from the back/forward cache never
 *   writes them again over a newer edit merged from it.
 *   A locked write merges the captures oldest `closedAt` first and, once the drafts are
 *   stored, deletes exactly the keys it merged.
 * - An open window merges another's capture when its storage event lands, as a load does.
 * - No edit, undo or redo lands before this window's load has merged the captures, or
 *   has given up waiting for the lock: until `workflowDraftsRecovered` settles they
 *   change nothing, and the editor's route waits for it.
 * - Undo goes back no further than a save: `markSaved` ends the slot's history, since
 *   undoing a stored slot to no edits drops it.
 * - A save moves on only what this tab sent and its own edits since: each edit, undo or
 *   redo here takes a new revision, the line breaks when another tab rewrites the slot,
 *   and `markSaved` leaves any slot not on that line, on the version sent, as it is.
 * - A save the browser refused to store keeps its cleanup unwritten, but only while each
 *   slot it changes is stored as the save found it: a later write, another tab's write
 *   and a capture's recovery drop it otherwise. An edit here, or a rebase of the
 *   `stored` slot, makes it an ordinary edit, as is a stored workflow's cleanup that
 *   moves this tab's edits since onto the saved version.
 *   A create's edits made while it was sent then stay in its draft, as an ordinary edit,
 *   while the draft alone is as the create found it: no other window's `stored` slot is
 *   written over, and no edit is lost.
 */
export const useWorkflowDrafts = create<WorkflowDrafts>()(
	persist(
		(set, get) => {
			const scheduleWrite = () => {
				clearTimeout(pendingWrite);
				pendingWrite = setTimeout(
					() => void get().flush(),
					DRAFT_WRITE_PAUSE_MS,
				);
			};
			const write = () => {
				const { drafts: inMemory, unwritten, cleanups, fallbacks } = get();
				if (Object.keys(unwritten).length === 0) return true;
				const fromStorage = latestDrafts(inMemory);
				const still = pending(fromStorage, unwritten, cleanups, fallbacks);
				const merged = withUnwritten(
					fromStorage,
					inMemory,
					still.unwritten,
					still.restored,
				);
				try {
					stored(merged);
				} catch {
					refuse();
					return false;
				}
				set({
					drafts: merged,
					unwritten: {},
					cleanups: {},
					fallbacks: {},
					refused: false,
					history: kept(get().history, inMemory, merged),
					revisions: kept(get().revisions, inMemory, merged),
				});
				return true;
			};
			const step = (
				project: string,
				name: string,
				slot: DraftSlot,
				apply: (
					draft: WorkflowDraft,
					history: DraftHistory,
				) => [WorkflowDraft, DraftHistory] | undefined,
				base?: WorkflowDraft,
			) => {
				if (!recovered) return;
				const {
					drafts,
					history,
					unwritten,
					undone,
					revisions,
					cleanups,
					fallbacks,
				} = get();
				const key = historyKey(project, name, slot);
				const draft =
					workflowDraftOf(drafts, project, name, slot) ??
					base ??
					(Object.hasOwn(undone, key) ? undone[key] : undefined);
				if (draft === undefined) return;
				const applied = apply(draft, history[key] ?? EMPTY_HISTORY);
				if (applied === undefined) return;
				const [next, nextHistory] = applied;
				// A stored workflow's slot with no edits would hide a newer version of it.
				const isUndone = slot === "stored" && next.edits <= 0;
				set({
					drafts: withSlot(
						drafts,
						project,
						name,
						slot,
						isUndone ? undefined : next,
					),
					history: { ...history, [key]: nextHistory },
					unwritten: { ...unwritten, [key]: true },
					cleanups: without(cleanups, key),
					fallbacks: without(fallbacks, historyKey(project, name, "draft")),
					undone: isUndone ? { ...undone, [key]: next } : without(undone, key),
					revisions: { ...revisions, [key]: nextRevisions(revisions, key) },
				});
				scheduleWrite();
			};
			return {
				drafts: {},
				history: {},
				unwritten: {},
				undone: {},
				revisions: {},
				cleanups: {},
				fallbacks: {},
				refused: false,
				edit: (project, name, slot, change, options = {}) => {
					const { coalesce, base } = options;
					step(
						project,
						name,
						slot,
						(draft, history) =>
							applyEdit(draft, history, change, coalesce, performance.now()),
						slot === "stored" && base !== undefined
							? { ...base, edits: 0 }
							: undefined,
					);
				},
				undo: (project, name, slot) => step(project, name, slot, applyUndo),
				sending: (project, name, slot) => {
					const draft = workflowDraftOf(get().drafts, project, name, slot);
					if (draft === undefined) return undefined;
					const key = historyKey(project, name, slot);
					const { revisions } = get();
					const held = Object.hasOwn(revisions, key)
						? revisions[key]
						: undefined;
					const line = held ?? nextRevisions(revisions, key);
					if (held === undefined)
						set({ revisions: { ...revisions, [key]: line } });
					return {
						form: draft.form,
						text: JSON.stringify(draft.form),
						edits: draft.edits,
						...(draft.baseVersionId !== undefined && {
							baseVersionId: draft.baseVersionId,
						}),
						revision: line.last,
					};
				},
				markSaved: async (project, name, slot, sent, versionId) => {
					await get().flush();
					return underLock(() => {
						const { drafts: inMemory, history, undone, revisions } = get();
						const fromStorage = latestDrafts(inMemory);
						const { unwritten, cleanups, fallbacks, restored } = pending(
							fromStorage,
							get().unwritten,
							get().cleanups,
							get().fallbacks,
						);
						const latest = withUnwritten(
							fromStorage,
							inMemory,
							unwritten,
							restored,
						);
						const key = historyKey(project, name, slot);
						const held = workflowDraftOf(latest, project, name, slot);
						const line = Object.hasOwn(revisions, key)
							? revisions[key]
							: undefined;
						const isOnSent =
							held !== undefined && held.baseVersionId === sent.baseVersionId;
						const isSent = isOnSent && JSON.stringify(held.form) === sent.text;
						const isLater =
							isOnSent &&
							!isSent &&
							line !== undefined &&
							line.first <= sent.revision &&
							sent.revision <= line.last &&
							slotText(latest, key) === slotText(inMemory, key);
						const storedKey = historyKey(project, name, "stored");
						const movesLater =
							isLater &&
							(slot === "stored" ||
								workflowDraftOf(latest, project, name, "stored") === undefined);
						const changed = [
							...(isSent || movesLater ? [key] : []),
							...(movesLater && slot !== "stored" ? [storedKey] : []),
						];
						const cleared = withSlot(
							latest,
							project,
							name,
							slot,
							isSent || movesLater ? undefined : held,
						);
						const next =
							movesLater && held !== undefined
								? withSlot(cleared, project, name, "stored", {
										form: held.form,
										baseVersionId: versionId,
										edits: Math.max(1, held.edits - sent.edits),
									})
								: cleared;
						const dropped = <T>(record: Record<string, T>) =>
							changed.reduce(without, record);
						const conditional = changed.filter(
							(each) => !(movesLater && slot === "stored" && each === key),
						);
						const found = Object.fromEntries(
							changed.map((each) => [each, slotText(fromStorage, each)]),
						);
						let wrote = true;
						try {
							stored(next);
						} catch {
							refuse();
							wrote = false;
						}
						set({
							...(wrote ? { refused: false } : {}),
							history: dropped(history),
							undone: dropped(undone),
							revisions: dropped(revisions),
							unwritten: wrote
								? {}
								: {
										...dropped(unwritten),
										...Object.fromEntries(changed.map((each) => [each, true])),
									},
							cleanups: wrote
								? {}
								: {
										...dropped(cleanups),
										...Object.fromEntries(
											conditional.map((each) => [each, found]),
										),
									},
							fallbacks: wrote
								? {}
								: {
										...dropped(fallbacks),
										...(movesLater &&
											slot !== "stored" &&
											held !== undefined && { [key]: held }),
									},
						});
						if (wrote) publish(next);
						else
							set(({ history, revisions }) => ({
								drafts: next,
								history: kept(history, inMemory, next),
								revisions: kept(revisions, inMemory, next),
							}));
					});
				},
				rebase: (project, name, versionId) => {
					if (!recovered) return;
					const { drafts, unwritten, cleanups } = get();
					const held = workflowDraftOf(drafts, project, name, "stored");
					if (held === undefined) return;
					const key = historyKey(project, name, "stored");
					set({
						drafts: withSlot(drafts, project, name, "stored", {
							...held,
							baseVersionId: versionId,
						}),
						unwritten: { ...unwritten, [key]: true },
						cleanups: without(cleanups, key),
					});
					scheduleWrite();
				},
				redo: (project, name, slot) => step(project, name, slot, applyRedo),
				flush: async () => {
					clearTimeout(pendingWrite);
					if (Object.keys(get().unwritten).length === 0) return true;
					return underLock(write);
				},
				writeNow: () => {
					clearTimeout(pendingWrite);
					const { drafts, unwritten, cleanups, fallbacks } = get();
					const edits = Object.keys(unwritten).map((key): RecoveredEdit => {
						const [project, name, slot] = readHistoryKey(key);
						return {
							project,
							name,
							slot,
							draft: workflowDraftOf(drafts, project, name, slot),
							...(Object.hasOwn(cleanups, key) && { expected: cleanups[key] }),
							...(Object.hasOwn(fallbacks, key) && {
								fallback: fallbacks[key],
							}),
						};
					});
					if (edits.length === 0) return;
					try {
						captures += 1;
						localStorage.setItem(
							`${RECOVERY_PREFIX}${windowId}:${captures}`,
							JSON.stringify({ closedAt: Date.now(), edits }),
						);
						set({ unwritten: {}, cleanups: {}, fallbacks: {} });
					} catch {
						// The page is closing, so there is no one to tell.
					}
				},
				create: async (project, name, form, wanted) => {
					await get().flush();
					return underLock(async () => {
						if (wanted !== undefined && !(await wanted())) return false;
						const drafts = latestDrafts(get().drafts);
						if (workflowDraftOf(drafts, project, name, "draft") !== undefined) {
							publish(drafts);
							return false;
						}
						publish(
							stored(
								withSlot(drafts, project, name, "draft", { form, edits: 0 }),
							),
						);
						return true;
					});
				},
				discard: async (project, name, slot, found) => {
					if (found === undefined) await get().flush();
					return underLock(() => {
						const key = historyKey(project, name, slot);
						const fromStorage = latestDrafts(get().drafts);
						if (found !== undefined && slotText(get().drafts, key) !== found) {
							publish(fromStorage);
							return false;
						}
						const isStoredAsFound =
							found === undefined || slotText(fromStorage, key) === found;
						const drafts = isStoredAsFound
							? stored(withSlot(fromStorage, project, name, slot, undefined))
							: fromStorage;
						const {
							history,
							unwritten,
							undone,
							revisions,
							cleanups,
							fallbacks,
						} = get();
						set({
							history: without(history, key),
							unwritten: without(unwritten, key),
							cleanups: without(cleanups, key),
							fallbacks: without(fallbacks, historyKey(project, name, "draft")),
							undone: without(undone, key),
							revisions: without(revisions, key),
						});
						publish(drafts);
						return isStoredAsFound;
					});
				},
				// A draft the new name already holds stays, and the old name keeps the one it displaced.
				moveProject: async (from, to) => {
					await get().flush();
					return underLock(() => {
						const {
							drafts: inMemory,
							unwritten,
							undone,
							cleanups,
							fallbacks,
						} = get();
						const fromStorage = latestDrafts(inMemory);
						const still = pending(fromStorage, unwritten, cleanups, fallbacks);
						const drafts = withUnwritten(
							fromStorage,
							inMemory,
							ofProject(still.unwritten, from),
							still.restored,
						);
						const moving = projectDraftsOf(drafts, from);
						if (moving === NO_DRAFTS || from === to) {
							publish(drafts);
							return;
						}
						const target = projectDraftsOf(drafts, to);
						const kept = Object.fromEntries(
							Object.entries(moving).filter(([name]) =>
								Object.hasOwn(target, name),
							),
						);
						const moved = stored({
							...without(drafts, from),
							[to]: { ...moving, ...target },
							...(Object.keys(kept).length > 0 && { [from]: kept }),
						});
						set({
							unwritten: withoutProject(unwritten, from),
							cleanups: withoutProject(cleanups, from),
							fallbacks: withoutProject(fallbacks, from),
							undone: withoutProject(undone, from),
						});
						publish(moved);
					});
				},
				moveWorkflow: async (
					project,
					from,
					to,
					slot,
					onto,
					replaces = () => false,
				) => {
					await get().flush();
					return underLock(() => {
						const fromKey = historyKey(project, from, slot);
						const toKey = historyKey(project, to, slot);
						const { drafts: inMemory, unwritten, cleanups, fallbacks } = get();
						const fromStorage = latestDrafts(inMemory);
						const still = pending(fromStorage, unwritten, cleanups, fallbacks);
						const drafts = withUnwritten(
							fromStorage,
							inMemory,
							Object.fromEntries(
								[fromKey, toKey]
									.filter((key) => Object.hasOwn(still.unwritten, key))
									.map((key) => [key, true]),
							),
							still.restored,
						);
						const moving = workflowDraftOf(drafts, project, from, slot);
						const held = workflowDraftOf(drafts, project, to, slot);
						const dropped = <T>(record: Record<string, T>) =>
							without(without(record, fromKey), toKey);
						const forget = () => {
							const state = get();
							set({
								history: dropped(state.history),
								unwritten: dropped(state.unwritten),
								cleanups: dropped(state.cleanups),
								fallbacks: dropped(state.fallbacks),
								undone: dropped(state.undone),
								revisions: dropped(state.revisions),
							});
						};
						if (from === to) {
							publish(drafts);
							return "none";
						}
						if (moving === undefined) {
							get().endHistory(project, from, slot);
							if (held === undefined || !replaces(held)) {
								publish(drafts);
								return "none";
							}
							const cleared = stored(
								withSlot(drafts, project, to, slot, undefined),
							);
							forget();
							publish(cleared);
							return "none";
						}
						if (held !== undefined && !replaces(held)) {
							publish(drafts);
							return "kept";
						}
						const baseVersionId =
							onto !== undefined && moving.baseVersionId === onto.from
								? onto.to
								: moving.baseVersionId;
						const moved = stored(
							withSlot(
								withSlot(drafts, project, from, slot, undefined),
								project,
								to,
								slot,
								{
									form: { ...moving.form, name: to },
									edits: moving.edits,
									...(baseVersionId !== undefined && { baseVersionId }),
								},
							),
						);
						forget();
						publish(moved);
						return "moved";
					});
				},
				endHistory: (project, name, slot) => {
					const key = historyKey(project, name, slot);
					const { history, undone, revisions } = get();
					set({
						history: without(history, key),
						undone: without(undone, key),
						revisions: without(revisions, key),
					});
				},
				dropProject: async (project) => {
					await get().flush();
					return underLock(() => {
						const dropped = stored(
							without(latestDrafts(get().drafts), project),
						);
						const { history, unwritten, undone, fallbacks } = get();
						set({
							history: withoutProject(history, project),
							unwritten: withoutProject(unwritten, project),
							fallbacks: withoutProject(fallbacks, project),
							undone: withoutProject(undone, project),
						});
						publish(dropped);
					});
				},
			};
		},
		{
			name: DRAFTS_KEY,
			// Read-only: each change writes once itself before it publishes, so no
			// second write can fail after the draft is stored.
			storage: createJSONStorage(() => ({
				getItem: (name) => localStorage.getItem(name),
				setItem: () => {},
				removeItem: () => {},
			})),
			version: DRAFTS_VERSION,
			migrate: (stored, version) => ({ drafts: storedDrafts(stored, version) }),
			partialize: ({ drafts }) => ({ drafts }),
			merge: (persisted, current) => {
				const fromStorage = storedDrafts(persisted);
				const { restored, ...still } = pending(
					fromStorage,
					current.unwritten,
					current.cleanups,
					current.fallbacks,
				);
				const drafts = withUnwritten(
					fromStorage,
					current.drafts,
					still.unwritten,
					restored,
				);
				return {
					...current,
					...still,
					drafts,
					history: kept(current.history, current.drafts, drafts),
					revisions: kept(current.revisions, current.drafts, drafts),
				};
			},
		},
	),
);

/**
 * Settles once this window's load has merged the captures earlier windows left, or once
 * it has waited `DRAFT_RECOVERY_WAIT_MS` for the lock: the next locked write merges them.
 */
export const workflowDraftsRecovered: Promise<void> = recovered
	? Promise.resolve()
	: (() => {
			const waited = new AbortController();
			const timer = setTimeout(() => waited.abort(), DRAFT_RECOVERY_WAIT_MS);
			return recoverUnderLock(waited.signal)
				.catch(() => undefined)
				.then(() => {
					clearTimeout(timer);
					recovered = true;
				});
		})();

// A null key is a clear.
if (typeof window !== "undefined") {
	window.addEventListener("storage", (event) => {
		if (event.key === DRAFTS_KEY || event.key === null)
			void underLock(() => useWorkflowDrafts.persist.rehydrate());
		else if (event.key.startsWith(RECOVERY_PREFIX) && event.newValue !== null)
			void recoverUnderLock();
	});
	window.addEventListener("pagehide", () =>
		useWorkflowDrafts.getState().writeNow(),
	);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden")
			void useWorkflowDrafts.getState().flush();
	});
}
