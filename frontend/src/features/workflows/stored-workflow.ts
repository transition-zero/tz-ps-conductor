import type { QueryClient } from "@tanstack/react-query";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	getGetWorkflowQueryOptions,
	getListStoredWorkflowsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import type { WorkflowDraft } from "./workflow-draft-store";

export function storedWorkflowQueryOptions(project: string, name: string) {
	return getGetWorkflowQueryOptions(project, name);
}

export function storedWorkflowListQueryOptions(project: string) {
	return getListStoredWorkflowsQueryOptions(project);
}

export async function loadStoredWorkflow(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	await queryClient.ensureQueryData(storedWorkflowQueryOptions(project, name));
}

/** The draft a modeller starts from when they open a stored workflow: the form the code
 * reads back into, on the version they opened. A version whose code no longer reads back
 * answers no form, and the editor shows the code alone. */
export function buildStoredDraft(
	stored: StoredWorkflow,
	form: WorkflowForm,
): WorkflowDraft {
	return {
		workflow: form,
		layout: {},
		baseVersionId: stored.version.version_id,
	};
}
