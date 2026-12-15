import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { listWorkflowRuns } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useEffect, useMemo, useRef, useState } from "react";
import { WORKFLOW_RUNS_LISTED } from "@/features/workflows/constants";

export const olderRunsQueryKey = (project: string, name: string) =>
	["workflow-runs-older", project, name] as const;

/**
 * The workflow's runs older than the newest page, read a page at a time from the first
 * `showMore`. They are not polled: an older run has ended. They are read again when the
 * newest run changes, since each page is by offset. They are forgotten when the list
 * unmounts, so it opens again collapsed rather than at offsets read before a newer run.
 */
export function useWorkflowOlderRuns(
	project: string,
	name: string,
	total: number | undefined,
	newestId: string | undefined,
): {
	runs: WorkflowRun[];
	hasMore: boolean;
	showMore: () => void;
	isLoading: boolean;
} {
	const [isShown, setIsShown] = useState(false);
	const queryClient = useQueryClient();
	const queryKey = useMemo(
		() => olderRunsQueryKey(project, name),
		[project, name],
	);
	const query = useInfiniteQuery({
		queryKey,
		queryFn: ({ pageParam, signal }) =>
			listWorkflowRuns(
				project,
				{ workflow: name, limit: WORKFLOW_RUNS_LISTED, offset: pageParam },
				{ signal },
			),
		initialPageParam: WORKFLOW_RUNS_LISTED,
		getNextPageParam: (last) => {
			const next = last.offset + last.items.length;
			return last.items.length > 0 && next < last.total ? next : undefined;
		},
		enabled: isShown,
		gcTime: 0,
	});
	const {
		data,
		hasNextPage,
		fetchNextPage,
		isFetching,
		isError,
		isFetchNextPageError,
		refetch,
	} = query;
	const readFor = useRef(newestId);
	useEffect(() => {
		if (readFor.current === newestId) return;
		readFor.current = newestId;
		// A refetch joins a first page in flight, which was read at the old offsets.
		if (isShown)
			void queryClient
				.cancelQueries({ queryKey, exact: true })
				.then(() => refetch());
	}, [isShown, newestId, refetch, queryClient, queryKey]);
	const runs = useMemo(
		() => data?.pages.flatMap((page) => page.items) ?? [],
		[data],
	);
	return {
		runs,
		hasMore: isShown
			? hasNextPage || isError
			: total !== undefined && total > WORKFLOW_RUNS_LISTED,
		showMore: () => {
			if (!isShown) setIsShown(true);
			else if (data === undefined || (isError && !isFetchNextPageError))
				void refetch();
			else void fetchNextPage();
		},
		isLoading: isFetching,
	};
}
