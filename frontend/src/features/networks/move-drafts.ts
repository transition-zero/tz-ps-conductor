import type { QueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { readDraft, writeDraft } from "#/features/components/draft/store";
import {
	loadSeriesDraft,
	writeSeriesDraft,
} from "#/features/series/series-draft-store";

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
	const component =
		readDraft(project, to) === undefined ? readDraft(project, from) : undefined;
	const [moving, held] = await Promise.all([
		loadSeriesDraft(project, from),
		loadSeriesDraft(project, to),
	]);
	const series = held === undefined ? moving : undefined;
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
	const rebase = <T extends { baseVersion: string }>(draft: T): T =>
		current !== undefined && draft.baseVersion === parent
			? { ...draft, baseVersion: current }
			: draft;
	if (component !== undefined) {
		writeDraft(project, from, undefined);
		writeDraft(project, to, rebase(component));
	}
	if (series !== undefined) {
		writeSeriesDraft(project, from, undefined);
		writeSeriesDraft(project, to, rebase(series));
	}
}
