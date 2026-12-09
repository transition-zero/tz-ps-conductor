import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

const HISTORY = 100;
const COALESCE_MS = 1500;

export interface WorkflowDraft {
	form: WorkflowForm;
	// The version the draft was built on, which Save sends as its If-Match. A workflow
	// never saved has none.
	baseVersionId: string | undefined;
	edits: number;
	past: WorkflowForm[];
	future: WorkflowForm[];
	// The last edit's coalescing key and time, so typing in one field is one undo step.
	last?: { coalesce: string; at: number };
}

interface DraftState {
	drafts: Record<string, WorkflowDraft>;
	open: (
		key: string,
		form: WorkflowForm,
		baseVersionId: string | undefined,
	) => void;
	reset: (
		key: string,
		form: WorkflowForm,
		baseVersionId: string | undefined,
	) => void;
	rebase: (key: string, baseVersionId: string) => void;
	/** The draft became this saved version: its undo history stays, counted from here. */
	markSaved: (key: string, form: WorkflowForm, baseVersionId: string) => void;
	edit: (
		key: string,
		change: (form: WorkflowForm) => WorkflowForm,
		coalesce?: string,
	) => void;
	undo: (key: string) => void;
	redo: (key: string) => void;
	discard: (key: string) => void;
}

export function buildDraftKey(project: string, name: string): string {
	return `${project}/${name}`;
}

const fresh = (
	form: WorkflowForm,
	baseVersionId: string | undefined,
): WorkflowDraft => ({
	form,
	baseVersionId,
	edits: 0,
	past: [],
	future: [],
});

// Undo history lasts until the page closes; the draft itself outlives a reload.
export const useWorkflowDraft = create<DraftState>()(
	persist(
		(set) => {
			const change = (
				key: string,
				update: (draft: WorkflowDraft) => WorkflowDraft | undefined,
			) =>
				set((state) => {
					const held = state.drafts[key];
					const next = held && update(held);
					return next === undefined
						? state
						: { drafts: { ...state.drafts, [key]: next } };
				});
			return {
				drafts: {},
				open: (key, form, baseVersionId) =>
					set((state) =>
						state.drafts[key] === undefined
							? {
									drafts: {
										...state.drafts,
										[key]: fresh(form, baseVersionId),
									},
								}
							: state,
					),
				reset: (key, form, baseVersionId) =>
					set((state) => ({
						drafts: { ...state.drafts, [key]: fresh(form, baseVersionId) },
					})),
				rebase: (key, baseVersionId) =>
					change(key, (draft) => ({ ...draft, baseVersionId })),
				markSaved: (key, form, baseVersionId) =>
					change(key, (draft) => ({
						...draft,
						form,
						baseVersionId,
						edits: 0,
						last: undefined,
					})),
				edit: (key, update, coalesce) =>
					change(key, (draft) => {
						const form = update(draft.form);
						if (
							form === draft.form ||
							JSON.stringify(form) === JSON.stringify(draft.form)
						)
							return undefined;
						const now = Date.now();
						if (
							coalesce !== undefined &&
							draft.last?.coalesce === coalesce &&
							now - draft.last.at < COALESCE_MS
						)
							return {
								...draft,
								form,
								future: [],
								last: { coalesce, at: now },
							};
						return {
							...draft,
							last: coalesce === undefined ? undefined : { coalesce, at: now },
							form,
							edits: draft.edits + 1,
							past: [...draft.past, draft.form].slice(-HISTORY),
							future: [],
						};
					}),
				undo: (key) =>
					change(key, (draft) => {
						const previous = draft.past.at(-1);
						if (previous === undefined) return undefined;
						return {
							...draft,
							form: previous,
							// Below zero is an undo past the last save.
							edits: draft.edits - 1,
							past: draft.past.slice(0, -1),
							future: [draft.form, ...draft.future],
						};
					}),
				redo: (key) =>
					change(key, (draft) => {
						const [next, ...rest] = draft.future;
						if (next === undefined) return undefined;
						return {
							...draft,
							form: next,
							edits: draft.edits + 1,
							past: [...draft.past, draft.form],
							future: rest,
						};
					}),
				discard: (key) =>
					set((state) => {
						const { [key]: _, ...rest } = state.drafts;
						return { drafts: rest };
					}),
			};
		},
		{
			name: "conductor.workflow-drafts",
			storage: createJSONStorage(() => localStorage),
			partialize: (state) => ({
				drafts: Object.fromEntries(
					Object.entries(state.drafts).map(([key, draft]) => [
						key,
						{ ...draft, past: [], future: [], last: undefined },
					]),
				),
			}),
		},
	),
);
