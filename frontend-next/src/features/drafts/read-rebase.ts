import type { QueryClient } from "@tanstack/react-query";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { componentRowsQueryOptions } from "@/features/components/components-page";
import {
	type AtVersion,
	planRebase,
	type Rebase,
} from "@/features/drafts/rebase";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	changedSeries,
	sameAxis,
} from "@/features/drafts/series-draft";
import { isApiNotFound, isClientError } from "@/lib/errors";

type Place = { project: string; name: string };

// The rows read again after a version retired under the read: on storage that keeps
// one version, a newer save retires the one just read.
const READS = 3;

// Whether the time axis moved under the series part's base, label by label. A base
// the server no longer holds, as on storage that keeps one version, counts as moved
// unless the draft's stored fingerprint matches the target's. No series is compared
// yet: each is flagged as one that could not be, and carries the draft's cells.
async function readSeriesAt(
	queryClient: QueryClient,
	{ project, name }: Place,
	record: DraftRecord,
	targetAxis: readonly string[],
): Promise<AtVersion["series"]> {
	if (changedSeries(seriesPart(record)).length === 0) {
		return undefined;
	}
	const changed = new Map<string, boolean>();
	const base = record.seriesBaseVersion ?? record.baseVersion;
	const atBase = await queryClient
		.fetchQuery(getGetNetworkQueryOptions(project, name, { version: base }))
		.catch((error: unknown) => {
			if (isClientError(error)) return undefined;
			throw error;
		});
	if (atBase === undefined) {
		const kept = record.seriesBaseAxis;
		return {
			axisChanged:
				kept === undefined || !sameAxis(kept, axisFingerprint(targetAxis)),
			changed,
		};
	}
	const baseAxis = atBase.timesteps ?? [];
	return {
		axisChanged:
			baseAxis.length !== targetAxis.length ||
			baseAxis.some((label, index) => label !== targetAxis[index]),
		changed,
	};
}

// Reads the network afresh, then every type the draft touches at that version, so the
// plan never pairs one version's rows with another's.
export async function readRebase(
	queryClient: QueryClient,
	place: Place,
	record: DraftRecord,
): Promise<Rebase> {
	const { project, name } = place;
	const types = [
		...new Set([
			...record.entries.map((entry) => entry.type),
			...Object.keys(record.series),
			...Object.keys(record.values ?? {}),
		]),
	];
	for (let read = 1; ; read += 1) {
		const network = await queryClient.fetchQuery({
			...getGetNetworkQueryOptions(project, name),
			staleTime: 0,
		});
		const target = network.version_id ?? record.baseVersion;
		const timesteps = network.timesteps ?? [];
		try {
			const pages = await Promise.all(
				types.map(async (type): Promise<[string, ComponentBody[]]> => {
					const page = await queryClient.fetchQuery(
						componentRowsQueryOptions(project, name, type, target),
					);
					return [type, page.items];
				}),
			);
			const series = await readSeriesAt(queryClient, place, record, timesteps);
			return planRebase(record, {
				target,
				axis: axisFingerprint(timesteps),
				components: new Map(pages),
				...(series === undefined ? {} : { series }),
			});
		} catch (error) {
			if (read >= READS || !isApiNotFound(error)) throw error;
		}
	}
}
