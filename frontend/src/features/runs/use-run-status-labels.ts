import { useLingui } from "@lingui/react/macro";
import type { RunStatus } from "@tz-ps-conductor/sdk/generated/model";

export function useRunStatusLabels(): Record<RunStatus, string> {
	const { t } = useLingui();
	return {
		queued: t`Queued`,
		running: t`Running`,
		succeeded: t`Succeeded`,
		failed: t`Failed`,
		cancelled: t`Cancelled`,
	};
}
