import { useInfiniteQuery } from "@tanstack/react-query";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { listWorkflowRuns } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useMemo, useState } from "react";
import { WORKFLOW_RUNS_LISTED } from "@/features/workflows/constants";

/**
 * The workflow's runs older than the newest page, read a page at a time from the first
 * `showMore`. They are not polled: an older run has ended.
 */
export function useWorkflowOlderRuns(
	project: string,
	name: string,
	total: number | undefined,
): {
	runs: WorkflowRun[];
	hasMore: boolean;
	showMore: () => void;
	isLoading: boolean;
} {
	const [isShown, setIsShown] = useState(false);
	const query = useInfiniteQuery({
		queryKey: ["workflow-runs-older", project, name],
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
	});
	const { data, hasNextPage, fetchNextPage, isFetching } = query;
	const runs = useMemo(
		() => data?.pages.flatMap((page) => page.items) ?? [],
		[data],
	);
	return {
		runs,
		hasMore: isShown
			? hasNextPage
			: total !== undefined && total > WORKFLOW_RUNS_LISTED,
		showMore: () => {
			if (!isShown) setIsShown(true);
			else void fetchNextPage();
		},
		isLoading: isFetching,
	};
}
