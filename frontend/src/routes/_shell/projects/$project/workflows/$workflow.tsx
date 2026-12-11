import { createFileRoute, notFound } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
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
	beforeLoad: async ({
		context: { queryClient },
		params,
		search,
		cause,
	}): Promise<{ opens: "draft" | "stored" }> => {
		const { project, workflow } = params;
		if (!isWorkflowName(workflow)) throw notFound();
		const capabilities = await queryClient
			.query({ ...getGetCapabilitiesQueryOptions(), staleTime: "static" })
			.catch(() => undefined);
		if (capabilities?.workflow_runs.is_available === false)
			return { opens: "stored" };
		const draft = useWorkflowDrafts.getState().drafts[project]?.[workflow];
		const unversioned =
			draft !== undefined && draft.baseVersionId === undefined;
		if (search.draft && unversioned) return { opens: "draft" };
		try {
			await queryAgainIfCancelled(queryClient, {
				...getGetWorkflowQueryOptions(project, workflow),
				// Read again on entry: another tab or person may have deleted or renamed it.
				staleTime: cause === "enter" ? 0 : "static",
			});
			return { opens: "stored" };
		} catch (error) {
			if (!isApiNotFound(error)) throw error;
			if (unversioned) return { opens: "draft" };
			throw notFound();
		}
	},
	component: WorkflowEditorFrame,
	pendingComponent: WorkflowEditorSkeleton,
	errorComponent: WorkflowLoadFailed,
	notFoundComponent: WorkflowNotFound,
});
