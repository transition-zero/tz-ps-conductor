import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface WorkflowDraft {
	form: WorkflowForm;
	baseVersionId?: string;
	edits: number;
}

interface WorkflowDrafts {
	drafts: Record<string, WorkflowDraft>;
	open: (key: string, form: WorkflowForm, baseVersionId?: string) => void;
	reset: (key: string, form: WorkflowForm, baseVersionId?: string) => void;
	discard: (key: string) => void;
}

const fresh = (form: WorkflowForm, baseVersionId?: string): WorkflowDraft => ({
	form,
	baseVersionId,
	edits: 0,
});

export const useWorkflowDrafts = create<WorkflowDrafts>()(
	persist(
		(set) => ({
			drafts: {},
			open: (key, form, baseVersionId) =>
				set((state) =>
					state.drafts[key] === undefined
						? { drafts: { ...state.drafts, [key]: fresh(form, baseVersionId) } }
						: state,
				),
			reset: (key, form, baseVersionId) =>
				set((state) => ({
					drafts: { ...state.drafts, [key]: fresh(form, baseVersionId) },
				})),
			discard: (key) =>
				set((state) => {
					const { [key]: _, ...rest } = state.drafts;
					return { drafts: rest };
				}),
		}),
		{
			name: "conductor.workflow-drafts",
			partialize: ({ drafts }) => ({ drafts }),
		},
	),
);
