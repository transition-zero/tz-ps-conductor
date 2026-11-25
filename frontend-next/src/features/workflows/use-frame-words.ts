import { useLingui } from "@lingui/react/macro";
import type { FrameKind } from "@/features/workflows/form";

/** What each kind of frame is called, and what it does, as the step browser offers it. */
export function useFrameWords() {
	const { t } = useLingui();
	return {
		loop_until: {
			label: t`Loop until`,
			description: t`Runs its steps again, pass after pass, until a test holds or it reaches its pass limit.`,
		},
		for_each: {
			label: t`For each`,
			description: t`Runs its steps once for each item of a list, each pass reading the output of the one before.`,
		},
		condition: {
			label: t`If`,
			description: t`Runs one list of steps when a test holds, and another when it does not.`,
		},
	} satisfies Record<FrameKind, { label: string; description: string }>;
}
