import type { QueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model";
import {
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { updateListItems } from "@/lib/query-client";

/** Call this after a rename this tab made, before the caller invalidates. */
export async function renameInLists(
	queryClient: QueryClient,
	{ project, from, to }: { project: string; from: string; to: string },
) {
	const paths = [
		getListAllNetworksQueryKey()[0],
		getListNetworksQueryKey(project)[0],
	];
	for (const path of paths)
		updateListItems<NetworkSummary>(queryClient, path, (item) =>
			item.project === project && item.name === from
				? { ...item, name: to }
				: item,
		);
	// Write first: a cancel answers a read in flight with the state it finds, so a read
	// cancelled after the write answers the new name instead of the old one.
	await Promise.all(
		paths.map((path) => queryClient.cancelQueries({ queryKey: [path] })),
	);
}
