import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import {
	useWorkflowDrafts,
	workflowDraftOf,
	workflowDraftsRecovered,
} from "@/features/workflows/use-workflow-drafts";
import {
	isWorkflowName,
	markShown,
	readsAgain,
	storedWorkflowQueryOptions,
	validateEditorSearch,
	workflowsAvailable,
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
		await workflowDraftsRecovered;
		const capabilitiesQuery = {
			...getGetCapabilitiesQueryOptions(),
			staleTime: "static" as const,
		};
		const unversioned =
			workflowDraftOf(
				useWorkflowDrafts.getState().drafts,
				project,
				workflow,
				"draft",
			) !== undefined;
		const showing = { project, workflow, draft: search.draft === true, cause };
		if (
			search.draft &&
			unversioned &&
			workflowsAvailable(queryClient.getQueryData(capabilitiesQuery.queryKey))
		) {
			void queryClient.prefetchQuery(capabilitiesQuery);
			markShown(showing);
			return { opens: "draft" };
		}
		// A draft's address left on the stored workflow would have the editor taken for the
		// draft's, so it opens at the stored workflow's own.
		const opensStored = () => {
			if (search.draft)
				throw redirect({
					to: "/projects/$project/workflows/$workflow",
					params,
					search: { ...search, draft: undefined },
					replace: true,
				});
			return { opens: "stored" as const };
		};
		const capabilities = await queryClient
			.query(capabilitiesQuery)
			.catch(() => undefined);
		if (!workflowsAvailable(capabilities)) return opensStored();
		try {
			await queryAgainIfCancelled(queryClient, {
				...storedWorkflowQueryOptions(project, workflow),
				staleTime: readsAgain(showing) ? 0 : "static",
			});
			markShown({ ...showing, draft: false });
		} catch (error) {
			markShown(showing, false);
			if (!isApiNotFound(error)) throw error;
			// The draft's own URL, so no later match reads the stored workflow's cache.
			if (unversioned)
				throw redirect({
					to: "/projects/$project/workflows/$workflow",
					params,
					search: { ...search, draft: true },
					replace: true,
				});
			throw notFound();
		}
		return opensStored();
	},
	component: WorkflowEditorFrame,
	pendingComponent: WorkflowEditorSkeleton,
	errorComponent: WorkflowLoadFailed,
	notFoundComponent: WorkflowNotFound,
});
