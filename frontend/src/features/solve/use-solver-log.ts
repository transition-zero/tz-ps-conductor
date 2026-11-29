import {
	type InfiniteData,
	useInfiniteQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type { RunLogPage } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetRunLogInfiniteQueryKey,
	getGetRunLogInfiniteQueryOptions,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect } from "react";
import { attemptKey } from "@/features/solve/utils";
import { isClientError } from "@/lib/errors";

const LOG_LINES = 2_000;
// One line more than is shown, so a log that fits is told from one that was cut.
const LOG_READ = { limit: LOG_LINES + 1 };
const LOG_POLL_MS = 2_000;
// An empty poll's page is dropped once it lands, after this cap is applied, so the
// cap leaves room for it: the LOG_LINES pages before it each hold a line.
const LOG_MAX_PAGES = LOG_LINES + 1;

// When the attempt changes between pages, or restarts, the lines read before are gone.
function latestAttempt(pages: readonly RunLogPage[]) {
	const attempt =
		pages.filter((page) => page.attempt !== null).at(-1)?.attempt ?? null;
	const current = attemptKey(attempt);
	const lines = pages
		.filter((page) => attemptKey(page.attempt) === current)
		.flatMap((page) => page.lines);
	const seen = new Set(
		pages.flatMap((page) =>
			page.attempt === null
				? []
				: [`${page.attempt.job_id}/${page.attempt.attempt}`],
		),
	);
	return { attempt, lines, attempts: seen.size };
}

const addsNothing = (pages: readonly RunLogPage[]) => {
	const last = pages.at(-1);
	const before = pages.at(-2);
	return (
		last !== undefined &&
		before !== undefined &&
		last.lines.length === 0 &&
		!last.complete &&
		attemptKey(last.attempt) === attemptKey(before.attempt)
	);
};

export function useSolverLog(id: string) {
	const queryClient = useQueryClient();
	const query = useInfiniteQuery(
		getGetRunLogInfiniteQueryOptions(id, LOG_READ, {
			query: {
				initialPageParam: undefined,
				getNextPageParam: (last) => last.next_after ?? undefined,
				maxPages: LOG_MAX_PAGES,
				// Polling is by hand; a refetch would read every page again.
				staleTime: Number.POSITIVE_INFINITY,
			},
		}),
	);
	const { data, error, hasNextPage, fetchNextPage, refetch } = query;
	const pages = data?.pages ?? [];
	const complete = pages.at(-1)?.complete ?? false;

	// The page before an empty one ends at the same cursor, so the next poll reads on.
	useEffect(() => {
		if (data === undefined || !addsNothing(data.pages)) return;
		queryClient.setQueryData<InfiniteData<RunLogPage, number | undefined>>(
			getGetRunLogInfiniteQueryKey(id, LOG_READ),
			(old) =>
				old && addsNothing(old.pages)
					? {
							pages: old.pages.slice(0, -1),
							pageParams: old.pageParams.slice(0, -1),
						}
					: old,
		);
	}, [data, id, queryClient]);

	const readOn = () =>
		hasNextPage
			? fetchNextPage({ cancelRefetch: false })
			: refetch({ cancelRefetch: false });
	const refused = isClientError(error);
	// Before the run writes its first line there is no cursor, so the first page is read again.
	useEffect(() => {
		if (complete || refused) return;
		const timer = setInterval(() => {
			if (hasNextPage) void fetchNextPage({ cancelRefetch: false });
			else void refetch({ cancelRefetch: false });
		}, LOG_POLL_MS);
		return () => clearInterval(timer);
	}, [complete, refused, hasNextPage, fetchNextPage, refetch]);

	const { attempt, lines, attempts } = latestAttempt(pages);
	// Only a dropped page of the latest attempt hides its lines.
	const first = pages[0];
	const hidden =
		lines.length > LOG_LINES ||
		(data !== undefined &&
			data.pageParams[0] !== undefined &&
			first !== undefined &&
			attemptKey(first.attempt) === attemptKey(attempt));
	const attemptNumber =
		attempt === null ? 1 : Math.max(attempt.attempt, attempts);
	return {
		lines: lines.slice(-LOG_LINES),
		hidden,
		restartedAs: attemptNumber > 1 ? attemptNumber : undefined,
		loaded: data !== undefined,
		complete,
		// A refetch with no data resets the query to pending, so the failure is kept
		// until a read succeeds.
		failed: query.errorUpdatedAt > query.dataUpdatedAt,
		retry: () => void readOn(),
	};
}
