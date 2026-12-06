import { useLingui } from "@lingui/react/macro";
import {
	type ColumnView,
	isSaved,
	type SavedViewId,
	savedName,
} from "@/features/components/column-views";

type Labelled = ColumnView | "default" | "custom" | SavedViewId;

/** The names the column views go by, and the one a picked view or Custom reads. */
export function useViewLabels() {
	const { t } = useLingui();
	const labels: Record<ColumnView | "default" | "custom", string> = {
		default: t`Default`,
		essential: t`Essential`,
		unitCommitment: t`Unit Commitment`,
		modified: t`Modified`,
		results: t`Results`,
		statistics: t`Statistics`,
		custom: t`Custom`,
	};
	const labelOf = (view: Labelled) =>
		isSaved(view) ? savedName(view) : labels[view];
	return { labels, labelOf };
}
