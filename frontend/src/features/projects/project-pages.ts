import type {
	UseQueryResult,
	UseSuspenseQueryResult,
} from "@tanstack/react-query";
import type { ProjectPage } from "@tz-ps-conductor/sdk/generated/model/projectPage";
import {
	getListProjectsQueryOptions,
	getListProjectsSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/projects/projects";

// The API's maximum page size; step by this, not the echoed `limit`.
const PAGE_SIZE = 200;

export const FIRST_PROJECTS_PAGE = { limit: PAGE_SIZE, offset: 0 };

export function laterProjectPageParams(total: number) {
	const params: (typeof FIRST_PROJECTS_PAGE)[] = [];
	for (let offset = PAGE_SIZE; offset < total; offset += PAGE_SIZE) {
		params.push({ limit: PAGE_SIZE, offset });
	}
	return params;
}

export function laterProjectPages(first: ProjectPage) {
	return {
		queries: laterProjectPageParams(first.total).map((params) =>
			getListProjectsSuspenseQueryOptions(params),
		),
		combine: (pages: UseSuspenseQueryResult<ProjectPage>[]) => {
			const items = [
				...first.items,
				...pages.flatMap((page) => page.data.items),
			];
			return [...new Map(items.map((p) => [p.name, p])).values()];
		},
	};
}

export function allProjectNames(first: ProjectPage | undefined) {
	return {
		queries: laterProjectPageParams(first?.total ?? 0).map((params) =>
			getListProjectsQueryOptions(params),
		),
		combine: (pages: UseQueryResult<ProjectPage>[]) =>
			[first, ...pages.map((page) => page.data)].flatMap(
				(page) => page?.items.map((project) => project.name) ?? [],
			),
	};
}
