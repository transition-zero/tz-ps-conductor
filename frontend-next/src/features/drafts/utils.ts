import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";

export function changeCount(record: DraftRecord | undefined): number {
	return (
		(record?.entries.length ?? 0) + changedSeries(seriesPart(record)).length
	);
}
