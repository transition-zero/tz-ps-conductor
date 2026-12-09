import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import { createContext, useContext } from "react";
import type { ColumnItem } from "@/features/workflows/layout";
import type { RunRequest } from "@/features/workflows/use-editor-store";
import type { ShownRun } from "@/features/workflows/use-shown-run";
import type { WorkflowCheckState } from "@/features/workflows/use-workflow-check";

export interface EditorValue {
	project: string;
	name: string;
	draftKey: string;
	stored: StoredWorkflow | undefined;
	form: WorkflowForm;
	isDirty: boolean;
	// An earlier version shown in place of the draft: nothing edits, saves or runs it.
	isReadOnly: boolean;
	steps: WorkflowStepDescription[];
	column: ColumnItem[];
	check: WorkflowCheckState;
	shown: ShownRun;
	/** The project's networks, each with the framework a network variable of it names. */
	networks: { name: string; framework: string }[];
	edit: (
		change: (form: WorkflowForm) => WorkflowForm,
		coalesce?: string,
	) => void;
	startRun: (
		request: RunRequest & { values?: Record<string, unknown> },
	) => void;
	cancelRun: () => void;
	isStarting: boolean;
}

export const EditorContext = createContext<EditorValue | null>(null);

/** Whether the editor shows an earlier version read only; false outside the editor. */
export function useIsReadOnly(): boolean {
	return useContext(EditorContext)?.isReadOnly ?? false;
}

/** The editor's draft, catalogue, check and shown run, for any part of the editor. */
export function useEditor(): EditorValue {
	const held = useContext(EditorContext);
	if (held === null)
		throw new Error("useEditor is used outside the workflow editor.");
	return held;
}
