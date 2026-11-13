import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { CancelSolve } from "@/features/runs/cancel-solve";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { SolveButton } from "@/features/runs/solve-button";
import { isInFlight, latestRunQueryOptions } from "@/features/runs/utils";
import { buttonVariants } from "@/ui/button";

export function RunControls({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { data } = useQuery(latestRunQueryOptions(project, name));
	const run = data?.items[0];
	const shown = useRef<HTMLButtonElement | null>(null);
	const focusOnSwap = (button: HTMLButtonElement | null) => {
		if (button === null) return;
		if (
			shown.current !== null &&
			shown.current !== button &&
			document.activeElement === document.body
		) {
			button.focus();
		}
		shown.current = button;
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
				<CancelSolve
					key={run.id}
					ref={focusOnSwap}
					run={run}
					project={project}
					name={name}
				/>
			) : (
				<SolveButton ref={focusOnSwap} project={project} name={name} />
			)}
		</>
	);
}
