import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { workflowRunsQueryOptions } from "@/features/workflows/runs";
import { StatusDot } from "@/features/workflows/status-dot";
import { isRunLive } from "@/features/workflows/statuses";
import { useElapsedWords } from "@/features/workflows/use-elapsed-words";
import { useNow } from "@/features/workflows/use-now";
import { ChevronRightIcon, WorkflowIcon } from "@/ui/icons";

/** The top bar's "Workflows / name" after the project, and a live run's pill. */
export function WorkflowCrumbs({
	project,
	workflow,
}: {
	project: string;
	workflow: string | undefined;
}) {
	const { t } = useLingui();
	return (
		<>
			<ChevronRightIcon className="size-3.5 shrink-0 text-border-strong" />
			<Link
				to="/projects/$project/workflows"
				params={{ project }}
				className="flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-sm text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground"
			>
				<WorkflowIcon className="size-4" strokeWidth={1.75} />
				{t`Workflows`}
			</Link>
			{workflow !== undefined && (
				<>
					<ChevronRightIcon className="size-3.5 shrink-0 text-border-strong" />
					<span className="truncate font-mono text-sm font-semibold">
						{workflow}
					</span>
					<WorkflowCrumbsRun project={project} workflow={workflow} />
				</>
			)}
		</>
	);
}

export function WorkflowCrumbsRun({
	project,
	workflow,
}: {
	project: string;
	workflow: string;
}) {
	const { t } = useLingui();
	const elapsed = useElapsedWords();
	const live = useQuery(
		workflowRunsQueryOptions(project, workflow),
	).data?.items.find(isRunLive);
	const now = useNow(live !== undefined);
	if (live === undefined) return null;
	const started = Date.parse(live.started_at ?? live.submitted_at);
	return (
		<span className="ms-2 inline-flex h-6 items-center gap-2 rounded-full bg-brand-soft px-2.5 text-xs font-semibold text-brand tabular-nums animate-in fade-in-0 zoom-in-95">
			<StatusDot status="running" />
			{live.status === "queued"
				? t`Queued`
				: t`Running · ${elapsed(now - started)}`}
		</span>
	);
}
