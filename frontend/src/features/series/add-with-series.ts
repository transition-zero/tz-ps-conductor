import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import type { Draft } from "@/features/drafts/draft";
import {
	type AxisFingerprint,
	axisCompatible,
} from "@/features/drafts/series-draft";
import {
	updateDraftWithSeries,
	type WriteOutcome,
} from "@/features/drafts/store";
import { tokenOrNothing, track } from "@/features/product-tips/track";
import { withLoadedSeries } from "./load-series";
import { writeSettled } from "./write-settled";

export interface HeldSeries {
	attribute: string;
	values: readonly ExtendedFloat[];
	// The time axis the values were fitted to.
	axis: AxisFingerprint;
}

/**
 * Creates components and gives each `names` the `held` series, as one draft write. Settles
 * "changed", writing nothing, where the draft rests on another version, or its series
 * on another time axis than `axis`, which every held series must also run along.
 */
export function addWithSeries(
	project: string,
	network: string,
	baseVersion: string,
	type: string,
	create: (draft: Draft) => Draft,
	names: readonly string[],
	held: readonly HeldSeries[],
	axis: AxisFingerprint | undefined,
): Promise<WriteOutcome> {
	const written = writeSettled(project, network, undefined, (settle) =>
		updateDraftWithSeries(
			project,
			network,
			baseVersion,
			create,
			(part) => {
				if (held.length === 0) return part;
				if (axis === undefined) return undefined;
				if (
					(part.baseAxis !== undefined &&
						!axisCompatible(part.baseAxis, axis)) ||
					held.some((each) => !axisCompatible(each.axis, axis))
				)
					return undefined;
				return held.reduce(
					(draft, each) =>
						names.reduce(
							(inner, component) =>
								withLoadedSeries(
									inner,
									{ type, attribute: each.attribute, component },
									Float64Array.from(each.values, Number),
									axis,
								),
							draft,
						),
					part,
				);
			},
			settle,
		),
	);
	void written.then((outcome) => {
		if (outcome !== "stored") return;
		const [only] = held;
		const attribute =
			held.length === 1 && only ? tokenOrNothing(only.attribute) : undefined;
		track("series_edited", {
			via: "add",
			component_type: type,
			...(attribute !== undefined && { attribute }),
			cells:
				held.reduce((sum, each) => sum + each.values.length, 0) * names.length,
		});
	});
	return written;
}
