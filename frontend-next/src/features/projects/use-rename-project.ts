import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
	getGetProjectQueryKey,
	useUpdateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { removePath } from "@/lib/query-client";

// The old name answers 404 once the rename is written, so a page under it moves to the
// new name before anything refetches. Anywhere else the person stays.
export function useRenameProject() {
	const queryClient = useQueryClient();
	const router = useRouter();
	const navigate = useNavigate();
	const updateProject = useUpdateProject();
	const refresh = useRefreshLists();

	const follow = async (from: string, to: string) => {
		const page = "/projects/$project" as const;
		const oldPath = router.buildLocation({
			to: page,
			params: { project: from },
		}).pathname;
		const { pathname, searchStr, hash } = router.state.location;
		if (pathname !== oldPath && !pathname.startsWith(`${oldPath}/`)) return;
		const newPath = router.buildLocation({
			to: page,
			params: { project: to },
		}).pathname;
		await navigate({
			href: `${newPath}${pathname.slice(oldPath.length)}${searchStr}${hash && `#${hash}`}`,
			replace: true,
		});
	};

	return async (from: string, to: string) => {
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
		queryClient.setQueryData(getGetProjectQueryKey(renamed.name), renamed);
		await follow(from, renamed.name);
		removePath(queryClient, getGetProjectQueryKey(from)[0]);
		void refresh();
		return renamed;
	};
}
