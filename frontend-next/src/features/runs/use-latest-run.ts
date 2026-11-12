import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getListRunsQueryOptions } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useEffect, useRef } from "react";
import { isClientError } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { isInFlight } from "./is-in-flight";

const RUN_POLL_MS = 5_000;

export const latestRunQueryOptions = (project: string, network: string) =>
	getListRunsQueryOptions(
		{ project, network, limit: 1 },
		{
			query: {
				refetchInterval: ({ state }) =>
					isInFlight(state.data?.items[0]) && !isClientError(state.error)
						? RUN_POLL_MS
						: false,
			},
		},
	);

export function useLatestRun(project: string, network: string) {
	const queryClient = useQueryClient();
	const { data } = useQuery(latestRunQueryOptions(project, network));
	const run = data?.items[0];
	const watching = useRef(false);
	useEffect(() => {
		if (isInFlight(run)) {
			watching.current = true;
		} else if (watching.current) {
			watching.current = false;
			void invalidatePath(queryClient, "/projects");
		}
	}, [run, queryClient]);
	return run;
}
