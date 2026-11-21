import type { QueryClient } from "@tanstack/react-query";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	incomingFields,
	loadRenameScope,
} from "@/features/components/utils";
import {
	canKeepName,
	planRebase,
	type Rebase,
	type RebaseItem,
} from "@/features/drafts/rebase";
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
			const rebase = planRebase(record, {
				target,
				axis: axisFingerprint(network.timesteps ?? []),
				components: new Map(pages),
			});
			return {
				...rebase,
				items: await withRenameScopes(
					queryClient,
					{ ...place, framework: network.framework },
					record,
					target,
					rebase.items,
				),
			};
		} catch (error) {
			if (read >= READS || !isApiNotFound(error)) throw error;
		}
	}
}

// Keeping a taken rename's old name rewrites the draft's references to it, as a
// Revert of the name does, against the components the target holds.
async function withRenameScopes(
	queryClient: QueryClient,
	place: Place & { framework: string },
	record: DraftRecord,
	target: string,
	items: RebaseItem[],
): Promise<RebaseItem[]> {
	if (!items.some(canKeepName)) return items;
	const { framework } = place;
	const types = await queryClient.ensureQueryData(
		getListFrameworkComponentTypesQueryOptions(framework),
	);
	const tokens = new Map(
		types.items.map((each) => [each.component_type, each.url_token]),
	);
	return Promise.all(
		items.map(async (item) => {
			if (!canKeepName(item)) return item;
			const description = await queryClient.ensureQueryData(
				componentTypeQueryOptions(framework, item.entry.type),
			);
			const { scope } = await loadRenameScope(
				queryClient,
				place,
				description.component_type,
				incomingFields(description.referenced_by, tokens),
				{ baseVersion: target, entries: record.entries },
				item.entry,
			);
			return { ...item, scope };
		}),
	);
}
