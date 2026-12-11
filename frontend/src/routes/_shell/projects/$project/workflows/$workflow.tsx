import { createFileRoute, notFound } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	buildDraftKey,
	isWorkflowName,
	validateEditorSearch,
} from "@/features/workflows/utils";
import { WorkflowEditorFrame } from "@/features/workflows/workflow-editor-frame";
import { WorkflowEditorSkeleton } from "@/features/workflows/workflow-editor-skeleton";
import { WorkflowLoadFailed } from "@/features/workflows/workflow-load-failed";
import { WorkflowNotFound } from "@/features/workflows/workflow-not-found";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/workflows/$workflow",
)({
	validateSearch: validateEditorSearch,
	beforeLoad: async ({ context: { queryClient }, params }) => {
		const { project, workflow } = params;
		if (!isWorkflowName(workflow)) throw notFound();
		const capabilities = await queryClient
			.query({ ...getGetCapabilitiesQueryOptions(), staleTime: "static" })
			.catch(() => undefined);
		if (capabilities?.workflow_runs.is_available === false) return;
		const draft =
			useWorkflowDrafts.getState().drafts[buildDraftKey(project, workflow)];
		if (draft?.baseVersionId === undefined && draft !== undefined) return;
		try {
			await queryAgainIfCancelled(queryClient, {
				...getGetWorkflowQueryOptions(project, workflow),
				staleTime: "static",
			});
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();
			throw error;
		}
	},
	component: WorkflowEditorFrame,
	pendingComponent: WorkflowEditorSkeleton,
	errorComponent: WorkflowLoadFailed,
	notFoundComponent: WorkflowNotFound,
});
