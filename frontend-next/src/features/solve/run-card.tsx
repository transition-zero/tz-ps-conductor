import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { CancelSolve } from "@/features/runs/cancel-solve";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { isInFlight, latestRunQueryOptions } from "@/features/runs/utils";
import { Button, buttonVariants } from "@/ui/button";
import { CustomResults } from "@/ui/icons";

export function RunCard({ project, name }: { project: string; name: string }) {
	const { t } = useLingui();
	const { data } = useQuery(latestRunQueryOptions(project, name));
	const run = data?.items[0];
	const [cancelling, setCancelling] = useState(false);
	return (
		<section
			aria-labelledby="run-card-title"
			className="flex flex-col gap-3 rounded-xl border bg-card p-4"
		>
			<div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2">
				<h2 id="run-card-title" className="font-semibold">
					{t`Run`}
				</h2>
				{run !== undefined && (
					<span className="flex items-center gap-1.5 text-sm">
						<RunStatusDot status={run.status} />
						<span>
							<RunStatusLabel run={run} />
						</span>
					</span>
				)}
				<span className="ms-auto" />
				{isInFlight(run) ? (
					<Button variant="outline" onClick={() => setCancelling(true)}>
						{t`Cancel solve`}
					</Button>
				) : run?.status === "succeeded" ? (
					<Link
						to="/projects/$project/networks/$name/components"
						params={{ project, name }}
						className={buttonVariants()}
					>
						<CustomResults />
						{t`View results`}
					</Link>
				) : null}
			</div>
			{run !== undefined && (
				<CancelSolve
					open={cancelling && isInFlight(run)}
					onOpenChange={setCancelling}
					run={run}
					project={project}
					name={name}
				/>
			)}
		</section>
	);
}
