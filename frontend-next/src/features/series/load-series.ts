import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	type AxisFingerprint,
	addressed,
	axisFingerprint,
	byComponent,
	changedSeries,
	type SeriesAddress,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import { updateSeries, type WriteOutcome } from "@/features/drafts/store";
import { writeSettled } from "./write-settled";

const notAt = (address: SeriesAddress) => (entry: SeriesAddress) =>
	entry.type !== address.type ||
	entry.attribute !== address.attribute ||
	entry.component !== address.component;

/** The draft holding `values` as the whole series at `address`, over any typed cells. */
export function withLoadedSeries(
	draft: SeriesDraft,
	address: SeriesAddress,
	values: Float64Array,
	axis: AxisFingerprint,
): SeriesDraft {
	const other = notAt(address);
	return {
		...draft,
		...(draft.baseAxis === undefined &&
			changedSeries(draft).length === 0 && { baseAxis: axis }),
		changes: byComponent(
			[...addressed(draft.changes)].filter(([entry]) => other(entry)),
		),
		values: byComponent([
			...[...addressed(draft.values ?? {})].filter(([entry]) => other(entry)),
			[address, values],
		]),
	};
}

export function loadSeries(
	project: string,
	network: string,
	baseVersion: string,
	address: SeriesAddress,
	values: readonly ExtendedFloat[],
	labels: readonly string[],
	createId?: string | null,
): Promise<WriteOutcome> {
	const whole = Float64Array.from(values, Number);
	const axis = axisFingerprint(labels);
	return writeSettled(project, network, address, (settle) =>
		updateSeries(
			project,
			network,
			baseVersion,
			address,
			(part, at) => withLoadedSeries(part, at, whole, axis),
			settle,
			{ reports: true, createId, axis },
		),
	);
}
