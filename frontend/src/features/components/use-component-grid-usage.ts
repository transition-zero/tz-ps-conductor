import { type RefObject, useCallback, useEffect, useRef } from "react";
import type { DataGridUsage } from "@/components/data-grid";
import type { ColumnChecklistSource } from "@/features/components/column-checklist";
import {
	type ColumnFilters,
	columnFilterOf,
} from "@/features/components/column-filters";
import { filtersNumbers } from "@/features/components/number-filters";
import { trackGrid, type UsageGrid } from "@/features/product-tips/grid-usage";

type Filtered = Extract<DataGridUsage, { event: "filtered" }>;

// The grid tells its count a task after it filters; a count later than this is for
// something else.
const HEARD_MS = 500;

const changedColumn = (was: ColumnFilters, now: ColumnFilters) =>
	[...new Set([...Object.keys(was), ...Object.keys(now)])].find(
		(colId) =>
			JSON.stringify(columnFilterOf(was, colId)) !==
			JSON.stringify(columnFilterOf(now, colId)),
	);

const isSet = (quickFilter: string | undefined) =>
	(quickFilter?.trim() ?? "") !== "";

/**
 * The grid's own usage, with the column filters `checklists` holds counted among its
 * filters, and each change to them told as the grid's: once it shows the rows they
 * leave, and only while the columns stay the same, as a type loading changes both.
 * `onShownChange` is wrapped to hear the count.
 */
export function useComponentGridUsage({
	grid,
	checklists,
	quickFilter,
	searchCleared,
	onShownChange,
}: {
	grid: UsageGrid;
	checklists: ColumnChecklistSource | undefined;
	quickFilter: string | undefined;
	// True once the page, not the person, last emptied the search.
	searchCleared: RefObject<boolean> | undefined;
	onShownChange: ((count: number, filtered: boolean) => void) | undefined;
}) {
	const report = trackGrid(grid);
	const latest = useRef({ report, quickFilter });
	latest.current = { report, quickFilter };
	const held = Object.keys(checklists?.filters ?? {}).length;
	const seen = useRef(checklists);
	const shown = useRef<number>(undefined);
	const waiting = useRef<{ usage: Filtered; at: number }>(undefined);
	useEffect(() => {
		const was = seen.current;
		seen.current = checklists;
		if (
			checklists === undefined ||
			was === undefined ||
			was.columns !== checklists.columns
		)
			return;
		const colId = changedColumn(was.filters, checklists.filters);
		if (colId === undefined) return;
		const now = columnFilterOf(checklists.filters, colId);
		const filter = now ?? columnFilterOf(was.filters, colId);
		const usage: Filtered = {
			event: "filtered",
			kind:
				filter !== undefined && filtersNumbers(filter) ? "number" : "values",
			filters:
				Object.keys(checklists.filters).length +
				(isSet(latest.current.quickFilter) ? 1 : 0),
			shown: shown.current ?? checklists.shown,
			cleared: now === undefined,
		};
		waiting.current = { usage, at: performance.now() };
		latest.current.report(usage);
	}, [checklists]);
	const heard = useCallback(
		(count: number, filtered: boolean) => {
			shown.current = count;
			const told = waiting.current;
			waiting.current = undefined;
			if (told !== undefined && performance.now() - told.at < HEARD_MS)
				latest.current.report({ ...told.usage, shown: count });
			onShownChange?.(count, filtered);
		},
		[onShownChange],
	);
	return {
		onShownChange: heard,
		onUsage: (usage: DataGridUsage) => {
			if (
				usage.event === "filtered" &&
				usage.kind === "search" &&
				searchCleared?.current
			)
				return;
			report(
				usage.event === "filtered"
					? { ...usage, filters: usage.filters + held }
					: usage,
			);
		},
	};
}
