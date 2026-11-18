import type { QueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	loadDraft,
	loadSeriesDraft,
	moveDraft,
} from "#/features/components/draft/store";

// A draft the new name already holds is kept, and the old name's then stays put. A
// draft based on the version the rename was written on is moved onto the rename's
// version, which holds the same content, so a rename alone does not make it stale.
export async function moveDrafts(
	queryClient: QueryClient,
	project: string,
	from: string,
	renamed: Network,
): Promise<void> {
	const to = renamed.name;
	const [component, series] = await Promise.all([
		loadDraft(project, from),
		loadSeriesDraft(project, from),
	]);
	const current = renamed.version_id ?? undefined;
	const bases = [component?.baseVersion, series?.baseVersion];
	const parent =
		current !== undefined &&
		bases.some((base) => base !== undefined && base !== current)
			? await queryClient
					.fetchQuery(getGetNetworkVersionQueryOptions(project, to, current))
					.then((version) => version.parent_version_id ?? undefined)
					.catch(() => undefined)
			: undefined;
	await moveDraft(project, from, to, (base) =>
		current !== undefined && base === parent ? current : base,
	);
}
