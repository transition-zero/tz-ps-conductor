import { useQueryClient } from "@tanstack/react-query";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useCallback } from "react";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";

/**
 * What a write refused as stale does: reads the workflow again, and records the newer
 * version against the one the edits were on, which raises the newer-version banner.
 * Resolves false when the read fails.
 */
export function useRaiseNewerVersion(
	project: string,
	name: string,
): (baseVersionId: string | undefined) => Promise<boolean> {
	const queryClient = useQueryClient();
	return useCallback(
		async (baseVersionId) => {
			try {
				// A read under way may have started before the write that made this one stale.
				await queryClient.cancelQueries({
					queryKey: getGetWorkflowQueryKey(project, name),
					exact: true,
				});
				const fetched = await queryClient.fetchQuery({
					...storedWorkflowQueryOptions(project, name),
					staleTime: 0,
				});
				// The cache keeps a newer version written while this was read over its answer.
				const read =
					queryClient.getQueryData<StoredWorkflow>(
						getGetWorkflowQueryKey(project, name),
					) ?? fetched;
				if (baseVersionId !== undefined)
					useWorkflowSaved
						.getState()
						.setNewer(project, name, baseVersionId, read.version.version_id);
				return true;
			} catch {
				return false;
			}
		},
		[queryClient, project, name],
	);
}
