import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useNetworkStatusLabels } from "@/features/networks/use-network-status-labels";

export function useLastSolveWords() {
	const { t } = useLingui();
	const outcomes = useNetworkStatusLabels();
	return useMemo(
		() => ({ ...outcomes, queued: t`Queued`, running: t`Running` }),
		[outcomes, t],
	);
}
