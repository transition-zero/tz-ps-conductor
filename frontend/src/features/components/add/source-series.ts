import { useQueries } from "@tanstack/react-query";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { useMemo } from "react";
import { withEditedValues } from "#/features/series/series-cells";
import {
	type AxisFingerprint,
	axisFingerprint,
	extendedFloat,
} from "#/features/series/series-draft";
import { seriesQueryOptions } from "#/features/series/series-read";
import { useSeriesDraft } from "../draft/store";

export type HeldSeries = Readonly<
	Record<string, { values: readonly ExtendedFloat[]; axis: AxisFingerprint }>
>;

export type SourceSeries =
	| { state: "reading" }
	| { state: "read"; series: HeldSeries }
	| { state: "failed"; attributes: readonly string[] };

/**
 * A duplicated component's series as the draft shows them: the draft's own values for
 * a series it wrote whole, else the saved values, each with the draft's cell edits.
 */
export function useSourceSeries(
	address: { project: string; network: string; type: string },
	component: string,
	attributes: readonly string[],
	timesteps: readonly string[],
): SourceSeries {
	const draft = useSeriesDraft(address.project, address.network)?.draft;
	const { type } = address;
	const whole = (attribute: string) =>
		draft?.values?.[type]?.[attribute]?.[component];
	const reads = useQueries({
		queries: attributes.map((attribute) => ({
			...seriesQueryOptions({ ...address, attribute, component }),
			enabled: whole(attribute) === undefined,
		})),
	});
	const states = reads.map((read) => read.status).join();
	// biome-ignore lint/correctness/useExhaustiveDependencies: `states` and the draft stand for the reads.
	return useMemo((): SourceSeries => {
		const failed = attributes.filter(
			(attribute, index) =>
				whole(attribute) === undefined && reads[index]?.isError === true,
		);
		if (failed.length > 0) {
			return { state: "failed", attributes: failed };
		}
		const axis = axisFingerprint(timesteps);
		const series: Record<
			string,
			{ values: readonly ExtendedFloat[]; axis: AxisFingerprint }
		> = {};
		for (const [index, attribute] of attributes.entries()) {
			const own = whole(attribute);
			const values =
				own === undefined
					? reads[index]?.data?.values
					: Array.from(own, extendedFloat);
			if (values === undefined) {
				return { state: "reading" };
			}
			series[attribute] = {
				values: withEditedValues(
					values,
					draft?.changes[type]?.[attribute]?.[component] ?? {},
				),
				axis,
			};
		}
		return { state: "read", series };
	}, [states, draft, attributes, component, type, timesteps]);
}
