import { useInfiniteQuery } from "@tanstack/react-query";
import {
	getListProjectsQueryKey,
	listProjects,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { useEffect, useMemo } from "react";

// The API's maximum page size.
const PAGE_SIZE = 200;

/** Every project, latest `last_updated_at` first. `isSuccess` holds once the last page is in. */
export function useAllProjects() {
	const params = { sort: "-last_updated_at", limit: PAGE_SIZE } as const;
	const query = useInfiniteQuery({
		queryKey: [...getListProjectsQueryKey(params), "pages"],
		queryFn: ({ pageParam, signal }) =>
			listProjects({ ...params, offset: pageParam }, { signal }),
		initialPageParam: 0,
		getNextPageParam: (last) =>
			last.offset + last.items.length < last.total
				? last.offset + last.items.length
				: undefined,
	});
	const {
		hasNextPage,
		isFetchingNextPage,
		isFetchNextPageError,
		fetchNextPage,
	} = query;
	useEffect(() => {
		if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
			void fetchNextPage();
	}, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

	const items = useMemo(
		() => query.data?.pages.flatMap((page) => page.items),
		[query.data],
	);

	return {
		items,
		isPending: query.isPending,
		isSuccess: query.isSuccess && !hasNextPage,
		error: query.error,
	};
}
