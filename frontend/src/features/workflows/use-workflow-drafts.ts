import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface WorkflowDraft {
	form: WorkflowForm;
	baseVersionId?: string;
	edits: number;
}

type ProjectDrafts = Record<string, WorkflowDraft>;

interface WorkflowDrafts {
	drafts: Record<string, ProjectDrafts>;
	// False, and nothing written, when the project already has a draft of that name.
	create: (project: string, name: string, form: WorkflowForm) => boolean;
	discard: (project: string, name: string) => void;
	moveProject: (from: string, to: string) => void;
}

const DRAFTS_KEY = "conductor:workflow-drafts";

export const useWorkflowDrafts = create<WorkflowDrafts>()(
	persist(
		(set, get) => ({
			drafts: {},
			create: (project, name, form) => {
				if (get().drafts[project]?.[name] !== undefined) return false;
				set(({ drafts }) => ({
					drafts: {
						...drafts,
						[project]: { ...drafts[project], [name]: { form, edits: 0 } },
					},
				}));
				return true;
			},
			discard: (project, name) =>
				set(({ drafts }) => {
					const { [name]: _, ...rest } = drafts[project] ?? {};
					const { [project]: __, ...others } = drafts;
					return {
						drafts:
							Object.keys(rest).length === 0
								? others
								: { ...others, [project]: rest },
					};
				}),
			// A draft the new name already holds stays, and the old name keeps the one it displaced.
			moveProject: (from, to) =>
				set(({ drafts }) => {
					const moving = drafts[from];
					if (moving === undefined || from === to) return {};
					const target = drafts[to] ?? {};
					const kept = Object.fromEntries(
						Object.entries(moving).filter(([name]) => name in target),
					);
					const { [from]: _, ...others } = drafts;
					return {
						drafts: {
							...others,
							[to]: { ...moving, ...target },
							...(Object.keys(kept).length > 0 && { [from]: kept }),
						},
					};
				}),
		}),
		{
			name: DRAFTS_KEY,
			partialize: ({ drafts }) => ({ drafts }),
		},
	),
);

// Another tab's write lands here before this tab writes over it; a null key is a clear.
if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key === DRAFTS_KEY || event.key === null)
			void useWorkflowDrafts.persist.rehydrate();
	});
