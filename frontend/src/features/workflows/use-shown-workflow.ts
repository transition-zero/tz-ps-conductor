import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { workflowsAvailable } from "@/features/workflows/utils";

export type ShownWorkflow =
	| { form: WorkflowForm; stored?: StoredWorkflow }
	| { form: null; stored: StoredWorkflow };

/**
 * The form the editor's route opened: a draft's from the browser, which follows another
 * tab's write, or a stored workflow's as the route read it. A stored workflow the server
 * cannot read back has no form. Undefined while neither is held, and where the server
 * offers no workflows, since the route then reads none.
 */
export function useShownWorkflow(
	project: string,
	workflow: string,
	opens: "draft" | "stored",
): ShownWorkflow | undefined {
	const draft = useWorkflowDrafts((state) => {
		if (opens !== "draft") return undefined;
		const found = workflowDraftOf(state.drafts, project, workflow);
		return found?.baseVersionId === undefined ? found?.form : undefined;
	});
	const isAvailable = workflowsAvailable(
		useQuery(getGetCapabilitiesQueryOptions()).data,
	);
	const stored = useQuery({
		...getGetWorkflowQueryOptions(project, workflow),
		staleTime: "static",
		enabled: opens === "stored" && isAvailable,
	}).data;
	if (opens === "draft")
		return draft === undefined ? undefined : { form: draft };
	if (stored === undefined) return undefined;
	return stored.workflow === null
		? { form: null, stored }
		: { form: stored.workflow, stored };
}
