import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { solveToastId } from "@/features/runs/utils";
import { useCurrentPlace } from "@/features/shell/use-current-place";
import { toast } from "@/ui/toast";

// A run's toast offers Open to the Solve page, except to someone already on it.
export function useOpenSolveAction() {
	const { t } = useLingui();
	const navigate = useNavigate();
	const onSolve = useCurrentPlace().tab === "solve";
	return (project: string, name: string, runId: string) =>
		onSolve
			? undefined
			: {
					children: t`Open`,
					onClick: () => {
						toast.close(solveToastId(runId));
						void navigate({
							to: "/projects/$project/networks/$name/solve",
							params: { project, name },
							search: { run: runId },
						});
					},
				};
}
