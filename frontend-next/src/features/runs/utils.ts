import type { QueryClient } from "@tanstack/react-query";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import { getListAllNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-composer/sdk/generated/projects/projects";
import { invalidatePath } from "@/lib/query-client";

export const isUnfinished = (
	run: Run,
): run is Run & { status: "queued" | "running" } =>
	run.status === "queued" || run.status === "running";

export const refreshAfterRun = (queryClient: QueryClient) =>
	Promise.all(
		[getListProjectsQueryKey()[0], getListAllNetworksQueryKey()[0]].map(
			(path) => invalidatePath(queryClient, path),
		),
	);
