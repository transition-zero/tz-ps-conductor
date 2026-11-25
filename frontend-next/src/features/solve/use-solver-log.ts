import { useInfiniteQuery } from "@tanstack/react-query";
import type {
	RunLogAttempt,
	RunLogPage,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetRunLogInfiniteQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect } from "react";
import { isClientError } from "@/lib/errors";

// The log shows at most this many lines, and its first read asks for as many.
const LOG_LINES = 2_000;
const LOG_POLL_MS = 2_000;
// Every poll adds a page, an empty one included: about 33 minutes of polls.
const LOG_MAX_PAGES = 1_000;

const attemptKey = (attempt: RunLogAttempt | null) =>
	attempt === null
		? ""
		: `${attempt.job_id}/${attempt.attempt}/${attempt.restart}`;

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

export function useSolverLog(id: string) {
	const query = useInfiniteQuery(
		getGetRunLogInfiniteQueryOptions(
			id,
			{ limit: LOG_LINES },
			{
				query: {
					initialPageParam: undefined,
					getNextPageParam: (last) => last.next_after ?? undefined,
					maxPages: LOG_MAX_PAGES,
					// Polling is by hand; a refetch would read every page again.
					staleTime: Number.POSITIVE_INFINITY,
				},
			},
		),
	);
	const { data, error, hasNextPage, fetchNextPage, refetch } = query;
	const pages = data?.pages ?? [];
	const complete = pages.at(-1)?.complete ?? false;

	// Before the run writes its first line there is no cursor, so the first page is read again.
	const refused = isClientError(error);
	useEffect(() => {
		if (complete || refused) return;
		const timer = setInterval(() => {
			if (hasNextPage) void fetchNextPage({ cancelRefetch: false });
			else void refetch({ cancelRefetch: false });
		}, LOG_POLL_MS);
		return () => clearInterval(timer);
	}, [complete, refused, hasNextPage, fetchNextPage, refetch]);

	const { attempt, lines, attempts } = latestAttempt(pages);
	const first = pages[0];
	const hidden =
		lines.length > LOG_LINES ||
		(data !== undefined && data.pageParams[0] !== undefined) ||
		(first !== undefined &&
			attemptKey(first.attempt) === attemptKey(attempt) &&
			first.lines.length === LOG_LINES);
	const attemptNumber =
		attempt === null ? 1 : Math.max(attempt.attempt, attempts);
	return {
		lines: lines.slice(-LOG_LINES),
		hidden,
		restartedAs: attemptNumber > 1 ? attemptNumber : undefined,
		loaded: data !== undefined,
		// A refetch with no data resets the query to pending, so the failure is kept
		// until a read succeeds.
		failed: query.errorUpdatedAt > query.dataUpdatedAt,
		retry: () => void refetch(),
	};
}
