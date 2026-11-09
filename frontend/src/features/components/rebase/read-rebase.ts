import type { QueryClient } from "@tanstack/react-query";
import { getGetComponentReferrersQueryOptions } from "@tz-ps-composer/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-composer/sdk/generated/model/componentBody";
import { getGetNetworkQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { planDeletes } from "../delete/plan";
import { type Draft, type EntryKey, entryId } from "../draft/draft";
import { type AtVersion, planRebase, type Rebase } from "../draft/rebase";
import { componentRowsQueryOptions } from "../rows/component-rows";

// Reads the network and every type the draft touches afresh, so the grids show the
// version the draft is re-applied on.
export async function readRebase(
	queryClient: QueryClient,
	{ project, network }: { project: string; network: string },
	draft: Draft,
): Promise<Rebase> {
	const current = await queryClient.fetchQuery({
		...getGetNetworkQueryOptions(project, network),
		staleTime: 0,
	});
	const target = current.version_id ?? draft.baseVersion;
	const types = [...new Set(draft.entries.map((entry) => entry.type))];
	const pages = await Promise.all(
		types.map(async (type) => {
			const page = await queryClient.fetchQuery({
				...componentRowsQueryOptions(project, network, type),
				staleTime: 0,
			});
			return [type, page.items] as [string, ComponentBody[]];
		}),
	);
	const components = new Map(pages);

	const cascades = draft.entries.filter(
		(entry) =>
			entry.op === "delete" &&
			entry.cascade &&
			components.get(entry.type)?.some((body) => body.name === entry.name),
	);
	const closures = await Promise.all(
		cascades.map(async (entry): Promise<[string, EntryKey[]]> => {
			const referrers = await queryClient.fetchQuery(
				getGetComponentReferrersQueryOptions(project, network, {
					type: entry.type,
					name: entry.name,
					version: target,
				}),
			);
			const others = {
				...draft,
				entries: draft.entries.filter((other) => other !== entry),
			};
			const [planned] = planDeletes(others, [
				{ key: { type: entry.type, name: entry.name }, referrers },
			]).deletes;
			return [entryId(entry), planned?.referrers ?? []];
		}),
	);

	const atVersion: AtVersion = {
		target,
		components,
		closures: new Map(closures),
	};
	return planRebase(draft, atVersion);
}
