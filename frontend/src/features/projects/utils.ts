import { queryOptions } from "@tanstack/react-query";
import { ListProjectsSort } from "@tz-ps-conductor/sdk/generated/model/listProjectsSort";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getListProjectsQueryKey,
	listProjects,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { NETWORKS_SORTS } from "@/features/networks/constants";
import { PROJECTS_PAGE_SIZE } from "@/features/projects/constants";
import { WORKFLOWS_SORTS } from "@/features/workflows/constants";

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

export const searchText = (text: unknown) =>
	typeof text === "string" ? text.trim() || undefined : undefined;

export const pageNumber = (page: unknown, pageSize: number) =>
	typeof page === "number" &&
	Number.isInteger(page) &&
	page > 1 &&
	Number.isSafeInteger((page - 1) * pageSize)
		? page
		: undefined;

export function validateProjectsSearch(
	search: Record<string, unknown>,
): ProjectsSearch {
	const { search: text, sort, page } = search;
	return {
		search: searchText(text),
		sort: Object.values(ListProjectsSort).find((value) => value === sort),
		page: pageNumber(page, PROJECTS_PAGE_SIZE),
	};
}

export type ProjectSearch = {
	search?: string;
	sort?: string;
	wsearch?: string;
	wsort?: string;
};

export function validateProjectSearch(
	search: Record<string, unknown>,
): ProjectSearch {
	const { search: text, sort, wsearch, wsort } = search;
	return {
		search: searchText(text),
		sort: NETWORKS_SORTS.find((value) => value === sort),
		wsearch: searchText(wsearch),
		wsort: WORKFLOWS_SORTS.find((value) => value === wsort),
	};
}
