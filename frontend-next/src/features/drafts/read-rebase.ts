import type { QueryClient } from "@tanstack/react-query";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	incomingFields,
	loadRenameScope,
	referenceRowsQueryOptions,
	typedFields,
} from "@/features/components/utils";
import type { IncomingField } from "@/features/drafts/draft";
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
		const updated = [
			...new Set(
				record.entries
					.filter((entry) => entry.op === "update")
					.map((entry) => entry.type),
			),
		];
		try {
			const [pages, typed] = await Promise.all([
				Promise.all(
					types.map(async (type): Promise<[string, ComponentBody[]]> => {
						const page = await rowsAt(queryClient, place, type, target);
						return [type, page.items];
					}),
				),
				Promise.all(
					updated.map(
						async (type): Promise<[string, IncomingField[]]> => [
							type,
							typedFields(
								await queryClient.ensureQueryData(
									componentTypeQueryOptions(network.framework, type),
								),
								type,
							),
						],
					),
				),
			]);
			const rebase = planRebase(record, {
				target,
				axis: axisFingerprint(network.timesteps ?? []),
				components: new Map(pages),
				typed: new Map(typed),
			});
			return {
				...rebase,
				items: await withRenameScopes(
					queryClient,
					{ ...place, framework: network.framework },
					target,
					rebase.items,
				),
			};
		} catch (error) {
			if (read >= READS || !isApiNotFound(error)) throw error;
		}
	}
}

// The rows of `type` at `version`, without the results where they cannot be read.
export async function rowsAt(
	queryClient: QueryClient,
	{ project, name }: Place,
	type: string,
	version: string,
) {
	try {
		return await queryClient.fetchQuery(
			componentRowsQueryOptions(project, name, type, version),
		);
	} catch (error) {
		if (isApiNotFound(error)) throw error;
		return queryClient.fetchQuery(
			referenceRowsQueryOptions(project, name, type, version),
		);
	}
}

// Keeping or dropping a taken rename takes back the draft's references to its new
// name, as a Revert of the name does, in the planned entries, against the components
// the target holds.
async function withRenameScopes(
	queryClient: QueryClient,
	place: Place & { framework: string },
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
				{ baseVersion: target, entries: items.map(({ entry }) => entry) },
				item.entry,
			);
			return { ...item, scope };
		}),
	);
}
