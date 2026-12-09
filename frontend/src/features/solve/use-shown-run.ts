import { useQuery } from "@tanstack/react-query";
import {
	liveOrLatest,
	recentRunsQueryOptions,
	runQueryOptions,
} from "@/features/runs/utils";

/**
 * The run the Solve page shows: the one `?run=` names, or else the live run or the
 * newest. `latest` is the run the page shows with no `?run=`. A `held` page draws no
 * named run, since it may not yet be known to be this network's.
 */
export function useShownRun(
	project: string,
	name: string,
	runId: string | undefined,
	held: boolean,
) {
	const recent = useQuery(recentRunsQueryOptions(project, name));
	const named = useQuery({
		...runQueryOptions(runId ?? ""),
		enabled: runId !== undefined && !held,
	});
	const latest = liveOrLatest(recent.data?.items);
	if (runId !== undefined)
		return {
			run: held ? undefined : named.data,
			read: named,
			latest,
			none: false,
			named: true,
		};
	return {
		run: latest,
		read: recent,
		latest,
		none: recent.data !== undefined && latest === undefined,
		named: false,
	};
}

export type ShownRun = ReturnType<typeof useShownRun>;
