import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import {
	draftOnlySeries,
	type TypeSeries,
	withoutRemoved,
	withSeries,
} from "@/features/components/utils";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import {
	axisCompatible,
	axisFingerprint,
	seriesPartAt,
} from "@/features/drafts/series-draft";

const NO_SERIES: TypeSeries = {};

/**
 * A type's series as the table shows them: the version's saved ones, with the draft's
 * added and without its removed, where the draft rests on the version shown.
 * `removalsApply` says whether the draft's removals are laid over `series`: the draft
 * rests on `versionId`, the version shown, and on its time axis where both axes are
 * known. The network can be read at a newer version than the rows shown.
 */
export function useTypeSeries({
	type,
	held,
	record,
	network,
	versionId,
}: {
	type: string;
	// The series index at the rows' version.
	held: Record<string, TypeSeries | undefined> | undefined;
	record: DraftRecord | undefined;
	// The network at the version the table asked for.
	network: Pick<Network, "version_id" | "timesteps"> | undefined;
	versionId: string | undefined;
}) {
	const savedSeries =
		held !== undefined && Object.hasOwn(held, type)
			? (held[type] ?? NO_SERIES)
			: NO_SERIES;
	const recordSeries = seriesPart(record);
	// The network's axis counts a series only where the series part rests on its version.
	const timesteps =
		network !== undefined && network.version_id === recordSeries?.baseVersion
			? network.timesteps?.length
			: undefined;
	const shownAxis =
		network?.version_id === versionId ? network?.timesteps : undefined;
	// A removal is laid over the series only where the series part rests on the shown
	// version and axis.
	const removalsApply =
		versionId !== undefined &&
		(recordSeries?.baseVersion ?? record?.baseVersion ?? versionId) ===
			versionId &&
		(recordSeries?.baseAxis === undefined ||
			shownAxis === undefined ||
			axisCompatible(recordSeries.baseAxis, axisFingerprint(shownAxis)));
	const draftSeries = useMemo(
		() => draftOnlySeries(savedSeries, recordSeries, type, timesteps),
		[savedSeries, recordSeries, type, timesteps],
	);
	const series = useMemo(
		() =>
			withoutRemoved(
				withSeries(savedSeries, draftSeries),
				removalsApply
					? seriesPartAt(recordSeries, versionId ?? "", undefined)
					: undefined,
				type,
			),
		[savedSeries, draftSeries, recordSeries, removalsApply, versionId, type],
	);
	return { savedSeries, draftSeries, series, removalsApply };
}
