import { useQuery } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { frameworkMethodsQueryOptions } from "@/features/runs/utils";

export function useRunMethod(
	run: Run | undefined,
	project: string,
	name: string,
) {
	const framework = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.framework;
	return useQuery({
		...frameworkMethodsQueryOptions(framework ?? ""),
		enabled: framework !== undefined && run !== undefined,
	}).data?.items.find((each) => each.name === run?.method);
}
