import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	addressed,
	byComponent,
	type SeriesAddress,
} from "@/features/drafts/series-draft";
import { updateSeries } from "@/features/drafts/store";

/** Puts a series of `value` at every timestep into the draft, for a component that has none. */
export function addSeries(
	project: string,
	network: string,
	baseVersion: string,
	address: SeriesAddress,
	steps: number,
	value: ExtendedFloat,
): void {
	const values = new Float64Array(steps).fill(Number(value));
	updateSeries(project, network, baseVersion, address, (part, at) => ({
		...part,
		values: byComponent([...addressed(part.values ?? {}), [at, values]]),
	}));
}
