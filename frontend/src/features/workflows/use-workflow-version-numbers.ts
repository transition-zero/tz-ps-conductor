import { useQuery } from "@tanstack/react-query";
import { getListWorkflowVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useMemo } from "react";

/** Each stored version's number by its id; undefined while the versions are unread. */
export function useWorkflowVersionNumbers(
	project: string,
	name: string,
	enabled: boolean,
): ReadonlyMap<string, number> | undefined {
	const items = useQuery({
		...getListWorkflowVersionsQueryOptions(project, name),
		enabled,
	}).data?.items;
	return useMemo(
		() =>
			items === undefined
				? undefined
				: new Map(items.map((each) => [each.version_id, each.version_number])),
		[items],
	);
}
