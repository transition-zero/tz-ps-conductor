import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useNetworkStatusLabels } from "@/features/networks/use-network-status-labels";

/** The word for each state `readLastSolve` reads. */
export function useLastSolveWords() {
	const { t } = useLingui();
	const outcomes = useNetworkStatusLabels();
	return useMemo(
		() => ({
			...outcomes,
			queued: t`Queued`,
			running: t`Running`,
			cancelled: t`Cancelled`,
			results_without_a_run: t`Results, no run`,
		}),
		[outcomes, t],
	);
}
