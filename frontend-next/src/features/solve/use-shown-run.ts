import { useQuery } from "@tanstack/react-query";
import { liveOrLatest, recentRunsQueryOptions } from "@/features/runs/utils";
import { runQueryOptions } from "@/features/solve/utils";

/**
 * The run the Solve page shows: the one `?run=` names, or else the live run or the
 * newest. `latest` is the run the page shows with no `?run=`.
 */
export function useShownRun(project: string, name: string, runId?: string) {
	const recent = useQuery(recentRunsQueryOptions(project, name));
	const named = useQuery({
		...runQueryOptions(runId ?? ""),
		enabled: runId !== undefined,
	});
	const latest = liveOrLatest(recent.data?.items);
	if (runId !== undefined)
		return { run: named.data, read: named, latest, none: false, named: true };
	return {
		run: latest,
		read: recent,
		latest,
		none: recent.data !== undefined && latest === undefined,
		named: false,
	};
}

export type ShownRun = ReturnType<typeof useShownRun>;
