import { queryOptions } from "@tanstack/react-query";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getListProjectsQueryKey,
	listProjects,
} from "@tz-ps-conductor/sdk/generated/projects/projects";

export const allProjectsQueryOptions = () =>
	queryOptions({
		queryKey: [getListProjectsQueryKey()[0], "all"],
		queryFn: async ({ signal }) => {
			const items: Project[] = [];
			for (;;) {
				const page = await listProjects(
					{ sort: "-last_updated_at", limit: 200, offset: items.length },
					{ signal },
				);
				items.push(...page.items);
				if (page.items.length === 0 || items.length >= page.total)
					return { items };
			}
		},
	});
