import type { QueryClient } from "@tanstack/react-query";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { componentRowsQueryOptions } from "@/features/components/components-page";
import { planRebase, type Rebase } from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { axisFingerprint } from "@/features/drafts/series-draft";
import { isApiNotFound } from "@/lib/errors";

type Place = { project: string; name: string };

// The rows read again after a version retired under the read: on storage that keeps
// one version, a newer save retires the one just read.
const READS = 3;

// Reads the network afresh, then every type the draft touches at that version, so the
// plan never pairs one version's rows with another's.
export async function readRebase(
	queryClient: QueryClient,
	place: Place,
	record: DraftRecord,
): Promise<Rebase> {
	const { project, name } = place;
	for (let read = 1; ; read += 1) {
		const network = await queryClient.fetchQuery({
			...getGetNetworkQueryOptions(project, name),
			staleTime: 0,
		});
		const target = network.version_id ?? record.baseVersion;
		const types = [...new Set(record.entries.map((entry) => entry.type))];
		try {
			const pages = await Promise.all(
				types.map(async (type): Promise<[string, ComponentBody[]]> => {
					const page = await queryClient.fetchQuery(
						componentRowsQueryOptions(project, name, type, target),
					);
					return [type, page.items];
				}),
			);
			return planRebase(record, {
				target,
				axis: axisFingerprint(network.timesteps ?? []),
				components: new Map(pages),
			});
		} catch (error) {
			if (read >= READS || !isApiNotFound(error)) throw error;
		}
	}
}
