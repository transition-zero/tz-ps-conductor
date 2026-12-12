import { t } from "@lingui/core/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { DRAFT_WRITE_PAUSE_MS } from "@/features/workflows/constants";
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
	discard: (project: string, name: string, slot: DraftSlot) => Promise<void>;
	moveProject: (from: string, to: string) => Promise<void>;
	dropProject: (project: string) => Promise<void>;
	// In memory only, by `historyKey`: the undo history ends with the tab.
	history: Record<string, DraftHistory>;
	// The slots this tab has changed since it last wrote them, by `historyKey`.
	unwritten: Record<string, true>;
	// A stored workflow's slot undone to no edits, kept in memory only so Redo can bring
	// it back, by `historyKey`.
	undone: Record<string, WorkflowDraft>;
	refused: boolean;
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
	flush: () => Promise<void>;
	// For a closing page, which may never be granted the lock: keeps the unwritten slots in
	// this window's recovery entry, which the next locked write merges into the drafts.
	writeNow: () => void;
}

export const historyKey = (project: string, name: string, slot: DraftSlot) =>
	JSON.stringify([project, name, slot]);

const readHistoryKey = (key: string) =>
	JSON.parse(key) as [string, string, DraftSlot];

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
}

const RECOVERY_PREFIX = `${DRAFTS_KEY}:recovery:`;

const recoveryKey = `${RECOVERY_PREFIX}${crypto.randomUUID()}`;

// Entries read since the last write, by key: removed once the drafts holding them are
// stored, and only if no window has rewritten them since.
const recovered = new Map<string, string>();

function recoveryEntries(): [string, string][] {
	const entries: [string, string][] = [];
	for (let index = 0; index < localStorage.length; index += 1) {
		const key = localStorage.key(index);
		const raw = key?.startsWith(RECOVERY_PREFIX)
			? localStorage.getItem(key)
			: null;
		if (key !== null && raw !== null) entries.push([key, raw]);
	}
	return entries;
}

function withRecovered(drafts: Drafts): Drafts {
	let merged = drafts;
	for (const [key, raw] of recoveryEntries()) {
		try {
			const { edits } = JSON.parse(raw) as { edits: RecoveredEdit[] };
			for (const { project, name, slot, draft } of edits)
				merged = withSlot(merged, project, name, slot, draft);
			recovered.set(key, raw);
		} catch {
			localStorage.removeItem(key);
		}
	}
	return merged;
}

// Another tab may have written since this one last heard, so each write starts from
// what is stored, with every closed window's recovery entry merged in; a missing key
// means every draft was cleared.
function latestDrafts(inMemory: Drafts): Drafts {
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
): Drafts {
	let merged = drafts;
	for (const key of Object.keys(unwritten)) {
		const [project, name, slot] = readHistoryKey(key);
		merged = withSlot(
			merged,
			project,
			name,
			slot,
			workflowDraftOf(inMemory, project, name, slot),
		);
	}
	return merged;
}

// A slot's undo history holds only while no other tab has rewritten the slot: its form,
// its count of edits or its version.
function keptHistory(
	history: Record<string, DraftHistory>,
	before: Drafts,
	after: Drafts,
): Record<string, DraftHistory> {
	const slotOf = (drafts: Drafts, key: string) =>
		JSON.stringify(workflowDraftOf(drafts, ...readHistoryKey(key)) ?? null);
	return Object.fromEntries(
		Object.entries(history).filter(
			([key]) => slotOf(before, key) === slotOf(after, key),
		),
	);
}

let pendingWrite: ReturnType<typeof setTimeout> | undefined;

// Stored before the state changes, so a write the browser refuses changes nothing here.
function stored(drafts: Drafts): Drafts {
	localStorage.setItem(
		DRAFTS_KEY,
		JSON.stringify({ state: { drafts }, version: DRAFTS_VERSION }),
	);
	for (const [key, raw] of recovered)
		if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
	recovered.clear();
	return drafts;
}

// Every tab reads, changes and writes the stored drafts under one lock, so no tab
// writes over a draft another stored while it was changing them.
async function underLock<T>(write: () => T | Promise<T>): Promise<T> {
	if (!("locks" in navigator)) return write();
	return navigator.locks.request(DRAFTS_KEY, async () => write());
}

export const useWorkflowDrafts = create<WorkflowDrafts>()(
	persist(
		(set, get) => {
			// Publishes drafts read from storage, keeping this tab's unwritten edits.
			const publish = (drafts: Drafts) => {
				const { drafts: inMemory, unwritten, history } = get();
				const next = withUnwritten(drafts, inMemory, unwritten);
				set({ drafts: next, history: keptHistory(history, inMemory, next) });
			};
			const scheduleWrite = () => {
				clearTimeout(pendingWrite);
				pendingWrite = setTimeout(
					() => void get().flush(),
					DRAFT_WRITE_PAUSE_MS,
				);
			};
			const write = () => {
				const { drafts: inMemory, unwritten } = get();
				if (Object.keys(unwritten).length === 0) return;
				const merged = withUnwritten(
					latestDrafts(inMemory),
					inMemory,
					unwritten,
				);
				try {
					stored(merged);
				} catch {
					if (!get().refused)
						toast.add({
							title: t`Could not keep your changes in this browser. They stay while this tab is open.`,
							type: "error",
						});
					set({ refused: true });
					return;
				}
				set({
					drafts: merged,
					unwritten: {},
					refused: false,
					history: keptHistory(get().history, inMemory, merged),
				});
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
				const { drafts, history, unwritten, undone } = get();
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
					undone: isUndone ? { ...undone, [key]: next } : without(undone, key),
				});
				scheduleWrite();
			};
			return {
				drafts: {},
				history: {},
				unwritten: {},
				undone: {},
				refused: false,
				edit: (project, name, slot, change, options = {}) => {
					const { coalesce, base } = options;
					step(
						project,
						name,
						slot,
						(draft, history) =>
							applyEdit(draft, history, change, coalesce, Date.now()),
						slot === "stored" && base !== undefined
							? { ...base, edits: 0 }
							: undefined,
					);
				},
				undo: (project, name, slot) => step(project, name, slot, applyUndo),
				redo: (project, name, slot) => step(project, name, slot, applyRedo),
				flush: async () => {
					clearTimeout(pendingWrite);
					if (Object.keys(get().unwritten).length === 0) return;
					await underLock(write);
				},
				writeNow: () => {
					clearTimeout(pendingWrite);
					const { drafts, unwritten } = get();
					const edits = Object.keys(unwritten).map((key) => {
						const [project, name, slot] = readHistoryKey(key);
						return {
							project,
							name,
							slot,
							draft: workflowDraftOf(drafts, project, name, slot),
						};
					});
					if (edits.length === 0) return;
					try {
						localStorage.setItem(recoveryKey, JSON.stringify({ edits }));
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
				discard: async (project, name, slot) => {
					await get().flush();
					return underLock(() => {
						const drafts = stored(
							withSlot(
								latestDrafts(get().drafts),
								project,
								name,
								slot,
								undefined,
							),
						);
						const key = historyKey(project, name, slot);
						const { history, unwritten, undone } = get();
						set({
							history: without(history, key),
							unwritten: without(unwritten, key),
							undone: without(undone, key),
						});
						publish(drafts);
					});
				},
				// A draft the new name already holds stays, and the old name keeps the one it displaced.
				moveProject: async (from, to) => {
					await get().flush();
					return underLock(() => {
						const drafts = latestDrafts(get().drafts);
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
						publish(
							stored({
								...without(drafts, from),
								[to]: { ...moving, ...target },
								...(Object.keys(kept).length > 0 && { [from]: kept }),
							}),
						);
					});
				},
				dropProject: async (project) => {
					await get().flush();
					return underLock(() => {
						publish(stored(without(latestDrafts(get().drafts), project)));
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
				const drafts = withUnwritten(
					storedDrafts(persisted),
					current.drafts,
					current.unwritten,
				);
				return {
					...current,
					drafts,
					history: keptHistory(current.history, current.drafts, drafts),
				};
			},
		},
	),
);

// Another tab's write lands here before this tab writes over it; a null key is a clear.
// A closing or hidden page writes its pending edits at once. A load merges the recovery
// entries earlier windows left.
if (typeof window !== "undefined") {
	window.addEventListener("storage", (event) => {
		if (event.key === DRAFTS_KEY || event.key === null)
			void underLock(() => useWorkflowDrafts.persist.rehydrate());
	});
	window.addEventListener("pagehide", () =>
		useWorkflowDrafts.getState().writeNow(),
	);
	void underLock(() => {
		if (recoveryEntries().length === 0) return;
		try {
			stored(latestDrafts(useWorkflowDrafts.getState().drafts));
		} catch {
			return;
		}
		return useWorkflowDrafts.persist.rehydrate();
	});
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden")
			void useWorkflowDrafts.getState().flush();
	});
}
