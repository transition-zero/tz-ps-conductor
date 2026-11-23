import { useQueryClient } from "@tanstack/react-query";
import { getListAllNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { invalidatePath } from "@/lib/query-client";

export function useRefreshLists() {
	const queryClient = useQueryClient();
	return () =>
		Promise.all(
			[
				getListProjectsQueryKey()[0],
				getListAllNetworksQueryKey()[0],
				getListRunsQueryKey()[0],
			].map((path) => invalidatePath(queryClient, path)),
		);
}
