import { ArrowDownIcon, DownloadSimpleIcon } from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { readProblem } from "#/features/forms/problem";
import type { Run } from "#/sdk/generated/model/run";
import type { RunLogAttempt } from "#/sdk/generated/model/runLogAttempt";
import type { RunLogLine } from "#/sdk/generated/model/runLogLine";
import type { RunLogPage } from "#/sdk/generated/model/runLogPage";
import type { RunStatus } from "#/sdk/generated/model/runStatus";
import {
	getGetRunLogInfiniteQueryOptions,
	getRunLog,
} from "#/sdk/generated/runs/runs";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { CopyButton } from "./copy-button";
import { isInFlight } from "./run-format";
import { LOG_POLL_MS } from "./run-status";
import { saveFile } from "./save-file";

// The panel renders at most this many lines, and the first read asks for as many.
export const LOG_LINES = 2_000;
// Every poll adds a page, an empty one included: about 33 minutes of polls.
const LOG_MAX_PAGES = 1_000;
const DOWNLOAD_PAGE = 10_000;

export function runLogQueryOptions(id: string) {
	return getGetRunLogInfiniteQueryOptions(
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
	);
}

interface LogQuery {
	data?: { pages: RunLogPage[] };
	hasNextPage: boolean;
	fetchNextPage: (options: { cancelRefetch: boolean }) => Promise<unknown>;
	refetch: (options: { cancelRefetch: boolean }) => Promise<unknown>;
}

// Polls a `runLogQueryOptions` query until its last page is complete. Before the run
// writes its first line there is no cursor, so the first page is read again.
export function useFollowRunLog({
	data,
	hasNextPage,
	fetchNextPage,
	refetch,
}: LogQuery) {
	const complete = data?.pages.at(-1)?.complete ?? false;
	useEffect(() => {
		if (complete) {
			return;
		}
		const timer = setInterval(() => {
			if (hasNextPage) {
				void fetchNextPage({ cancelRefetch: false });
			} else {
				void refetch({ cancelRefetch: false });
			}
		}, LOG_POLL_MS);
		return () => clearInterval(timer);
	}, [complete, hasNextPage, fetchNextPage, refetch]);
}

function attemptKey(attempt: RunLogAttempt | null): string {
	return attempt === null ? "" : `${attempt.job_id}/${attempt.attempt}`;
}

// The run store's restart line: it names no attempt of its own, because a restart
// repeats the attempt it was on and drops that attempt's earlier lines.
const RESTART_PREFIX = "The attempt restarted after a recovery";

// Only the latest attempt's lines are shown, and only those from its last restart on:
// when the attempt changes between pages, or restarts, the lines read before are gone.
export function latestAttemptLines(pages: RunLogPage[]) {
	const attempt =
		pages.filter((page) => page.attempt !== null).at(-1)?.attempt ?? null;
	const current = attemptKey(attempt);
	const ofAttempt = pages
		.filter((page) => attemptKey(page.attempt) === current)
		.flatMap((page) => page.lines);
	const restarts = ofAttempt
		.map((line, index) =>
			line.source === "composer" && line.text.startsWith(RESTART_PREFIX)
				? index
				: -1,
		)
		.filter((index) => index >= 0);
	const lines = ofAttempt.slice(restarts.at(-1) ?? 0);
	const seen = new Set(
		pages.map((page) => attemptKey(page.attempt)).filter((key) => key !== ""),
	);
	return { attempt, lines, attempts: seen.size };
}

export function LogLines({ lines }: { lines: RunLogLine[] }) {
	return (
		<ol>
			{lines.map((line) => (
				<li
					key={line.seq}
					data-source={line.source}
					className={cn(
						"whitespace-pre-wrap break-words",
						line.source === "composer" && "italic opacity-60",
					)}
				>
					{line.text}
				</li>
			))}
		</ol>
	);
}

const STATUS: Record<RunStatus, string> = {
	queued: "The run is queued.",
	running: "The solver is running.",
	succeeded: "The run succeeded.",
	failed: "The run failed.",
	cancelled: "The run was cancelled.",
};

async function readWholeLog(id: string): Promise<string> {
	const texts: string[] = [];
	let after = 0;
	let page: RunLogPage;
	do {
		page = await getRunLog(id, { after, limit: DOWNLOAD_PAGE });
		texts.push(...page.lines.map((line) => line.text));
		after = page.next_after ?? after;
	} while (page.lines.length === DOWNLOAD_PAGE);
	return texts.join("\n");
}

function DownloadLog({ id }: { id: string }) {
	const [busy, setBusy] = useState(false);
	const download = async () => {
		setBusy(true);
		try {
			saveFile(
				`run-${id}.log`,
				new Blob([await readWholeLog(id)], { type: "text/plain" }),
			);
		} catch (error) {
			toast.error(readProblem(error)?.detail ?? "Could not download the log.");
		} finally {
			setBusy(false);
		}
	};
	return (
		<Button
			variant="secondary"
			size="xs"
			disabled={busy}
			onClick={() => void download()}
		>
			<DownloadSimpleIcon data-icon="inline-start" />
			Download
		</Button>
	);
}

export function SolverOutput({ run }: { run: Run }) {
	const query = useInfiniteQuery(runLogQueryOptions(run.id));
	useFollowRunLog(query);
	const { data, isError } = query;
	const pages = data?.pages ?? [];
	const { attempt, lines, attempts } = latestAttemptLines(pages);
	const shown = lines.slice(-LOG_LINES);
	const first = pages[0];
	const hidden =
		lines.length > LOG_LINES ||
		(data !== undefined && data.pageParams[0] !== undefined) ||
		(first !== undefined &&
			attemptKey(first.attempt) === attemptKey(attempt) &&
			first.lines.length === LOG_LINES);
	const label =
		attempt !== null && (attempt.attempt > 1 || attempts > 1)
			? `Attempt ${attempt.attempt}`
			: undefined;

	const box = useRef<HTMLDivElement>(null);
	const [pinned, setPinned] = useState(true);
	const last = shown.at(-1)?.seq;
	useLayoutEffect(() => {
		const element = box.current;
		if (pinned && element !== null && last !== undefined) {
			element.scrollTop = element.scrollHeight;
		}
	}, [pinned, last]);
	const jump = () => {
		const element = box.current;
		if (element !== null) {
			element.scrollTop = element.scrollHeight;
		}
		setPinned(true);
	};

	const empty = isError
		? "Could not read the solver's output."
		: isInFlight(run)
			? "Waiting for the solver to start."
			: data === undefined
				? "Reading the solver's output…"
				: "The solver wrote no output.";

	return (
		<PageSection
			title="Solver output"
			actions={
				<div className="ms-auto flex items-center gap-2">
					{label !== undefined && (
						<span className="text-muted-foreground text-xs">{label}</span>
					)}
					{shown.length > 0 && (
						<>
							<CopyButton
								text={shown.map((line) => line.text).join("\n")}
								failure="Could not copy the solver's output."
							/>
							<DownloadLog id={run.id} />
						</>
					)}
				</div>
			}
		>
			<p role="status" aria-live="polite" className="sr-only">
				{STATUS[run.status]}
				{label !== undefined && ` ${label}.`}
			</p>
			{hidden && (
				<p className="text-muted-foreground text-xs">
					Earlier lines are hidden. Download the log to read all of it.
				</p>
			)}
			{isError && shown.length > 0 && (
				<p className="text-destructive text-xs">
					Could not refresh the solver's output.
				</p>
			)}
			<div className="relative">
				<div
					ref={box}
					role="log"
					aria-live="off"
					aria-label="Solver output"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus to scroll by keyboard.
					tabIndex={0}
					onScroll={(event) => {
						const element = event.currentTarget;
						setPinned(
							element.scrollHeight - element.scrollTop - element.clientHeight <
								4,
						);
					}}
					className="h-96 overflow-y-auto rounded-lg bg-foreground p-4 font-mono text-background text-xs leading-relaxed dark:bg-muted dark:text-foreground"
				>
					{shown.length === 0 ? (
						<p className="italic opacity-60">{empty}</p>
					) : (
						<LogLines lines={shown} />
					)}
				</div>
				{!pinned && (
					<Button
						variant="secondary"
						size="xs"
						className="absolute right-4 bottom-2"
						onClick={jump}
					>
						<ArrowDownIcon data-icon="inline-start" />
						Jump to latest
					</Button>
				)}
			</div>
		</PageSection>
	);
}
