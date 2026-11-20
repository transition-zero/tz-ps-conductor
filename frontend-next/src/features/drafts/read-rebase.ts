import type { QueryClient } from "@tanstack/react-query";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { componentRowsQueryOptions } from "@/features/components/components-page";
import { planRebase, type Rebase } from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { axisFingerprint } from "@/features/drafts/series-draft";

type Place = { project: string; name: string };

// Reads the network and every type the draft touches afresh, so the grids show the
// version the draft is re-applied on.
export async function readRebase(
	queryClient: QueryClient,
	place: Place,
	record: DraftRecord,
): Promise<Rebase> {
	const { project, name } = place;
	const network = await queryClient.fetchQuery({
		...getGetNetworkQueryOptions(project, name),
		staleTime: 0,
	});
	const target = network.version_id ?? record.baseVersion;
	const timesteps = network.timesteps ?? [];
	const types = [...new Set(record.entries.map((entry) => entry.type))];
	const pages = await Promise.all(
		types.map(async (type): Promise<[string, ComponentBody[]]> => {
			const page = await queryClient.fetchQuery({
				...componentRowsQueryOptions(project, name, type),
				staleTime: 0,
			});
			return [type, page.items];
		}),
	);
	return planRebase(record, {
		target,
		axis: axisFingerprint(timesteps),
		components: new Map(pages),
	});
}
