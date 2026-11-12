import { queryOptions } from "@tanstack/react-query";
import type { RunPage } from "@tz-ps-composer/sdk/generated/model";
import {
	getListRunsQueryKey,
	listRuns,
} from "@tz-ps-composer/sdk/generated/runs/runs";
import { isInFlight } from "@/features/runs/is-in-flight";
import { isClientError } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";

const RUN_POLL_MS = 5_000;

export const latestRunQueryOptions = (project: string, network: string) => {
	const params = { project, network, limit: 1 };
	return queryOptions({
		queryKey: getListRunsQueryKey(params),
		queryFn: async ({ client, queryKey, signal }) => {
			const was = client.getQueryData<RunPage>(queryKey)?.items[0];
			const page = await listRuns(params, { signal });
			if (isInFlight(was) && !isInFlight(page.items[0])) {
				void invalidatePath(client, "/projects");
			}
			return page;
		},
		refetchInterval: ({ state }) =>
			isInFlight(state.data?.items[0]) && !isClientError(state.error)
				? RUN_POLL_MS
				: false,
	});
};
