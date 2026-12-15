import { useLingui } from "@lingui/react/macro";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useId } from "react";
import { shortId } from "@/features/runs/utils";
import { useWorkflowOlderRuns } from "@/features/workflows/use-workflow-older-runs";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowVersionNumbers } from "@/features/workflows/use-workflow-version-numbers";
import {
	WorkflowRunStatusWords,
	WorkflowRunStatusWordsDot,
} from "@/features/workflows/workflow-run-status-words";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** The Runs tab's Earlier runs: each run a link that shows it on the canvas, newest first. */
export function WorkflowRunsList() {
	const { t, i18n } = useLingui();
	const headingId = useId();
	const { project, workflow } = routeApi.useParams();
	const relative = useRelativeTime();
	const { runs, shown, total } = useWorkflowRunContext();
	const numbers = useWorkflowVersionNumbers(project, workflow, true);
	const older = useWorkflowOlderRuns(project, workflow, total, runs?.[0]?.id);
	const newest = runs ?? [];
	const listed = [
		...newest,
		...older.runs.filter((run) => !newest.some((each) => each.id === run.id)),
	];
	return (
		<section className="grid gap-2">
			<h3
				id={headingId}
				className="px-0.5 text-xs font-medium tracking-wide text-foreground-secondary uppercase"
			>
				{t`Earlier runs`}
			</h3>
			<ul aria-labelledby={headingId} className="grid gap-0.5">
				{listed.map((run) => {
					const number =
						run.workflow_version_id === null
							? undefined
							: numbers?.get(run.workflow_version_id);
					const isShown = run.id === shown?.id;
					const status = isShown ? shown : run;
					return (
						<li key={run.id}>
							<Link
								from="/projects/$project/workflows/$workflow"
								to="."
								search={(prev) => ({
									...prev,
									run: run.id,
									version: undefined,
								})}
								aria-current={isShown ? "page" : undefined}
								className={cn(
									"flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-brand-soft",
									isShown && "bg-brand-soft hover:bg-brand-soft",
								)}
							>
								<WorkflowRunStatusWordsDot run={status} />
								<span className="shrink-0 font-mono">{shortId(run.id)}</span>
								{number !== undefined && (
									<Badge variant="secondary" className="shrink-0">
										{t`v${i18n.number(number)}`}
									</Badge>
								)}
								<WorkflowRunStatusWords run={status} hasDot={false} />
								<span className="ms-auto shrink-0 ps-2 text-foreground-secondary">
									{relative(run.started_at ?? run.submitted_at)}
								</span>
							</Link>
						</li>
					);
				})}
			</ul>
			{older.hasMore && (
				<Button
					variant="ghost"
					size="sm"
					className="w-fit"
					disabled={older.isLoading}
					onClick={older.showMore}
				>
					{t`Show older runs`}
				</Button>
			)}
		</section>
	);
}
