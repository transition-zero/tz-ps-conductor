import { useLingui } from "@lingui/react/macro";
import type { NetworkStatus } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";

export function useNetworkStatusLabels(): Record<NetworkStatus, string> {
	const { t } = useLingui();
	return useMemo(
		() => ({
			succeeded: t`Succeeded`,
			failed: t`Failed`,
			invalid: t`Invalid`,
			infeasible: t`Infeasible`,
			not_run: t`Not run`,
		}),
		[t],
	);
}
