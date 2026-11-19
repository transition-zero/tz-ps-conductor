import { queryOptions } from "@tanstack/react-query";
import { ListProjectsSort } from "@tz-ps-conductor/sdk/generated/model/listProjectsSort";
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

export type ProjectsSearch = {
	search?: string;
	sort?: ListProjectsSort;
	page?: number;
};

export function validateProjectsSearch(
	search: Record<string, unknown>,
): ProjectsSearch {
	const { search: text, sort, page } = search;
	return {
		search:
			typeof text === "string" ||
			typeof text === "number" ||
			typeof text === "boolean" ||
			text === null
				? String(text).trim() || undefined
				: undefined,
		sort: Object.values(ListProjectsSort).find((value) => value === sort),
		page:
			typeof page === "number" && Number.isInteger(page) && page > 1
				? page
				: undefined,
	};
}
