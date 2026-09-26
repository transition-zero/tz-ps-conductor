import type { UseSuspenseQueryResult } from "@tanstack/react-query";
import type { ProjectPage } from "#/sdk/generated/model/projectPage";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";

const PAGE_SIZE = 200;

export const FIRST_PROJECTS_PAGE = { limit: PAGE_SIZE, offset: 0 };

// Pass to useSuspenseQueries with the first page to read every later page up to
// `total`. The API's maximum page size keeps that to one request per 200 projects.
export function laterProjectPages(first: ProjectPage) {
	const offsets: number[] = [];
	for (let offset = PAGE_SIZE; offset < first.total; offset += PAGE_SIZE) {
		offsets.push(offset);
	}
	return {
		queries: offsets.map((offset) =>
			getListProjectsSuspenseQueryOptions({ limit: PAGE_SIZE, offset }),
		),
		combine: (pages: UseSuspenseQueryResult<ProjectPage>[]) => [
			...first.items,
			...pages.flatMap((page) => page.data.items),
		],
	};
}
