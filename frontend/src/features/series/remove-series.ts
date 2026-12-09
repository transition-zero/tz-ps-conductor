import {
	type AxisFingerprint,
	removeSeries,
	type SeriesAddress,
} from "@/features/drafts/series-draft";
import { updateSeries, type WriteOutcome } from "@/features/drafts/store";
import { writeSettled } from "./write-settled";

/** Takes the series out of the draft; `heldAtBase` is whether the saved version holds one. */
export function removeSeriesFromDraft(
	project: string,
	network: string,
	baseVersion: string,
	address: SeriesAddress,
	heldAtBase: boolean,
	createId?: string | null,
	axis?: AxisFingerprint,
): Promise<WriteOutcome> {
	return writeSettled(
		project,
		network,
		address,
		(settle) =>
			updateSeries(
				project,
				network,
				baseVersion,
				address,
				(part, at) => removeSeries(part, at, heldAtBase),
				settle,
				{ reports: true, createId, axis },
			),
		true,
	);
}
