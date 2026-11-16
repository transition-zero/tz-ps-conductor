import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { CancelSolve } from "@/features/runs/cancel-solve";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { SolveDialog } from "@/features/runs/solve-dialog";
import { isInFlight, latestRunQueryOptions } from "@/features/runs/utils";
import { Button, buttonVariants } from "@/ui/button";
import { PlayIcon } from "@/ui/icons";

export function RunControls({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const { data } = useQuery(latestRunQueryOptions(project, name));
	const run = data?.items[0];
	const [dialog, setDialog] = useState<"solve" | { cancel: string }>();
	const close = (open: boolean) => {
		if (!open) setDialog(undefined);
	};
	return (
		<>
			{run && (
				<Link
					to="/projects/$project/networks/$name/solve"
					params={{ project, name }}
					className={buttonVariants({
						variant: "ghost",
						className: "rounded-full",
					})}
				>
					<RunStatusDot status={run.status} />
					<RunStatusLabel run={run} />
				</Link>
			)}
			{isInFlight(run) ? (
				<Button variant="outline" onClick={() => setDialog({ cancel: run.id })}>
					{t`Cancel solve`}
				</Button>
			) : (
				<Button onClick={() => setDialog("solve")}>
					<PlayIcon className="fill-current" />
					{t`Solve`}
				</Button>
			)}
			<SolveDialog
				open={dialog === "solve"}
				onOpenChange={close}
				project={project}
				name={name}
			/>
			{run && (
				<CancelSolve
					open={
						typeof dialog === "object" &&
						dialog.cancel === run.id &&
						isInFlight(run)
					}
					onOpenChange={close}
					run={run}
					project={project}
					name={name}
				/>
			)}
		</>
	);
}
