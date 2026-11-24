import { useLingui } from "@lingui/react/macro";
import type { ChangeOperation } from "@/features/workflows/values";

/** What each kind of change reads as on a node: "set", "add", "scale". */
export function useChangeWords(): Record<ChangeOperation, string> {
	const { t } = useLingui();
	return { $set: t`set`, $add: t`add`, $scale: t`scale` };
}
