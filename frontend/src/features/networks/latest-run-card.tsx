import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { formatObjective, isInFlight } from "#/features/runs/run-format";
import { RunPill } from "#/features/runs/run-status";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { RunLink, runFacts } from "./latest-run";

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
