import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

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
}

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

// Another tab may have written since this one last heard, so each write starts from
// what is stored; a missing key means every draft was cleared.
function latestDrafts(inMemory: Drafts): Drafts {
	try {
		const raw = localStorage.getItem(DRAFTS_KEY);
		if (raw === null) return {};
		const { state, version } = JSON.parse(raw);
		return storedDrafts(state, version);
	} catch {
		return inMemory;
	}
}

// Stored before the state changes, so a write the browser refuses changes nothing here.
function stored(drafts: Drafts): Drafts {
	localStorage.setItem(
		DRAFTS_KEY,
		JSON.stringify({ state: { drafts }, version: DRAFTS_VERSION }),
	);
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
		(set, get) => ({
			drafts: {},
			create: (project, name, form, wanted) =>
				underLock(async () => {
					if (wanted !== undefined && !(await wanted())) return false;
					const drafts = latestDrafts(get().drafts);
					if (workflowDraftOf(drafts, project, name, "draft") !== undefined) {
						set({ drafts });
						return false;
					}
					set({
						drafts: stored({
							...drafts,
							[project]: {
								...projectDraftsOf(drafts, project),
								[name]: {
									...workflowSlotsOf(drafts, project, name),
									draft: { form, edits: 0 },
								},
							},
						}),
					});
					return true;
				}),
			discard: (project, name, slot) =>
				underLock(() => {
					const drafts = latestDrafts(get().drafts);
					const projectDrafts = projectDraftsOf(drafts, project);
					const kept = without(
						workflowSlotsOf(drafts, project, name) ?? {},
						slot,
					);
					const rest =
						Object.keys(kept).length === 0
							? without(projectDrafts, name)
							: { ...projectDrafts, [name]: kept };
					const others = without(drafts, project);
					set({
						drafts: stored(
							Object.keys(rest).length === 0
								? others
								: { ...others, [project]: rest },
						),
					});
				}),
			// A draft the new name already holds stays, and the old name keeps the one it displaced.
			moveProject: (from, to) =>
				underLock(() => {
					const drafts = latestDrafts(get().drafts);
					const moving = projectDraftsOf(drafts, from);
					if (moving === NO_DRAFTS || from === to) {
						set({ drafts });
						return;
					}
					const target = projectDraftsOf(drafts, to);
					const kept = Object.fromEntries(
						Object.entries(moving).filter(([name]) =>
							Object.hasOwn(target, name),
						),
					);
					set({
						drafts: stored({
							...without(drafts, from),
							[to]: { ...moving, ...target },
							...(Object.keys(kept).length > 0 && { [from]: kept }),
						}),
					});
				}),
			dropProject: (project) =>
				underLock(() => {
					set({
						drafts: stored(without(latestDrafts(get().drafts), project)),
					});
				}),
		}),
		{
			name: DRAFTS_KEY,
			// Read-only: each change writes once itself, under the lock, before it
			// publishes, so no second write can fail after the draft is stored.
			storage: createJSONStorage(() => ({
				getItem: (name) => localStorage.getItem(name),
				setItem: () => {},
				removeItem: () => {},
			})),
			version: DRAFTS_VERSION,
			migrate: (stored, version) => ({ drafts: storedDrafts(stored, version) }),
			partialize: ({ drafts }) => ({ drafts }),
			merge: (stored, current) => ({
				...current,
				drafts: storedDrafts(stored),
			}),
		},
	),
);

// Another tab's write lands here before this tab writes over it; a null key is a clear.
if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key === DRAFTS_KEY || event.key === null)
			void underLock(() => useWorkflowDrafts.persist.rehydrate());
	});
