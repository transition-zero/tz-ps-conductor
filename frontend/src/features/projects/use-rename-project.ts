import { useQueryClient } from "@tanstack/react-query";
import {
	getGetProjectQueryKey,
	useUpdateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { moveProjectDraftsOnRename } from "@/features/drafts/move-on-rename";
import { track } from "@/features/product-tips/track";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { useFollowRename } from "@/lib/follow-rename";
import { removePath } from "@/lib/query-client";

export function useRenameProject() {
	const queryClient = useQueryClient();
	const followRename = useFollowRename();
	const updateProject = useUpdateProject();
	const refresh = useRefreshLists();

	return async (
		from: string,
		to: string,
		onFollow?: (name: string) => void,
	) => {
		let renamed: Awaited<ReturnType<typeof updateProject.mutateAsync>>;
		try {
			renamed = await updateProject.mutateAsync({
				project: from,
				data: { name: to },
			});
		} catch (error) {
			void refresh();
			throw error;
		}
		track("project_renamed");
		queryClient.setQueryData(getGetProjectQueryKey(renamed.name), renamed);
		await moveProjectDraftsOnRename(from, renamed.name);
		const page = "/projects/$project" as const;
		await followRename(
			{ to: page, params: { project: from } },
			{ to: page, params: { project: renamed.name } },
			() => onFollow?.(renamed.name),
		);
		removePath(queryClient, getGetProjectQueryKey(from)[0]);
		queryClient.removeQueries({
			queryKey: getListRunsQueryKey({ project: from }),
		});
		void refresh();
		return renamed;
	};
}
