import { useLingui } from "@lingui/react/macro";
import type { NetworkStatus } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";

/**
 * The word for what a network's current version holds. `succeeded` reads "Results"
 * rather than naming a solve, because an imported file writes that status with no run.
 */
export function useResultsWords(): Record<NetworkStatus, string> {
	const { t } = useLingui();
	return useMemo(
		() => ({
			succeeded: t`Results`,
			failed: t`Failed`,
			invalid: t`Invalid`,
			infeasible: t`Infeasible`,
			not_run: t`No results`,
		}),
		[t],
	);
}
