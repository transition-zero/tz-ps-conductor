import { queryOptions } from "@tanstack/react-query";
import type { Run, RunPage } from "@tz-ps-composer/sdk/generated/model";
import { getListProjectsQueryKey } from "@tz-ps-composer/sdk/generated/projects/projects";
import {
	getListRunsQueryKey,
	listRuns,
} from "@tz-ps-composer/sdk/generated/runs/runs";
import { isClientError } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";

const RUN_POLL_MS = 5_000;

export function isInFlight(run: Run | undefined): run is Run {
	return run?.status === "queued" || run?.status === "running";
}

export const latestRunQueryOptions = (project: string, network: string) => {
	const params = { project, network, limit: 1 };
	return queryOptions({
		queryKey: getListRunsQueryKey(params),
		queryFn: async ({ client, queryKey, signal }) => {
			const was = client.getQueryData<RunPage>(queryKey)?.items[0];
			const page = await listRuns(params, { signal });
			if (isInFlight(was) && !isInFlight(page.items[0])) {
				void invalidatePath(client, getListProjectsQueryKey()[0]);
			}
			return page;
		},
		refetchInterval: ({ state }) =>
			isInFlight(state.data?.items[0]) && !isClientError(state.error)
				? RUN_POLL_MS
				: false,
	});
};
