import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	addressed,
	axisFingerprint,
	byComponent,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import {
	dropPendingEdit,
	updateSeries,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";

/**
 * Puts a series of `value` along `labels` into the draft, as one Undo step, and settles
 * with how that went. A draft that rests on another version takes nothing. A series
 * the draft already holds at `address`, from another tab, is kept.
 */
export function addSeries(
	project: string,
	network: string,
	baseVersion: string,
	address: SeriesAddress,
	labels: readonly string[],
	value: ExtendedFloat,
	settled: (outcome: WriteOutcome) => void,
): void {
	const values = new Float64Array(labels.length).fill(Number(value));
	let operation: number | undefined;
	useDraftUndo.getState().undoable(project, network, () => {
		operation = updateSeries(
			project,
			network,
			baseVersion,
			address,
			(part, at) => {
				if (
					part.baseVersion !== baseVersion ||
					seriesAt(part.values, at) !== undefined ||
					seriesAt(part.changes, at) !== undefined
				)
					return part;
				const removed = part.removed && [...addressed(part.removed)];
				return {
					...part,
					baseAxis: part.baseAxis ?? axisFingerprint(labels),
					values: byComponent([...addressed(part.values ?? {}), [at, values]]),
					...(removed && {
						removed: byComponent(
							removed.filter(
								([each]) =>
									each.type !== at.type ||
									each.attribute !== at.attribute ||
									each.component !== at.component,
							),
						),
					}),
				};
			},
			(outcome) => {
				// A refused edit stays queued for the next write, which would land it later.
				if (outcome !== "stored") dropPendingEdit(project, network, operation);
				settled(outcome);
			},
		);
		return operation;
	});
}
