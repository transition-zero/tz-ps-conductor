import { createContext, useContext } from "react";
import { tickId } from "@/features/components/utils";
import { type DraftRow, sameValue } from "@/features/drafts/draft";

export const LiveRowsContext = createContext<
	ReadonlyMap<string, DraftRow> | undefined
>(undefined);

/**
 * The row as the grid holds it now, for an editor the grid handed the row as it was when
 * the edit opened: a rename that lands meanwhile, as one Tab left does, moves the key the
 * editor writes under.
 */
export function useCurrentRow(row: DraftRow): DraftRow {
	return useContext(LiveRowsContext)?.get(tickId(row)) ?? row;
}

/**
 * `useCurrentRow` for an editor that holds the value it opened on: while `field` no
 * longer holds that value, it keeps the row it opened over, as a new opening value would
 * close it.
 */
export function useLiveRow(row: DraftRow, field: string): DraftRow {
	const now = useCurrentRow(row);
	return sameValue(now.body[field] ?? null, row.body[field] ?? null)
		? now
		: row;
}
