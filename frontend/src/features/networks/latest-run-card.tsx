import { ArrowRightIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import {
	formatObjective,
	formatSolveTime,
	isInFlight,
} from "#/features/runs/run-format";
import { RunPill } from "#/features/runs/run-status";
import { formatDate } from "#/lib/format-date";
import type { Run } from "#/sdk/generated/model/run";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";

export function RunLink({ run }: { run: Run }) {
	const results = run.status === "succeeded";
	return (
		<Link
			to="/runs/$id"
			params={{ id: run.id }}
			search={{ tab: results ? "results" : "log" }}
			className="inline-flex items-center gap-1 font-medium text-link"
		>
			{results ? "View results" : "View log"}
			<ArrowRightIcon aria-hidden className="size-3.5" />
		</Link>
	);
}

export function runFacts(run: Run): string {
	const when = formatDate(
		run.finished_at ?? run.started_at ?? run.submitted_at,
	);
	return run.solve_seconds == null
		? when
		: `${when} · solved in ${formatSolveTime(run.solve_seconds)}`;
}

export function LatestRunCard({
	latest,
	isPending,
	isError,
	changed,
}: {
	latest: Run | undefined;
	isPending: boolean;
	isError: boolean;
	changed: boolean;
}) {
	return (
		<PageSection title="Latest run" className="rounded-xl border p-4">
			{isPending ? (
				<Skeleton className="h-16 w-full" />
			) : isError ? (
				<p className="text-muted-foreground text-sm">
					The latest run could not be read.
				</p>
			) : latest === undefined ? (
				<p className="text-muted-foreground text-sm">Not run yet.</p>
			) : (
				<div className="flex flex-col items-start gap-2 text-sm">
					{latest.status === "succeeded" && latest.objective != null ? (
						<p className="flex items-baseline gap-2">
							<span className="font-semibold text-2xl tabular-nums">
								{formatObjective(latest.objective)}
							</span>
							<span className="text-muted-foreground">objective</span>
						</p>
					) : (
						<RunPill run={latest} />
					)}
					{!isInFlight(latest) && (
						<p className="text-muted-foreground">{runFacts(latest)}</p>
					)}
					{changed && (
						<p className="text-warning">
							The network has changed since this run.
						</p>
					)}
					<RunLink run={latest} />
				</div>
			)}
		</PageSection>
	);
}
