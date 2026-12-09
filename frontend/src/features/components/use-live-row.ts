import { createContext, useContext } from "react";
import { tickId } from "@/features/components/utils";
import { type DraftRow, sameValue } from "@/features/drafts/draft";

// The grid's rows by `tickId`.
export const LiveRowsContext = createContext<
	ReadonlyMap<string, DraftRow> | undefined
>(undefined);

/**
 * The row as the grid holds it now, for an editor the grid handed the row as it was when
 * the edit opened: a rename that lands meanwhile, as one Tab left does, moves the key the
 * editor writes under. While `field` no longer holds the value the editor opened on, the
 * editor keeps the row it opened over, as a new opening value would close it.
 */
export function useLiveRow(row: DraftRow, field: string): DraftRow {
	const now = useContext(LiveRowsContext)?.get(tickId(row));
	return now !== undefined &&
		sameValue(now.body[field] ?? null, row.body[field] ?? null)
		? now
		: row;
}
