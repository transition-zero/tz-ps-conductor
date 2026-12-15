import { useLingui } from "@lingui/react/macro";
import type { FrameKind } from "@/features/workflows/form";

/** A frame's name, its row in the step picker, and the sentence that describes it there. */
export function useFrameWords() {
	const { t } = useLingui();
	const labels: Record<FrameKind, string> = {
		loop_until: t`Loop until`,
		for_each: t`For each`,
		condition: t`If`,
	};
	const entries: Record<FrameKind, string> = {
		loop_until: t`Loop until…`,
		for_each: t`For each…`,
		condition: t`If…`,
	};
	const descriptions: Record<FrameKind, string> = {
		loop_until: t`Runs the steps inside again, pass after pass, until a test passes or the pass limit is reached.`,
		for_each: t`Runs the steps inside once for each item of a list.`,
		condition: t`Runs the steps under Then when a test passes, and those under Otherwise when it does not.`,
	};
	return { labels, entries, descriptions };
}
