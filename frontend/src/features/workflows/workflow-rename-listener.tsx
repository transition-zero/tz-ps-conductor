import { hashKey, useQueryClient } from "@tanstack/react-query";
import {
	getListWorkflowRunsQueryKey,
	getListWorkflowsQueryKey,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect } from "react";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { movedRunKeys } from "@/features/workflows/utils";
import {
	namesFollowingInto,
	subscribeWorkflowRenamed,
} from "@/features/workflows/workflow-renames";
import { removePath } from "@/lib/query-client";

/**
 * Reads a project's workflows and runs again when another tab or window renames a stored
 * one, and forgets the old name's reads, whatever page this window shows.
 */
export function WorkflowRenameListener() {
	const queryClient = useQueryClient();
	useEffect(
		() =>
			subscribeWorkflowRenamed(({ project, from, isDraft }) => {
				if (isDraft) return;
				void queryClient.invalidateQueries({
					queryKey: getListWorkflowsQueryKey(project),
				});
				removePath(queryClient, getGetWorkflowQueryKey(project, from)[0]);
				// An editor still showing the old name's list, or the list of a name whose
				// chain of renames it follows through `from`, would read it empty, so each is
				// marked stale and left as it is.
				const left = [from, ...namesFollowingInto(project, from, false)].map(
					(name) => workflowRunsQueryOptions(project, name).queryKey,
				);
				for (const queryKey of left)
					void queryClient.invalidateQueries({
						queryKey,
						exact: true,
						refetchType: "none",
					});
				const spared = new Set(left.map(hashKey));
				void queryClient.invalidateQueries({
					queryKey: getListWorkflowRunsQueryKey(project),
					predicate: ({ queryHash }) => !spared.has(queryHash),
				});
				for (const queryKey of movedRunKeys(queryClient, project, from))
					void queryClient.invalidateQueries({ queryKey });
			}),
		[queryClient],
	);
	return null;
}
