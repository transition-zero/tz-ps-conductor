import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	addressed,
	byComponent,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import { updateSeries } from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";

/**
 * Puts a series of `value` at every timestep into the draft, as one Undo step, and calls
 * `stored` once it is stored. A series the draft already holds at `address`, from another
 * tab, is kept.
 */
export function addSeries(
	project: string,
	network: string,
	baseVersion: string,
	address: SeriesAddress,
	steps: number,
	value: ExtendedFloat,
	stored: () => void,
): void {
	const values = new Float64Array(steps).fill(Number(value));
	useDraftUndo.getState().undoable(project, network, () =>
		updateSeries(
			project,
			network,
			baseVersion,
			address,
			(part, at) => {
				if (
					seriesAt(part.values, at) !== undefined ||
					seriesAt(part.changes, at) !== undefined
				)
					return part;
				const removed = part.removed && [...addressed(part.removed)];
				return {
					...part,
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
				if (outcome === "stored") stored();
			},
		),
	);
}
