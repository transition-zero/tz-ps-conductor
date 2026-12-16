import type { LastSolve } from "@/features/networks/utils";
import { RUN_STATUS_DOT } from "@/features/runs/run-status-dot";
import { cn } from "@/lib/utils";

const DOT: Record<LastSolve, string | undefined> = {
	...RUN_STATUS_DOT,
	invalid: "bg-destructive",
	infeasible: "bg-warning",
	results_without_a_run: RUN_STATUS_DOT.succeeded,
	not_run: undefined,
};

export function LastSolveDot({ status }: { status: LastSolve }) {
	const paint = DOT[status];
	if (paint === undefined) return null;
	return (
		<span
			aria-hidden
			data-slot="last-solve-dot"
			className={cn("size-2 shrink-0 rounded-full", paint)}
		/>
	);
}
