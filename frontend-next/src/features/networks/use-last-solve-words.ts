import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";

export function useLastSolveWords() {
	const { t } = useLingui();
	return useMemo(
		() => ({
			queued: t`Queued`,
			running: t`Running`,
			succeeded: t`Succeeded`,
			failed: t`Failed`,
			invalid: t`Invalid`,
			infeasible: t`Infeasible`,
			not_run: t`Not run`,
		}),
		[t],
	);
}
