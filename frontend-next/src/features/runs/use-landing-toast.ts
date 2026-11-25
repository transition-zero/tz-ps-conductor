import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useFailureWords } from "@/features/runs/use-failure-words";
import {
	claimAnnouncement,
	formatObjective,
	isInFlight,
	isPartlyConverged,
	recentRunsQueryOptions,
	solveToastId,
} from "@/features/runs/utils";
import { useCurrentPlace } from "@/features/shell/use-current-place";
import { toast } from "@/ui/toast";

// A toast is for a landing seen happen here, not for a run that had already finished
// when the runs were first read.
export function useLandingToast(project: string, name: string) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const runs = useQuery(recentRunsQueryOptions(project, name)).data?.items;
	const navigate = useNavigate();
	const failureWords = useFailureWords();
	const onSolve = useCurrentPlace().tab === "solve";
	const seen = useRef(runs);

	useEffect(() => {
		const before = seen.current;
		seen.current = runs;
		if (before === undefined || runs === undefined || onSolve) return;
		for (const run of runs) {
			if (
				isInFlight(run) ||
				!isInFlight(before.find((each) => each.id === run.id)) ||
				!claimAnnouncement(queryClient, run.id)
			)
				continue;
			const id = solveToastId(run.id);
			const actionProps = {
				children: t`Open`,
				onClick: () => {
					toast.close(id);
					void navigate({
						to: "/projects/$project/networks/$name/solve",
						params: { project, name },
					});
				},
			};
			const objective =
				run.objective == null
					? undefined
					: formatObjective(run.objective, i18n);
			const reason =
				run.failure_reason == null
					? undefined
					: failureWords[run.failure_reason].short;
			toast.add({
				id,
				actionProps,
				...(run.status === "cancelled"
					? { title: t`Solve cancelled.` }
					: run.status === "failed"
						? {
								title:
									reason === undefined
										? t`Solve failed`
										: t`Solve failed · ${reason}`,
								type: "error",
							}
						: isPartlyConverged(run)
							? { title: t`Solve finished · partly converged`, type: "warning" }
							: {
									title:
										objective === undefined
											? t`Solve finished`
											: t`Solve finished · objective ${objective}`,
									type: "success",
								}),
			});
		}
	}, [
		runs,
		onSolve,
		queryClient,
		failureWords,
		navigate,
		project,
		name,
		t,
		i18n,
	]);
}
