import { useQueryClient } from "@tanstack/react-query";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect } from "react";
import { subscribeWorkflowRenamed } from "@/features/workflows/workflow-renames";
import { removePath } from "@/lib/query-client";

/**
 * Reads a project's workflows again when another tab or window renames a stored one,
 * and forgets the old name's reads, whatever page this window shows.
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
			}),
		[queryClient],
	);
	return null;
}
