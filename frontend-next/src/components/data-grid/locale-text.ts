import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";

// The AG Grid text the community modules in edition.ts show; a module added there
// brings its keys here.
export function useGridLocaleText(): Record<string, string> {
	const { t } = useLingui();
	return useMemo(
		() => ({
			noRowsToShow: t`No rows to show`,
			noMatchingRows: t`No matching rows`,
			ariaSortableColumn: t`Press Enter to sort`,
			filterOoo: t`Filter…`,
			empty: t`Choose one`,
			equals: t`Equals`,
			notEqual: t`Does not equal`,
			lessThan: t`Less than`,
			greaterThan: t`Greater than`,
			lessThanOrEqual: t`Less than or equal to`,
			greaterThanOrEqual: t`Greater than or equal to`,
			inRange: t`Between`,
			inRangeStart: t`From`,
			inRangeEnd: t`To`,
			contains: t`Contains`,
			notContains: t`Does not contain`,
			startsWith: t`Begins with`,
			endsWith: t`Ends with`,
			blank: t`Blank`,
			notBlank: t`Not blank`,
			before: t`Before`,
			after: t`After`,
			andCondition: t`AND`,
			orCondition: t`OR`,
			dateFormatOoo: t`yyyy-mm-dd`,
			ariaFilterColumn: t`Press Ctrl+Enter to open filter`,
			ariaFilterInput: t`Filter input`,
			ariaFilteringOperator: t`Filtering operator`,
			ariaDateFilterInput: t`Date filter input`,
			ariaLabelColumnFilter: t`Column filter`,
			ariaColumnFiltered: t`Column filtered`,
			ariaRowToggleSelection: t`Press Space to tick or untick this row`,
			ariaRowSelectAll: t`Press Space to tick or untick every row`,
			ariaRowSelectionDisabled: t`This row cannot be ticked`,
			ariaHeaderSelection: t`Column of ticks`,
			ariaChecked: t`ticked`,
			ariaUnchecked: t`not ticked`,
			ariaIndeterminate: t`some ticked`,
		}),
		[t],
	);
}
