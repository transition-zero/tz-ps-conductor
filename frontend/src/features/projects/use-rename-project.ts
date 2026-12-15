import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import {
	getGetProjectQueryKey,
	useUpdateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { holdProject } from "@/features/drafts/draft-lock";
import { moveProjectDraftsOnRename } from "@/features/drafts/move-on-rename";
import { track } from "@/features/product-tips/track";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useFollowRename } from "@/lib/follow-rename";
import { removePath } from "@/lib/query-client";
import { toast } from "@/ui/toast";

export function useRenameProject() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const followRename = useFollowRename();
	const updateProject = useUpdateProject();
	const refresh = useRefreshLists();

	// Resolves why the project was not renamed, as when another tab has one of its
	// networks open, or undefined once it is; throws the server's refusal.
	return async (
		from: string,
		to: string,
		onFollow?: (name: string) => void,
	): Promise<string | undefined> => {
		const held = await holdProject(from, async (locked) => {
			let saved: Awaited<ReturnType<typeof updateProject.mutateAsync>>;
			try {
				saved = await updateProject.mutateAsync({
					project: from,
					data: { name: to },
				});
			} catch (error) {
				void refresh();
				throw error;
			}
			track("project_renamed");
			queryClient.setQueryData(getGetProjectQueryKey(saved.name), saved);
			await moveProjectDraftsOnRename(from, saved.name, locked);
			await useWorkflowDrafts
				.getState()
				.moveProject(from, saved.name)
				.catch(() =>
					toast.add({
						title: t`Could not move this project's unsaved workflows in this browser.`,
						type: "error",
					}),
				);
			return saved;
		});
		if (!held.ran) return held.why;
		const renamed = held.value;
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
		return undefined;
	};
}
